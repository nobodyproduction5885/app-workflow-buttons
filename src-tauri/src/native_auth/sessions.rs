use crate::native_auth::capabilities::Capability;
use crate::native_auth::context::{
    foreground_window_for_target, revalidate_target, target_window_identity, TargetWindowIdentity,
};
use crate::native_auth::db::{verify_authorization, AuthorizationExpectation};
use crate::native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use crate::native_auth::revision::SubjectType;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, BOOL, ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_FILES, ERROR_SUCCESS,
    FILETIME, HANDLE, HWND, LPARAM, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::Security::{EqualSid, GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows::Win32::Storage::Packaging::Appx::{GetApplicationUserModelId, GetPackageFamilyName};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessId, GetProcessIdOfThread, GetProcessTimes, OpenProcess,
    OpenProcessToken, OpenThread, QueryFullProcessImageNameW, ResumeThread, TerminateProcess,
    WaitForSingleObject, CREATE_SUSPENDED, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, THREAD_QUERY_LIMITED_INFORMATION,
    THREAD_SUSPEND_RESUME,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
};

const DEFAULT_TTL: Duration = Duration::from_secs(120);
const MAX_TTL: Duration = Duration::from_secs(600);
const DEFAULT_CALL_BUDGET: u32 = 500;
const MAX_CALL_BUDGET: u32 = 1_000;
const MAX_PENDING_CONSENTS: usize = 8;
const MAX_CONSENT_ATTEMPTS_PER_WINDOW: usize = 10;
const CONSENT_ATTEMPT_WINDOW: Duration = Duration::from_secs(60);
const MAX_TERMINAL_RECORDS: usize = 1_024;
const TERMINAL_RETENTION: Duration = Duration::from_secs(600);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeExecutionAuthorization {
    pub execution_id: String,
    pub session_token: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BeginNativeSessionRequest {
    pub execution_id: String,
    pub expected_button_id: String,
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub expected_revision_hash: String,
    pub expected_grant_id: String,
    pub expected_capabilities: Vec<Capability>,
    pub trigger_source: TriggerSource,
    pub requested_ttl_ms: Option<u64>,
    pub requested_max_native_calls: Option<u32>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TriggerSource {
    ButtonList,
    Tool,
    Widget,
    Palette,
    QuickTrigger,
    Hotkey,
}

impl TriggerSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ButtonList => "button-list",
            Self::Tool => "tool",
            Self::Widget => "widget",
            Self::Palette => "palette",
            Self::QuickTrigger => "quick-trigger",
            Self::Hotkey => "hotkey",
        }
    }
}

#[derive(Clone, Debug)]
pub struct SessionAuthority {
    pub window_label: String,
    pub button_id: String,
    pub target_window: Option<TargetWindowIdentity>,
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub revision_hash: String,
    pub grant_id: String,
    pub capabilities: Vec<Capability>,
    pub trigger_source: TriggerSource,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeginNativeSessionResponse {
    pub execution_id: String,
    pub button_id: String,
    pub session_token: String,
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub revision_hash: String,
    pub grant_id: String,
    pub capabilities: Vec<Capability>,
    pub expires_in_ms: u64,
    pub max_native_calls: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSessionStatus {
    pub execution_id: String,
    pub button_id: String,
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub revision_hash: String,
    pub grant_id: String,
    pub capabilities: Vec<Capability>,
    pub trigger_source: TriggerSource,
    pub created_ago_ms: u64,
    pub expires_in_ms: u64,
    pub remaining_native_calls: u32,
    pub cancelled: bool,
}

/// Owns a Windows Job Object configured to terminate precisely its assigned
/// generic-launch target tree when the last handle is closed. Packaged broker
/// activations use a retained exact process handle instead. Ordinary successful
/// generic launches disarm the Job on close unless their workflow explicitly
/// requests session-end cleanup.
pub struct OwnedTargetJob(HANDLE);

// A Job Object handle can be moved into the registry mutex. All access is via
// Windows kernel APIs and Drop closes it exactly once.
unsafe impl Send for OwnedTargetJob {}

impl OwnedTargetJob {
    /// Creates a child with its initial thread suspended, places its exact
    /// process object in a private kill-on-close Job Object, then resumes that
    /// one verified initial thread. No child user-mode code can run before the
    /// ownership boundary is installed, so descendants inherit the job from
    /// their first instruction unless they explicitly break away.
    pub fn spawn_suspended(command: &mut Command) -> NativeResult<(Child, Self)> {
        command.creation_flags(CREATE_SUSPENDED.0);
        let mut child = command
            .spawn()
            .map_err(|_| NativeAuthError::platform_failure())?;
        let job = match Self::attach(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        if let Err(error) = resume_only_initial_thread(child.id()) {
            let _ = job.terminate();
            let _ = child.wait();
            return Err(error);
        }
        Ok((child, job))
    }

    pub fn attach(child: &Child) -> NativeResult<Self> {
        Self::attach_handle(HANDLE(child.as_raw_handle()))
    }

    fn attach_handle(process: HANDLE) -> NativeResult<Self> {
        unsafe {
            let job = CreateJobObjectW(None, PCWSTR::null())
                .map_err(|_| NativeAuthError::platform_failure())?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &raw const info as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .is_err()
            {
                let _ = CloseHandle(job);
                return Err(NativeAuthError::platform_failure());
            }
            if AssignProcessToJobObject(job, process).is_err() {
                let _ = CloseHandle(job);
                return Err(NativeAuthError::platform_failure());
            }
            Ok(Self(job))
        }
    }

    pub fn terminate(&self) -> NativeResult<()> {
        unsafe { TerminateJobObject(self.0, 1).map_err(|_| NativeAuthError::platform_failure()) }
    }

    pub fn disarm(&self) -> NativeResult<()> {
        unsafe {
            let info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            SetInformationJobObject(
                self.0,
                JobObjectExtendedLimitInformation,
                &raw const info as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .map_err(|_| NativeAuthError::platform_failure())
        }
    }

    pub fn contains_process(&self, process: &OwnedTargetProcess) -> NativeResult<bool> {
        unsafe {
            let mut result = BOOL::default();
            IsProcessInJob(process.handle, self.0, &mut result)
                .map_err(|_| NativeAuthError::platform_failure())?;
            Ok(result.as_bool())
        }
    }
}

fn resume_only_initial_thread(process_id: u32) -> NativeResult<()> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) }
        .map_err(|_| NativeAuthError::platform_failure())?;
    let thread_id = (|| {
        let mut entry = THREADENTRY32 {
            dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        unsafe { Thread32First(snapshot, &mut entry) }
            .map_err(|_| NativeAuthError::platform_failure())?;
        let mut matching = Vec::new();
        loop {
            if entry.th32OwnerProcessID == process_id {
                matching.push(entry.th32ThreadID);
            }
            match unsafe { Thread32Next(snapshot, &mut entry) } {
                Ok(()) => {}
                Err(_) if unsafe { GetLastError() } == ERROR_NO_MORE_FILES => break,
                Err(_) => return Err(NativeAuthError::platform_failure()),
            }
        }
        match matching.as_slice() {
            [thread_id] => Ok(*thread_id),
            _ => Err(NativeAuthError::platform_failure()),
        }
    })();
    unsafe {
        let _ = CloseHandle(snapshot);
    }
    let thread_id = thread_id?;

    let thread = unsafe {
        OpenThread(
            THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
            false,
            thread_id,
        )
    }
    .map_err(|_| NativeAuthError::platform_failure())?;
    let resumed = unsafe {
        if GetProcessIdOfThread(thread) != process_id {
            false
        } else {
            ResumeThread(thread) == 1
        }
    };
    unsafe {
        let _ = CloseHandle(thread);
    }
    if !resumed {
        return Err(NativeAuthError::platform_failure());
    }
    Ok(())
}

impl Drop for OwnedTargetJob {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Pins one exact process object for a newly launched target. A generic target
/// is terminated through its private Job Object; a causally activated broker
/// target is terminated only through this retained handle after exact-window
/// exclusivity is revalidated. The handle also detects exit before every bound
/// target operation.
pub struct OwnedTargetProcess {
    handle: HANDLE,
    identity: ProcessIdentity,
    termination_armed: bool,
    owned_window: Option<TargetWindowIdentity>,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct ProcessIdentity {
    process_id: u32,
    creation_time: u64,
}

impl ProcessIdentity {
    pub fn process_id(self) -> u32 {
        self.process_id
    }

    pub fn creation_time(self) -> u64 {
        self.creation_time
    }
}

#[cfg(test)]
pub(crate) fn process_identity_for_test(process_id: u32, creation_time: u64) -> ProcessIdentity {
    ProcessIdentity {
        process_id,
        creation_time,
    }
}

// The handle is moved into the registry mutex and closed exactly once in Drop.
unsafe impl Send for OwnedTargetProcess {}

impl OwnedTargetProcess {
    pub fn open_unarmed(process_id: u32) -> NativeResult<Self> {
        unsafe {
            let handle = OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_TERMINATE,
                false,
                process_id,
            )
            .map_err(|_| NativeAuthError::platform_failure())?;
            if GetProcessId(handle) != process_id {
                let _ = CloseHandle(handle);
                return Err(NativeAuthError::platform_failure());
            }
            let identity = match process_identity_from_handle(handle) {
                Ok(identity) => identity,
                Err(error) => {
                    let _ = CloseHandle(handle);
                    return Err(error);
                }
            };
            Ok(Self {
                handle,
                identity,
                termination_armed: false,
                owned_window: None,
            })
        }
    }

    pub fn process_id(&self) -> u32 {
        self.identity.process_id
    }

    pub fn identity(&self) -> ProcessIdentity {
        self.identity
    }

    pub fn image_path(&self) -> NativeResult<String> {
        let mut buffer = vec![0_u16; 32_768];
        let mut length = buffer.len() as u32;
        unsafe {
            QueryFullProcessImageNameW(
                self.handle,
                PROCESS_NAME_WIN32,
                PWSTR(buffer.as_mut_ptr()),
                &mut length,
            )
            .map_err(|_| NativeAuthError::platform_failure())?;
        }
        if length == 0 {
            return Err(NativeAuthError::platform_failure());
        }
        Ok(String::from_utf16_lossy(&buffer[..length as usize]))
    }

    pub fn package_family_name(&self) -> NativeResult<String> {
        query_process_string(self.handle, GetPackageFamilyName)
    }

    pub fn application_user_model_id(&self) -> NativeResult<String> {
        query_process_string(self.handle, GetApplicationUserModelId)
    }

    pub fn is_in_current_session(&self) -> NativeResult<bool> {
        let mut target_session = 0_u32;
        let mut current_session = 0_u32;
        unsafe {
            ProcessIdToSessionId(self.process_id(), &mut target_session)
                .map_err(|_| NativeAuthError::platform_failure())?;
            ProcessIdToSessionId(std::process::id(), &mut current_session)
                .map_err(|_| NativeAuthError::platform_failure())?;
        }
        Ok(target_session == current_session)
    }

    pub fn is_owned_by_current_user(&self) -> NativeResult<bool> {
        unsafe {
            let mut target_token = HANDLE::default();
            OpenProcessToken(self.handle, TOKEN_QUERY, &mut target_token)
                .map_err(|_| NativeAuthError::platform_failure())?;
            let mut current_token = HANDLE::default();
            if let Err(error) =
                OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut current_token)
            {
                let _ = CloseHandle(target_token);
                let _ = error;
                return Err(NativeAuthError::platform_failure());
            }
            let result = (|| {
                let target_user = token_user(target_token)?;
                let current_user = token_user(current_token)?;
                let target = &*(target_user.as_ptr().cast::<TOKEN_USER>());
                let current = &*(current_user.as_ptr().cast::<TOKEN_USER>());
                Ok(EqualSid(target.User.Sid, current.User.Sid).is_ok())
            })();
            let _ = CloseHandle(target_token);
            let _ = CloseHandle(current_token);
            result
        }
    }

    pub fn revalidate_identity(&self) -> NativeResult<()> {
        if process_identity_from_handle(self.handle)? == self.identity {
            Ok(())
        } else {
            Err(NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The exact launch target process identity changed before binding.",
            ))
        }
    }

    pub fn arm_termination(&mut self, target: Option<TargetWindowIdentity>) -> NativeResult<()> {
        self.revalidate_identity()?;
        if let Some(target) = target {
            if target.process_id() != self.process_id() {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The owned target window did not belong to the exact process.",
                ));
            }
            self.owned_window = Some(target);
        }
        self.termination_armed = true;
        Ok(())
    }

    pub fn set_owned_window(&mut self, target: TargetWindowIdentity) -> NativeResult<()> {
        if self.owned_window.is_some_and(|existing| existing != target) {
            return Err(NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The owned target window identity changed before binding.",
            ));
        }
        self.arm_termination(Some(target))
    }

    pub fn disarm_termination(&mut self) {
        self.termination_armed = false;
    }

    /// Explicitly terminates and waits for this exact retained process handle.
    /// Callers use this before a final causal-child scan so broker handoffs
    /// cannot escape cleanup between activation and window binding.
    pub fn terminate_and_reap(&self) -> NativeResult<()> {
        self.terminate_and_wait()
    }

    pub(crate) fn is_running(&self) -> NativeResult<bool> {
        unsafe {
            match WaitForSingleObject(self.handle, 0) {
                WAIT_OBJECT_0 => Ok(false),
                WAIT_TIMEOUT => Ok(true),
                _ => Err(NativeAuthError::platform_failure()),
            }
        }
    }

    pub(crate) fn wait_for_exit(&self, timeout: Duration) -> NativeResult<()> {
        let timeout_ms = timeout.as_millis().min(u32::MAX as u128) as u32;
        unsafe {
            match WaitForSingleObject(self.handle, timeout_ms) {
                WAIT_OBJECT_0 => Ok(()),
                WAIT_TIMEOUT => Err(NativeAuthError::platform_failure()),
                _ => Err(NativeAuthError::platform_failure()),
            }
        }
    }

    fn terminate_and_wait(&self) -> NativeResult<()> {
        if !self.termination_armed {
            return Err(NativeAuthError::platform_failure());
        }
        if !self.is_running()? {
            return Ok(());
        }
        require_exclusive_visible_window(has_unexpected_visible_window(
            self.process_id(),
            self.owned_window,
        )?)?;
        let terminate_result = unsafe { TerminateProcess(self.handle, 1) };
        if terminate_result.is_err() && self.is_running()? {
            return Err(NativeAuthError::platform_failure());
        }
        self.wait_for_exit(Duration::from_secs(5))
    }
}

fn has_unexpected_visible_window(
    process_id: u32,
    owned_window: Option<TargetWindowIdentity>,
) -> NativeResult<bool> {
    struct Context {
        process_id: u32,
        owned_window: Option<TargetWindowIdentity>,
        provisional_window: Option<TargetWindowIdentity>,
        unexpected: bool,
        identity_failed: bool,
    }
    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let context = &mut *(lparam.0 as *mut Context);
        if IsWindowVisible(hwnd).as_bool() {
            let mut candidate_process_id = 0_u32;
            let candidate_thread_id =
                GetWindowThreadProcessId(hwnd, Some(&mut candidate_process_id));
            if !is_valid_window_process_identity(candidate_thread_id, candidate_process_id) {
                context.identity_failed = true;
                return BOOL(0);
            }
            if candidate_process_id == context.process_id {
                let candidate = match target_window_identity(hwnd) {
                    Ok(candidate) => candidate,
                    Err(_) => {
                        context.identity_failed = true;
                        return BOOL(0);
                    }
                };
                match classify_cleanup_window(
                    context.process_id,
                    context.owned_window,
                    context.provisional_window,
                    candidate,
                ) {
                    Ok(provisional) => context.provisional_window = provisional,
                    Err(()) => {
                        context.unexpected = true;
                        return BOOL(0);
                    }
                }
            }
        }
        BOOL(1)
    }
    let mut context = Context {
        process_id,
        owned_window,
        provisional_window: None,
        unexpected: false,
        identity_failed: false,
    };
    let enumeration = unsafe {
        EnumWindows(
            Some(callback),
            LPARAM((&mut context as *mut Context).cast::<core::ffi::c_void>() as isize),
        )
    };
    classify_window_enumeration(
        enumeration.is_ok(),
        context.unexpected || context.identity_failed,
    )
}

fn is_valid_window_process_identity(thread_id: u32, process_id: u32) -> bool {
    thread_id != 0 && process_id != 0
}

fn classify_cleanup_window(
    process_id: u32,
    owned: Option<TargetWindowIdentity>,
    provisional: Option<TargetWindowIdentity>,
    candidate: TargetWindowIdentity,
) -> Result<Option<TargetWindowIdentity>, ()> {
    if candidate.process_id() != process_id {
        return Err(());
    }
    if let Some(owned) = owned {
        return (candidate == owned).then_some(provisional).ok_or(());
    }
    match provisional {
        None => Ok(Some(candidate)),
        Some(existing) if existing == candidate => Ok(Some(existing)),
        Some(_) => Err(()),
    }
}

#[cfg(test)]
fn is_exact_owned_window(
    process_id: u32,
    owned: Option<TargetWindowIdentity>,
    candidate: TargetWindowIdentity,
) -> bool {
    candidate.process_id() == process_id && owned == Some(candidate)
}

fn classify_window_enumeration(succeeded: bool, unexpected: bool) -> NativeResult<bool> {
    match (succeeded, unexpected) {
        (true, value) => Ok(value),
        (false, true) => Ok(true),
        (false, false) => Err(NativeAuthError::platform_failure()),
    }
}

fn require_exclusive_visible_window(unexpected: bool) -> NativeResult<()> {
    if unexpected {
        Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The exact owned process acquired an unexpected visible window; destructive cleanup was refused.",
        ))
    } else {
        Ok(())
    }
}

fn query_process_string(
    handle: HANDLE,
    query: unsafe fn(HANDLE, *mut u32, PWSTR) -> windows::Win32::Foundation::WIN32_ERROR,
) -> NativeResult<String> {
    unsafe {
        let mut required = 0_u32;
        if query(handle, &mut required, PWSTR::null()) != ERROR_INSUFFICIENT_BUFFER || required == 0
        {
            return Err(NativeAuthError::platform_failure());
        }
        let mut buffer = vec![0_u16; required as usize];
        if query(handle, &mut required, PWSTR(buffer.as_mut_ptr())) != ERROR_SUCCESS
            || required == 0
        {
            return Err(NativeAuthError::platform_failure());
        }
        let length = buffer
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(required as usize);
        Ok(String::from_utf16_lossy(&buffer[..length]))
    }
}

fn token_user(token: HANDLE) -> NativeResult<Vec<usize>> {
    unsafe {
        let mut required = 0_u32;
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut required);
        if required < std::mem::size_of::<TOKEN_USER>() as u32 {
            return Err(NativeAuthError::platform_failure());
        }
        let slots = (required as usize).div_ceil(std::mem::size_of::<usize>());
        let mut buffer = vec![0_usize; slots];
        GetTokenInformation(
            token,
            TokenUser,
            Some(buffer.as_mut_ptr().cast()),
            required,
            &mut required,
        )
        .map_err(|_| NativeAuthError::platform_failure())?;
        Ok(buffer)
    }
}

pub fn observe_process_identity(process_id: u32) -> NativeResult<ProcessIdentity> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id)
            .map_err(|_| NativeAuthError::platform_failure())?;
        let identity = process_identity_from_handle(handle);
        let _ = CloseHandle(handle);
        identity
    }
}

fn process_identity_from_handle(handle: HANDLE) -> NativeResult<ProcessIdentity> {
    unsafe {
        let process_id = GetProcessId(handle);
        if process_id == 0 {
            return Err(NativeAuthError::platform_failure());
        }
        let mut creation = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user)
            .map_err(|_| NativeAuthError::platform_failure())?;
        Ok(ProcessIdentity {
            process_id,
            creation_time: filetime_value(creation),
        })
    }
}

fn filetime_value(value: FILETIME) -> u64 {
    (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime)
}

impl Drop for OwnedTargetProcess {
    fn drop(&mut self) {
        if self.termination_armed {
            let _ = self.terminate_and_wait();
        }
        unsafe {
            let _ = CloseHandle(self.handle);
        }
    }
}

struct NativeExecutionSession {
    execution_id: String,
    token_digest: [u8; 32],
    window_label: String,
    button_id: String,
    target_window: Option<TargetWindowIdentity>,
    subject_type: SubjectType,
    subject_id: String,
    revision_hash: String,
    grant_id: String,
    allowed_capabilities: BTreeSet<Capability>,
    trigger_source: TriggerSource,
    created_at: Instant,
    expires_at: Instant,
    cancelled: bool,
    remaining_native_calls: u32,
    owned_target_job: Option<OwnedTargetJob>,
    owned_target_process: Option<OwnedTargetProcess>,
    terminate_owned_target_on_close: bool,
}

impl NativeExecutionSession {
    fn ensure_owned_target_running(&self) -> NativeResult<()> {
        match (&self.owned_target_job, &self.owned_target_process) {
            (Some(_), Some(process)) if process.is_running()? => Ok(()),
            (Some(_), Some(_)) => Err(NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The exact owned target process is no longer running.",
            )),
            (None, Some(process)) if process.is_running()? => Ok(()),
            (None, Some(_)) => Err(NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The exact owned target process is no longer running.",
            )),
            (None, None) => Ok(()),
            (Some(_), None) => Err(NativeAuthError::platform_failure()),
        }
    }

    fn terminate_and_reap_owned_target(&self) -> NativeResult<()> {
        match (&self.owned_target_job, &self.owned_target_process) {
            (Some(job), Some(process)) => {
                let terminate_result = job.terminate();
                let reap_result = process.wait_for_exit(Duration::from_secs(5));
                terminate_result.and(reap_result)
            }
            (None, Some(process)) => process.terminate_and_wait(),
            (None, None) => Ok(()),
            (Some(_), None) => Err(NativeAuthError::platform_failure()),
        }
    }
}

#[derive(Clone, Copy)]
enum TerminalState {
    Cancelled,
    Expired,
}

#[derive(Clone, Copy)]
struct TerminalRecord {
    state: TerminalState,
    recorded_at: Instant,
}

#[derive(Default)]
struct RegistryInner {
    sessions: HashMap<String, NativeExecutionSession>,
    pending: HashMap<String, PendingSession>,
    terminal: HashMap<String, TerminalRecord>,
    consent_attempts: HashMap<String, VecDeque<Instant>>,
}

#[derive(Clone, Debug)]
struct PendingSession {
    window_label: String,
    expected_button_id: String,
    authority: Option<PendingAuthority>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct PendingAuthority {
    window_label: String,
    button_id: String,
    target_window: Option<TargetWindowIdentity>,
    subject_type: SubjectType,
    subject_id: String,
    revision_hash: String,
    grant_id: String,
    capabilities: Vec<Capability>,
    trigger_source: TriggerSource,
}

impl From<&SessionAuthority> for PendingAuthority {
    fn from(authority: &SessionAuthority) -> Self {
        Self {
            window_label: authority.window_label.clone(),
            button_id: authority.button_id.clone(),
            target_window: authority.target_window,
            subject_type: authority.subject_type,
            subject_id: authority.subject_id.clone(),
            revision_hash: authority.revision_hash.clone(),
            grant_id: authority.grant_id.clone(),
            capabilities: authority.capabilities.clone(),
            trigger_source: authority.trigger_source,
        }
    }
}

pub struct NativeSessionRegistry {
    inner: Mutex<RegistryInner>,
    app: Option<tauri::AppHandle>,
}

fn token_digest(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn bounded_ttl(requested: Option<u64>) -> Duration {
    Duration::from_millis(
        requested
            .unwrap_or(DEFAULT_TTL.as_millis() as u64)
            .clamp(1, MAX_TTL.as_millis() as u64),
    )
}

fn bounded_calls(requested: Option<u32>) -> u32 {
    requested
        .unwrap_or(DEFAULT_CALL_BUDGET)
        .clamp(1, MAX_CALL_BUDGET)
}

impl NativeSessionRegistry {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self {
            inner: Mutex::new(RegistryInner::default()),
            app: Some(app),
        }
    }

    fn lock(&self) -> NativeResult<std::sync::MutexGuard<'_, RegistryInner>> {
        self.inner
            .lock()
            .map_err(|_| NativeAuthError::platform_failure())
    }

    fn prune_terminal(inner: &mut RegistryInner) {
        inner
            .terminal
            .retain(|_, record| record.recorded_at.elapsed() < TERMINAL_RETENTION);
        while inner.terminal.len() > MAX_TERMINAL_RECORDS {
            let Some(oldest) = inner
                .terminal
                .iter()
                .min_by_key(|(_, record)| record.recorded_at)
                .map(|(execution_id, _)| execution_id.clone())
            else {
                break;
            };
            inner.terminal.remove(&oldest);
        }
    }

    fn record_terminal(inner: &mut RegistryInner, execution_id: String, state: TerminalState) {
        Self::prune_terminal(inner);
        if inner.terminal.len() >= MAX_TERMINAL_RECORDS {
            if let Some(oldest) = inner
                .terminal
                .iter()
                .min_by_key(|(_, record)| record.recorded_at)
                .map(|(execution_id, _)| execution_id.clone())
            {
                inner.terminal.remove(&oldest);
            }
        }
        inner.terminal.insert(
            execution_id,
            TerminalRecord {
                state,
                recorded_at: Instant::now(),
            },
        );
    }

    fn take_expired_sessions(inner: &mut RegistryInner) -> Vec<NativeExecutionSession> {
        let now = Instant::now();
        let expired = inner
            .sessions
            .iter()
            .filter(|(_, session)| now >= session.expires_at)
            .map(|(execution_id, _)| execution_id.clone())
            .collect::<Vec<_>>();
        expired
            .into_iter()
            .filter_map(|execution_id| {
                let session = inner.sessions.remove(&execution_id);
                Self::record_terminal(inner, execution_id, TerminalState::Expired);
                session
            })
            .collect()
    }

    fn cleanup_removed_sessions(sessions: Vec<NativeExecutionSession>) -> NativeResult<()> {
        let mut first_error = None;
        for session in sessions {
            if let Err(error) = session.terminate_and_reap_owned_target() {
                first_error.get_or_insert(error);
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    fn with_pruned_inner<T>(
        &self,
        operation: impl FnOnce(&mut RegistryInner) -> NativeResult<T>,
    ) -> NativeResult<T> {
        let (result, expired) = {
            let mut inner = self.lock()?;
            Self::prune_terminal(&mut inner);
            let expired = Self::take_expired_sessions(&mut inner);
            let result = operation(&mut inner);
            (result, expired)
        };
        Self::cleanup_removed_sessions(expired)?;
        result
    }

    fn reserve_consent_attempt(inner: &mut RegistryInner, window_label: &str) -> NativeResult<()> {
        if inner.pending.len() >= MAX_PENDING_CONSENTS
            || inner
                .pending
                .values()
                .any(|pending| pending.window_label == window_label)
        {
            return Err(NativeAuthError::new(
                NativeErrorCode::RateLimited,
                "Another native consent request is already pending.",
            ));
        }
        let now = Instant::now();
        let attempts = inner
            .consent_attempts
            .entry(window_label.to_string())
            .or_default();
        while attempts
            .front()
            .is_some_and(|attempt| now.duration_since(*attempt) >= CONSENT_ATTEMPT_WINDOW)
        {
            attempts.pop_front();
        }
        if attempts.len() >= MAX_CONSENT_ATTEMPTS_PER_WINDOW {
            return Err(NativeAuthError::new(
                NativeErrorCode::RateLimited,
                "Native consent requests are temporarily rate limited.",
            ));
        }
        attempts.push_back(now);
        Ok(())
    }

    pub fn reserve(
        &self,
        execution_id: &str,
        window_label: &str,
        expected_button_id: &str,
    ) -> NativeResult<()> {
        if execution_id.is_empty()
            || execution_id.len() > 128
            || expected_button_id.is_empty()
            || expected_button_id.len() > 256
        {
            return Err(NativeAuthError::invalid_input());
        }
        self.with_pruned_inner(|inner| {
            if inner.pending.contains_key(execution_id) || inner.sessions.contains_key(execution_id)
            {
                return Err(NativeAuthError::invalid_input());
            }
            Self::reserve_consent_attempt(inner, window_label)?;
            inner.pending.insert(
                execution_id.to_string(),
                PendingSession {
                    window_label: window_label.to_string(),
                    expected_button_id: expected_button_id.to_string(),
                    authority: None,
                },
            );
            inner.terminal.remove(execution_id);
            Ok(())
        })
    }

    /// Binds the exact Rust-verified authority and target to a reservation
    /// before native consent is displayed. A pending execution cannot be
    /// rebound or converted into a different session after the prompt.
    pub fn bind_pending_authority(
        &self,
        execution_id: &str,
        authority: &SessionAuthority,
    ) -> NativeResult<()> {
        let mut inner = self.lock()?;
        let pending = inner
            .pending
            .get_mut(execution_id)
            .ok_or_else(NativeAuthError::invalid_input)?;
        if pending.window_label != authority.window_label
            || pending.expected_button_id != authority.button_id
            || pending.authority.is_some()
        {
            return Err(NativeAuthError::invalid_input());
        }
        pending.authority = Some(PendingAuthority::from(authority));
        Ok(())
    }

    pub fn release_reservation(&self, execution_id: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.pending.remove(execution_id);
        }
    }

    pub fn insert(
        &self,
        execution_id: &str,
        authority: SessionAuthority,
        requested_ttl_ms: Option<u64>,
        requested_max_native_calls: Option<u32>,
    ) -> NativeResult<BeginNativeSessionResponse> {
        let ttl = bounded_ttl(requested_ttl_ms);
        let max_native_calls = bounded_calls(requested_max_native_calls);
        let mut token_bytes = [0_u8; 32];
        getrandom::fill(&mut token_bytes).map_err(|_| NativeAuthError::platform_failure())?;
        let token = URL_SAFE_NO_PAD.encode(token_bytes);
        let digest = token_digest(&token);
        let now = Instant::now();
        self.with_pruned_inner(|inner| {
            let authority_binding = PendingAuthority::from(&authority);
            let pending_authority = inner
                .pending
                .get(execution_id)
                .filter(|pending| {
                    pending.window_label == authority.window_label
                        && pending.expected_button_id == authority.button_id
                })
                .and_then(|pending| pending.authority.as_ref());
            if pending_authority != Some(&authority_binding)
                || inner.sessions.contains_key(execution_id)
            {
                return Err(NativeAuthError::invalid_input());
            }
            inner.pending.remove(execution_id);
            inner.sessions.insert(
                execution_id.to_string(),
                NativeExecutionSession {
                    execution_id: execution_id.to_string(),
                    token_digest: digest,
                    window_label: authority.window_label,
                    button_id: authority.button_id.clone(),
                    target_window: authority.target_window,
                    subject_type: authority.subject_type,
                    subject_id: authority.subject_id.clone(),
                    revision_hash: authority.revision_hash.clone(),
                    grant_id: authority.grant_id.clone(),
                    allowed_capabilities: authority.capabilities.iter().copied().collect(),
                    trigger_source: authority.trigger_source,
                    created_at: now,
                    expires_at: now + ttl,
                    cancelled: false,
                    remaining_native_calls: max_native_calls,
                    owned_target_job: None,
                    owned_target_process: None,
                    terminate_owned_target_on_close: false,
                },
            );
            Ok(BeginNativeSessionResponse {
                execution_id: execution_id.to_string(),
                button_id: authority.button_id,
                session_token: token,
                subject_type: authority.subject_type,
                subject_id: authority.subject_id,
                revision_hash: authority.revision_hash,
                grant_id: authority.grant_id,
                capabilities: authority.capabilities,
                expires_in_ms: ttl.as_millis() as u64,
                max_native_calls,
            })
        })
    }

    fn session_mut<'a>(
        inner: &'a mut RegistryInner,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
    ) -> NativeResult<&'a mut NativeExecutionSession> {
        if !inner.sessions.contains_key(&authorization.execution_id) {
            return match inner.terminal.get(&authorization.execution_id) {
                Some(TerminalRecord {
                    state: TerminalState::Cancelled,
                    ..
                }) => Err(NativeAuthError::new(
                    NativeErrorCode::SessionCancelled,
                    "The native execution session was cancelled.",
                )),
                Some(TerminalRecord {
                    state: TerminalState::Expired,
                    ..
                }) => Err(NativeAuthError::new(
                    NativeErrorCode::SessionExpired,
                    "The native execution session expired.",
                )),
                None => Err(NativeAuthError::new(
                    NativeErrorCode::SessionNotFound,
                    "The native execution session was not found.",
                )),
            };
        }
        let session = inner
            .sessions
            .get_mut(&authorization.execution_id)
            .expect("session presence checked");
        if session.cancelled {
            return Err(NativeAuthError::new(
                NativeErrorCode::SessionCancelled,
                "The native execution session was cancelled.",
            ));
        }
        if session.window_label != window_label {
            return Err(NativeAuthError::new(
                NativeErrorCode::SessionWindowMismatch,
                "The native execution session belongs to another window.",
            ));
        }
        let digest = token_digest(&authorization.session_token);
        if session.token_digest.ct_eq(&digest).unwrap_u8() != 1 {
            return Err(NativeAuthError::new(
                NativeErrorCode::SessionTokenInvalid,
                "The native execution session token is invalid.",
            ));
        }
        Ok(session)
    }

    pub fn authorize(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
        required: &[Capability],
    ) -> NativeResult<()> {
        self.revalidate_current_authority(authorization, window_label)?;
        self.with_pruned_inner(|inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            if !required
                .iter()
                .all(|capability| session.allowed_capabilities.contains(capability))
            {
                return Err(NativeAuthError::new(
                    NativeErrorCode::CapabilityDenied,
                    "The native execution session lacks a required capability.",
                ));
            }
            if session.remaining_native_calls == 0 {
                return Err(NativeAuthError::new(
                    NativeErrorCode::RateLimited,
                    "The native execution session exhausted its call budget.",
                ));
            }
            session.remaining_native_calls -= 1;
            Ok(())
        })
    }

    /// Authorizes a keyboard or mouse operation only after an exact target has
    /// been bound to the native session. The absence check happens before the
    /// call budget is consumed, so a global workflow cannot spend its budget
    /// while attempting to direct input at an arbitrary foreground window.
    pub fn authorize_bound_target(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
        required: &[Capability],
    ) -> NativeResult<TargetWindowIdentity> {
        self.revalidate_current_authority(authorization, window_label)?;
        self.with_pruned_inner(|inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            if !required
                .iter()
                .all(|capability| session.allowed_capabilities.contains(capability))
            {
                return Err(NativeAuthError::new(
                    NativeErrorCode::CapabilityDenied,
                    "The native execution session lacks a required capability.",
                ));
            }
            let target = session.target_window.ok_or_else(|| {
                NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "No exact native input target has been bound.",
                )
            })?;
            session.ensure_owned_target_running()?;
            if session.remaining_native_calls == 0 {
                return Err(NativeAuthError::new(
                    NativeErrorCode::RateLimited,
                    "The native execution session exhausted its call budget.",
                ));
            }
            session.remaining_native_calls -= 1;
            Ok(target)
        })
    }

    /// Binds a previously global session to one exact native target. Binding is
    /// one-way: a session cannot be redirected to a different window later.
    #[cfg(test)]
    pub fn bind_target(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
        target: TargetWindowIdentity,
    ) -> NativeResult<()> {
        self.revalidate_current_authority(authorization, window_label)?;
        self.with_pruned_inner(|inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            match session.target_window {
                None => {
                    session.target_window = Some(target);
                    Ok(())
                }
                Some(existing) if existing == target => Ok(()),
                Some(_) => Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The native execution session is already bound to another target.",
                )),
            }
        })
    }

    /// Atomically binds an exact member of the private launcher Job Object and
    /// retains both the Job Object and exact process handle for the session.
    pub fn bind_target_with_owned_job(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
        target: TargetWindowIdentity,
        mut process: OwnedTargetProcess,
        job: OwnedTargetJob,
        terminate_on_session_end: bool,
    ) -> NativeResult<()> {
        if target.process_id() != process.process_id()
            || !process.is_running()?
            || !job.contains_process(&process)?
        {
            return Err(NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The launched target was not an exact member of the private launcher job.",
            ));
        }
        self.revalidate_current_authority(authorization, window_label)?;
        process.arm_termination(Some(target))?;
        self.with_pruned_inner(move |inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            if session.target_window.is_some()
                || session.owned_target_job.is_some()
                || session.owned_target_process.is_some()
            {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The native execution session is already bound to a target.",
                ));
            }
            session.target_window = Some(target);
            session.owned_target_job = Some(job);
            session.owned_target_process = Some(process);
            session.terminate_owned_target_on_close = terminate_on_session_end;
            Ok(())
        })
    }

    /// Atomically binds a broker-owned target proven to be a new exact
    /// process. The retained kernel handle is the sole termination authority;
    /// cleanup never reopens by PID.
    pub fn bind_target_with_owned_process(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
        target: TargetWindowIdentity,
        mut process: OwnedTargetProcess,
        terminate_on_session_end: bool,
    ) -> NativeResult<()> {
        if target.process_id() != process.process_id() || !process.is_running()? {
            return Err(NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The broker launch target did not retain its exact process identity.",
            ));
        }
        process.revalidate_identity()?;
        self.revalidate_current_authority(authorization, window_label)?;
        process.arm_termination(Some(target))?;
        self.with_pruned_inner(move |inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            if session.target_window.is_some()
                || session.owned_target_job.is_some()
                || session.owned_target_process.is_some()
            {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The native execution session is already bound to a target.",
                ));
            }
            session.target_window = Some(target);
            session.owned_target_process = Some(process);
            session.terminate_owned_target_on_close = terminate_on_session_end;
            Ok(())
        })
    }

    /// Revalidates the exact persisted authority bound to this session without
    /// consuming a native-call budget entry.
    pub fn revalidate_current_authority(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
    ) -> NativeResult<NativeSessionStatus> {
        let (expectation, target_window) = self.with_pruned_inner(|inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            session.ensure_owned_target_running()?;
            Ok((
                AuthorizationExpectation {
                    expected_button_id: session.button_id.clone(),
                    subject_type: session.subject_type,
                    subject_id: session.subject_id.clone(),
                    expected_revision_hash: session.revision_hash.clone(),
                    expected_grant_id: session.grant_id.clone(),
                    expected_capabilities: session.allowed_capabilities.iter().copied().collect(),
                },
                session.target_window,
            ))
        })?;

        if let Some(app) = &self.app {
            let verified = match verify_authorization(app, &expectation) {
                Ok(verified) => verified,
                Err(error) => {
                    self.invalidate_if_same(authorization, window_label);
                    return Err(error);
                }
            };
            if let Err(error) = revalidate_target(&verified.button, target_window) {
                self.invalidate_if_same(authorization, window_label);
                return Err(error);
            }
        }

        self.status(authorization, window_label)
    }

    fn invalidate_if_same(&self, authorization: &NativeExecutionAuthorization, window_label: &str) {
        let removed = if let Ok(mut inner) = self.inner.lock() {
            let expected_digest = token_digest(&authorization.session_token);
            let is_same = inner
                .sessions
                .get(&authorization.execution_id)
                .is_some_and(|session| {
                    session.window_label == window_label
                        && session.token_digest.ct_eq(&expected_digest).unwrap_u8() == 1
                });
            if is_same {
                let removed = inner.sessions.remove(&authorization.execution_id);
                Self::record_terminal(
                    &mut inner,
                    authorization.execution_id.clone(),
                    TerminalState::Cancelled,
                );
                removed
            } else {
                None
            }
        } else {
            None
        };
        if let Some(session) = removed {
            let _ = session.terminate_and_reap_owned_target();
        }
    }

    pub fn status(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
    ) -> NativeResult<NativeSessionStatus> {
        self.with_pruned_inner(|inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            Ok(NativeSessionStatus {
                execution_id: session.execution_id.clone(),
                button_id: session.button_id.clone(),
                subject_type: session.subject_type,
                subject_id: session.subject_id.clone(),
                revision_hash: session.revision_hash.clone(),
                grant_id: session.grant_id.clone(),
                capabilities: session.allowed_capabilities.iter().copied().collect(),
                trigger_source: session.trigger_source,
                created_ago_ms: session.created_at.elapsed().as_millis() as u64,
                expires_in_ms: session
                    .expires_at
                    .saturating_duration_since(Instant::now())
                    .as_millis() as u64,
                remaining_native_calls: session.remaining_native_calls,
                cancelled: session.cancelled,
            })
        })
    }

    /// Resolves the foreground HWND at the side-effect boundary and, for a
    /// contextual session, requires it to be the exact target captured before
    /// consent. This check does not consume the native-call budget.
    pub fn foreground_target(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
    ) -> NativeResult<windows::Win32::Foundation::HWND> {
        let target_window = self.with_pruned_inner(|inner| {
            let session = Self::session_mut(inner, authorization, window_label)?;
            session.ensure_owned_target_running()?;
            Ok(session.target_window)
        })?;
        foreground_window_for_target(target_window)
    }

    pub fn close(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
    ) -> NativeResult<()> {
        let mut session = self.with_pruned_inner(|inner| {
            Self::session_mut(inner, authorization, window_label)?;
            let session = inner
                .sessions
                .remove(&authorization.execution_id)
                .expect("session presence checked");
            inner.terminal.remove(&authorization.execution_id);
            Ok(session)
        })?;
        if session.terminate_owned_target_on_close {
            session.terminate_and_reap_owned_target()?;
        } else {
            match (&session.owned_target_job, &mut session.owned_target_process) {
                (Some(job), Some(process)) => {
                    // A normal completed close keeps ordinary direct launches
                    // alive. Cancellation, expiry, authority invalidation, and
                    // window teardown skip this disarm and therefore kill only
                    // the exact attached child tree.
                    job.disarm()?;
                    process.disarm_termination();
                }
                (None, Some(process)) => process.disarm_termination(),
                (None, None) => {}
                (Some(_), None) => return Err(NativeAuthError::platform_failure()),
            }
        }
        Ok(())
    }

    pub fn cancel(
        &self,
        authorization: &NativeExecutionAuthorization,
        window_label: &str,
    ) -> NativeResult<()> {
        let session = self.with_pruned_inner(|inner| {
            Self::session_mut(inner, authorization, window_label)?;
            let session = inner
                .sessions
                .remove(&authorization.execution_id)
                .expect("session presence checked");
            Self::record_terminal(
                inner,
                authorization.execution_id.clone(),
                TerminalState::Cancelled,
            );
            Ok(session)
        })?;
        session.terminate_and_reap_owned_target()
    }

    pub fn remove_window(&self, window_label: &str) {
        let _ = self.invalidate_window(window_label);
    }

    /// Reload recovery must observe revocation/owned-target cleanup failures.
    pub fn invalidate_window(&self, window_label: &str) -> NativeResult<()> {
        let removed = {
            let mut inner = self
                .inner
                .lock()
                .map_err(|_| NativeAuthError::platform_failure())?;
            let mut removed = Self::take_expired_sessions(&mut inner);
            inner
                .pending
                .retain(|_, pending| pending.window_label != window_label);
            let removed_ids = inner
                .sessions
                .iter()
                .filter(|(_, session)| session.window_label == window_label)
                .map(|(execution_id, _)| execution_id.clone())
                .collect::<Vec<_>>();
            removed.extend(
                removed_ids
                    .into_iter()
                    .filter_map(|execution_id| inner.sessions.remove(&execution_id)),
            );
            inner.consent_attempts.remove(window_label);
            Self::prune_terminal(&mut inner);
            removed
        };
        Self::cleanup_removed_sessions(removed)
    }
}

#[cfg(test)]
impl Default for NativeSessionRegistry {
    fn default() -> Self {
        Self {
            inner: Mutex::new(RegistryInner::default()),
            app: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_auth::context::target_window_identity_for_test;

    #[test]
    fn window_enumeration_classifier_distinguishes_callback_stop_from_api_failure() {
        assert!(is_valid_window_process_identity(8, 7));
        assert!(!is_valid_window_process_identity(0, 7));
        assert!(!is_valid_window_process_identity(8, 0));
        assert!(!is_valid_window_process_identity(0, 0));
        assert!(!classify_window_enumeration(true, false).unwrap());
        assert!(classify_window_enumeration(true, true).unwrap());
        assert!(classify_window_enumeration(false, true).unwrap());
        assert_eq!(
            classify_window_enumeration(false, false)
                .expect_err("genuine enumeration failure must block termination")
                .code,
            NativeErrorCode::PlatformFailure
        );
        assert_eq!(
            require_exclusive_visible_window(true)
                .expect_err("an extra visible window must refuse destructive cleanup")
                .code,
            NativeErrorCode::ContextMismatch
        );
        assert!(require_exclusive_visible_window(false).is_ok());

        let owned = target_window_identity_for_test(42, 7, 8);
        assert!(is_exact_owned_window(7, Some(owned), owned));
        assert!(!is_exact_owned_window(
            7,
            Some(owned),
            target_window_identity_for_test(42, 7, 9)
        ));
        assert!(!is_exact_owned_window(
            7,
            Some(owned),
            target_window_identity_for_test(42, 9, 8)
        ));
    }

    /// A direct, long-lived child used only to prove Job Object ownership.
    /// The Drop implementation always cleans up that exact process handle if
    /// a test fails before the registry has reaped it.
    struct OwnedTestChild {
        child: std::process::Child,
    }

    impl OwnedTestChild {
        fn spawn() -> Self {
            Self {
                child: std::process::Command::new("cmd.exe")
                    .args(["/C", "ping -n 30 127.0.0.1 > NUL"])
                    .spawn()
                    .expect("spawn exact owned test child"),
            }
        }

        fn process_id(&self) -> u32 {
            self.child.id()
        }

        fn assert_reaped(&mut self) {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                if self
                    .child
                    .try_wait()
                    .expect("query exact owned test child")
                    .is_some()
                {
                    return;
                }
                assert!(
                    Instant::now() < deadline,
                    "the exact owned test child was not terminated and reaped"
                );
                std::thread::sleep(Duration::from_millis(20));
            }
        }

        fn assert_still_running(&mut self) {
            std::thread::sleep(Duration::from_millis(50));
            assert!(
                self.child
                    .try_wait()
                    .expect("query exact owned test child")
                    .is_none(),
                "normal close must not terminate a child unless the explicit policy requests it"
            );
        }
    }

    impl Drop for OwnedTestChild {
        fn drop(&mut self) {
            if self.child.try_wait().ok().flatten().is_none() {
                let _ = self.child.kill();
            }
            let _ = self.child.wait();
        }
    }

    fn wait_for_direct_child_process(parent_process_id: u32) -> OwnedTargetProcess {
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
                .expect("snapshot exact child processes");
            let process_id = {
                let mut entry = PROCESSENTRY32W {
                    dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                    ..Default::default()
                };
                unsafe { Process32FirstW(snapshot, &mut entry) }
                    .expect("read first exact process snapshot entry");
                loop {
                    if entry.th32ParentProcessID == parent_process_id {
                        break Some(entry.th32ProcessID);
                    }
                    match unsafe { Process32NextW(snapshot, &mut entry) } {
                        Ok(()) => {}
                        Err(_) if unsafe { GetLastError() } == ERROR_NO_MORE_FILES => break None,
                        Err(_) => panic!("read exact process snapshot entry"),
                    }
                }
            };
            unsafe {
                let _ = CloseHandle(snapshot);
            }
            if let Some(process_id) = process_id {
                return OwnedTargetProcess::open_unarmed(process_id)
                    .expect("pin exact direct descendant process");
            }
            assert!(
                Instant::now() < deadline,
                "the resumed exact child did not create its expected inert descendant"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn suspended_spawn_installs_private_job_before_resuming_exact_child() {
        let mut command = std::process::Command::new("cmd.exe");
        command.args(["/D", "/S", "/C", "ping -n 30 127.0.0.1 > NUL"]);
        let (mut child, job) = OwnedTargetJob::spawn_suspended(&mut command)
            .expect("spawn exact child into private job before resume");
        let process =
            OwnedTargetProcess::open_unarmed(child.id()).expect("pin exact resumed process");

        assert!(job
            .contains_process(&process)
            .expect("query exact private job membership"));
        assert!(process.is_running().expect("query exact process state"));
        let descendant = wait_for_direct_child_process(child.id());
        assert!(job
            .contains_process(&descendant)
            .expect("query inherited private job membership"));

        job.terminate().expect("terminate only the private job");
        process
            .wait_for_exit(Duration::from_secs(5))
            .expect("observe exact process exit");
        descendant
            .wait_for_exit(Duration::from_secs(5))
            .expect("observe exact descendant exit");
        child.wait().expect("reap exact child");
        assert!(child.try_wait().expect("query reaped child").is_some());
    }

    fn authority() -> SessionAuthority {
        SessionAuthority {
            window_label: "main".into(),
            button_id: "button-1".into(),
            target_window: None,
            subject_type: SubjectType::Workflow,
            subject_id: "workflow-1".into(),
            revision_hash: format!("wb1:{}", "a".repeat(64)),
            grant_id: "grant-1".into(),
            capabilities: vec![Capability::WindowInspect],
            trigger_source: TriggerSource::ButtonList,
        }
    }

    fn create(registry: &NativeSessionRegistry, execution_id: &str) -> BeginNativeSessionResponse {
        create_with_ttl(registry, execution_id, 10_000)
    }

    fn create_with_ttl(
        registry: &NativeSessionRegistry,
        execution_id: &str,
        ttl_ms: u64,
    ) -> BeginNativeSessionResponse {
        let authority = authority();
        registry
            .reserve(execution_id, "main", &authority.button_id)
            .unwrap();
        registry
            .bind_pending_authority(execution_id, &authority)
            .unwrap();
        registry
            .insert(execution_id, authority, Some(ttl_ms), Some(2))
            .unwrap()
    }

    fn bind_owned_test_child(
        registry: &NativeSessionRegistry,
        execution_id: &str,
        ttl_ms: u64,
        terminate_on_session_end: bool,
    ) -> (NativeExecutionAuthorization, OwnedTestChild) {
        let response = create_with_ttl(registry, execution_id, ttl_ms);
        let authorization = NativeExecutionAuthorization {
            execution_id: execution_id.into(),
            session_token: response.session_token,
        };
        let child = OwnedTestChild::spawn();
        let process_id = child.process_id();
        let job = OwnedTargetJob::attach(&child.child).expect("attach exact child to owned job");
        let process =
            OwnedTargetProcess::open_unarmed(process_id).expect("open exact child process");
        registry
            .bind_target_with_owned_job(
                &authorization,
                "main",
                target_window_identity_for_test(8, process_id, 7),
                process,
                job,
                terminate_on_session_end,
            )
            .expect("bind exact child and its owned job");
        (authorization, child)
    }

    fn bind_owned_broker_test_child(
        registry: &NativeSessionRegistry,
        execution_id: &str,
        ttl_ms: u64,
        terminate_on_session_end: bool,
    ) -> (NativeExecutionAuthorization, OwnedTestChild) {
        let response = create_with_ttl(registry, execution_id, ttl_ms);
        let authorization = NativeExecutionAuthorization {
            execution_id: execution_id.into(),
            session_token: response.session_token,
        };
        let child = OwnedTestChild::spawn();
        let process_id = child.process_id();
        let process =
            OwnedTargetProcess::open_unarmed(process_id).expect("open exact broker child process");
        registry
            .bind_target_with_owned_process(
                &authorization,
                "main",
                target_window_identity_for_test(8, process_id, 7),
                process,
                terminate_on_session_end,
            )
            .expect("bind exact broker child process");
        (authorization, child)
    }

    #[test]
    fn token_is_random_and_only_digest_authorizes() {
        let registry = NativeSessionRegistry::default();
        let first = create(&registry, "one");
        let second = create(&registry, "two");
        assert_ne!(first.session_token, second.session_token);
        assert_eq!(first.session_token.len(), 43);
        let wrong = NativeExecutionAuthorization {
            execution_id: "one".into(),
            session_token: second.session_token,
        };
        assert_eq!(
            registry
                .authorize(&wrong, "main", &[Capability::WindowInspect])
                .unwrap_err()
                .code,
            NativeErrorCode::SessionTokenInvalid
        );
    }

    #[test]
    fn revalidation_preserves_budget_and_exact_button_identity() {
        let registry = NativeSessionRegistry::default();
        let response = create(&registry, "one");
        assert_eq!(response.button_id, "button-1");
        let authorization = NativeExecutionAuthorization {
            execution_id: "one".into(),
            session_token: response.session_token,
        };
        let before = registry.status(&authorization, "main").unwrap();
        let revalidated = registry
            .revalidate_current_authority(&authorization, "main")
            .unwrap();
        assert_eq!(revalidated.button_id, "button-1");
        assert_eq!(
            before.remaining_native_calls,
            revalidated.remaining_native_calls
        );
    }

    #[test]
    fn expiry_and_window_teardown_remove_all_authority() {
        let registry = NativeSessionRegistry::default();
        let expiring_authority = authority();
        registry
            .reserve("expiring", "main", &expiring_authority.button_id)
            .unwrap();
        registry
            .bind_pending_authority("expiring", &expiring_authority)
            .unwrap();
        let response = registry
            .insert("expiring", expiring_authority, Some(1), Some(2))
            .unwrap();
        let authorization = NativeExecutionAuthorization {
            execution_id: "expiring".into(),
            session_token: response.session_token,
        };
        std::thread::sleep(Duration::from_millis(2));
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionExpired
        );

        registry.reserve("pending", "main", "button-1").unwrap();
        registry.remove_window("main");
        assert_eq!(
            registry
                .insert("pending", authority(), Some(10_000), Some(2))
                .unwrap_err()
                .code,
            NativeErrorCode::InvalidInput
        );
    }

    #[test]
    fn document_invalidation_rejects_old_consent_and_tokens_without_touching_other_windows() {
        let registry = NativeSessionRegistry::default();
        let first = authority();
        registry
            .reserve("old-active", "main", &first.button_id)
            .unwrap();
        registry
            .bind_pending_authority("old-active", &first)
            .unwrap();
        let response = registry
            .insert("old-active", first, Some(10_000), Some(2))
            .unwrap();
        let authorization = NativeExecutionAuthorization {
            execution_id: "old-active".into(),
            session_token: response.session_token,
        };
        registry.reserve("old-consent", "main", "button-1").unwrap();
        registry
            .bind_pending_authority("old-consent", &authority())
            .unwrap();
        let mut other = authority();
        other.window_label = "other".into();
        registry
            .reserve("other-consent", "other", &other.button_id)
            .unwrap();
        registry
            .bind_pending_authority("other-consent", &other)
            .unwrap();
        registry.invalidate_window("main").unwrap();
        assert!(registry.status(&authorization, "main").is_err());
        assert!(registry
            .insert("old-consent", authority(), Some(10_000), Some(2))
            .is_err());
        assert!(registry
            .insert("other-consent", other, Some(10_000), Some(2))
            .is_ok());
    }

    #[test]
    fn cancellation_terminates_and_reaps_only_the_exact_owned_child() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_test_child(&registry, "owned-cancel", 10_000, false);

        registry.cancel(&authorization, "main").unwrap();
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionCancelled
        );
        child.assert_reaped();
    }

    #[test]
    fn expiry_terminates_and_reaps_only_the_exact_owned_child() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_test_child(&registry, "owned-expiry", 100, false);

        std::thread::sleep(Duration::from_millis(125));
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionExpired
        );
        child.assert_reaped();
    }

    #[test]
    fn explicit_termination_on_close_reaps_only_the_exact_owned_child() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_test_child(&registry, "owned-close", 10_000, true);

        registry.close(&authorization, "main").unwrap();
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionNotFound
        );
        child.assert_reaped();
    }

    #[test]
    fn ordinary_close_disarms_the_exact_owned_child_job() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_test_child(&registry, "owned-normal-close", 10_000, false);

        registry.close(&authorization, "main").unwrap();
        child.assert_still_running();
    }

    #[test]
    fn broker_cancellation_reaps_exact_target_and_preserves_unrelated_sibling() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_broker_test_child(&registry, "broker-cancel", 10_000, false);
        let mut unrelated = OwnedTestChild::spawn();

        registry.cancel(&authorization, "main").unwrap();
        child.assert_reaped();
        unrelated.assert_still_running();
    }

    #[test]
    fn broker_expiry_reaps_exact_target_outside_registry_lock() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_broker_test_child(&registry, "broker-expiry", 100, false);
        let mut unrelated = OwnedTestChild::spawn();

        std::thread::sleep(Duration::from_millis(125));
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionExpired
        );
        child.assert_reaped();
        unrelated.assert_still_running();
        assert!(registry.inner.try_lock().is_ok());
    }

    #[test]
    fn broker_close_policy_distinguishes_success_from_explicit_cleanup() {
        let registry = NativeSessionRegistry::default();
        let (success_authorization, mut success_child) =
            bind_owned_broker_test_child(&registry, "broker-success", 10_000, false);
        registry.close(&success_authorization, "main").unwrap();
        success_child.assert_still_running();

        let (cleanup_authorization, mut cleanup_child) =
            bind_owned_broker_test_child(&registry, "broker-cleanup", 10_000, true);
        registry.close(&cleanup_authorization, "main").unwrap();
        cleanup_child.assert_reaped();
    }

    #[test]
    fn broker_window_teardown_reaps_only_exact_target() {
        let registry = NativeSessionRegistry::default();
        let (_authorization, mut child) =
            bind_owned_broker_test_child(&registry, "broker-window", 10_000, false);
        let mut unrelated = OwnedTestChild::spawn();

        registry.remove_window("main");
        child.assert_reaped();
        unrelated.assert_still_running();
    }

    #[test]
    fn broker_authority_invalidation_reaps_only_exact_target() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_broker_test_child(&registry, "broker-revoked", 10_000, false);
        let mut unrelated = OwnedTestChild::spawn();

        registry.invalidate_if_same(&authorization, "main");
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionCancelled
        );
        child.assert_reaped();
        unrelated.assert_still_running();
    }

    #[test]
    fn bound_target_authorization_rejects_an_exited_owned_process_without_spending_budget() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_test_child(&registry, "owned-exited", 10_000, false);
        let before = registry
            .status(&authorization, "main")
            .unwrap()
            .remaining_native_calls;

        child.child.kill().expect("terminate exact owned child");
        child.child.wait().expect("reap exact owned child");
        assert_eq!(
            registry
                .authorize_bound_target(&authorization, "main", &[Capability::WindowInspect])
                .expect_err("exited exact target")
                .code,
            NativeErrorCode::ContextMismatch
        );
        assert_eq!(
            registry
                .status(&authorization, "main")
                .unwrap()
                .remaining_native_calls,
            before
        );
        registry.cancel(&authorization, "main").unwrap();
    }

    #[test]
    fn binding_rejects_an_external_process_and_cleans_only_the_private_job() {
        let registry = NativeSessionRegistry::default();
        let response = create(&registry, "external-target");
        let authorization = NativeExecutionAuthorization {
            execution_id: "external-target".into(),
            session_token: response.session_token,
        };
        let mut member = OwnedTestChild::spawn();
        let mut external = OwnedTestChild::spawn();
        let job = OwnedTargetJob::attach(&member.child).expect("attach exact private-job member");
        let external_process = OwnedTargetProcess::open_unarmed(external.process_id())
            .expect("open external process object");

        assert_eq!(
            registry
                .bind_target_with_owned_job(
                    &authorization,
                    "main",
                    target_window_identity_for_test(8, external.process_id(), 7),
                    external_process,
                    job,
                    false,
                )
                .expect_err("external process must not bind")
                .code,
            NativeErrorCode::ContextMismatch
        );
        member.assert_reaped();
        external.assert_still_running();
        registry.cancel(&authorization, "main").unwrap();
    }

    #[test]
    fn window_teardown_terminates_and_reaps_the_exact_owned_child() {
        let registry = NativeSessionRegistry::default();
        let (authorization, mut child) =
            bind_owned_test_child(&registry, "owned-window-close", 10_000, false);

        registry.remove_window("main");
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionNotFound
        );
        child.assert_reaped();
    }

    #[test]
    fn enforces_window_capability_budget_close_and_cancel() {
        let registry = NativeSessionRegistry::default();
        let response = create(&registry, "one");
        let authorization = NativeExecutionAuthorization {
            execution_id: "one".into(),
            session_token: response.session_token,
        };
        assert_eq!(
            registry
                .authorize(&authorization, "other", &[Capability::WindowInspect])
                .unwrap_err()
                .code,
            NativeErrorCode::SessionWindowMismatch
        );
        assert_eq!(
            registry
                .authorize(&authorization, "main", &[Capability::KeyboardInput])
                .unwrap_err()
                .code,
            NativeErrorCode::CapabilityDenied
        );
        registry
            .authorize(&authorization, "main", &[Capability::WindowInspect])
            .unwrap();
        registry
            .authorize(&authorization, "main", &[Capability::WindowInspect])
            .unwrap();
        assert_eq!(
            registry
                .authorize(&authorization, "main", &[Capability::WindowInspect])
                .unwrap_err()
                .code,
            NativeErrorCode::RateLimited
        );
        registry.cancel(&authorization, "main").unwrap();
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionCancelled
        );

        let closed = create(&registry, "closed");
        let authorization = NativeExecutionAuthorization {
            execution_id: "closed".into(),
            session_token: closed.session_token,
        };
        registry.close(&authorization, "main").unwrap();
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionNotFound
        );
    }

    #[test]
    fn input_authorization_requires_a_bound_target_without_spending_budget() {
        let registry = NativeSessionRegistry::default();
        let response = create(&registry, "bound-input");
        let authorization = NativeExecutionAuthorization {
            execution_id: "bound-input".into(),
            session_token: response.session_token,
        };
        let before = registry.status(&authorization, "main").unwrap();

        assert_eq!(
            registry
                .authorize_bound_target(&authorization, "main", &[Capability::WindowInspect],)
                .expect_err("unbound target")
                .code,
            NativeErrorCode::ContextMismatch
        );
        assert_eq!(
            registry
                .status(&authorization, "main")
                .unwrap()
                .remaining_native_calls,
            before.remaining_native_calls
        );

        let target = target_window_identity_for_test(42, 7, 8);
        registry
            .bind_target(&authorization, "main", target)
            .unwrap();
        assert_eq!(
            registry
                .authorize_bound_target(&authorization, "main", &[Capability::WindowInspect],)
                .unwrap(),
            target
        );
        assert_eq!(
            registry
                .status(&authorization, "main")
                .unwrap()
                .remaining_native_calls,
            before.remaining_native_calls - 1
        );
    }

    #[test]
    fn rejects_duplicates_and_removes_window_sessions() {
        let registry = NativeSessionRegistry::default();
        let response = create(&registry, "one");
        assert!(registry.reserve("one", "main", "button-1").is_err());
        registry.remove_window("main");
        let authorization = NativeExecutionAuthorization {
            execution_id: "one".into(),
            session_token: response.session_token,
        };
        assert_eq!(
            registry.status(&authorization, "main").unwrap_err().code,
            NativeErrorCode::SessionNotFound
        );
    }

    #[test]
    fn pending_consent_is_bound_to_the_exact_button_target_and_authority() {
        let registry = NativeSessionRegistry::default();
        let mut bound = authority();
        bound.target_window = Some(target_window_identity_for_test(42, 7, 8));
        registry.reserve("bound", "main", &bound.button_id).unwrap();
        registry
            .bind_pending_authority("bound", &bound)
            .expect("bind exact authority");

        let mut changed = bound.clone();
        changed.grant_id = "other-grant".into();
        assert_eq!(
            registry
                .insert("bound", changed, Some(10_000), Some(2))
                .unwrap_err()
                .code,
            NativeErrorCode::InvalidInput
        );

        let mut changed_target = bound.clone();
        changed_target.target_window = Some(target_window_identity_for_test(43, 7, 8));
        assert_eq!(
            registry
                .insert("bound", changed_target, Some(10_000), Some(2))
                .unwrap_err()
                .code,
            NativeErrorCode::InvalidInput
        );

        registry
            .insert("bound", bound, Some(10_000), Some(2))
            .expect("exact authority remains insertable");
    }

    #[test]
    fn stale_revalidation_cannot_invalidate_a_replacement_session() {
        let registry = NativeSessionRegistry::default();
        let first = create(&registry, "same-id");
        let stale = NativeExecutionAuthorization {
            execution_id: "same-id".into(),
            session_token: first.session_token,
        };
        registry.close(&stale, "main").unwrap();

        let replacement = create(&registry, "same-id");
        let current = NativeExecutionAuthorization {
            execution_id: "same-id".into(),
            session_token: replacement.session_token,
        };
        registry.invalidate_if_same(&stale, "main");

        assert_eq!(
            registry.status(&current, "main").unwrap().button_id,
            "button-1"
        );
    }

    #[test]
    fn native_consent_reservations_are_single_flight_and_rate_limited() {
        let registry = NativeSessionRegistry::default();
        registry.reserve("first", "main", "button-1").unwrap();
        assert_eq!(
            registry
                .reserve("concurrent", "main", "button-1")
                .expect_err("one pending prompt per window")
                .code,
            NativeErrorCode::RateLimited
        );
        registry.release_reservation("first");

        for index in 1..MAX_CONSENT_ATTEMPTS_PER_WINDOW {
            let execution_id = format!("attempt-{index}");
            registry
                .reserve(&execution_id, "main", "button-1")
                .expect("bounded attempt");
            registry.release_reservation(&execution_id);
        }
        assert_eq!(
            registry
                .reserve("prompt-spam", "main", "button-1")
                .expect_err("per-window consent attempt limit")
                .code,
            NativeErrorCode::RateLimited
        );
    }

    #[test]
    fn terminal_records_are_age_and_count_bounded() {
        let registry = NativeSessionRegistry::default();
        let mut inner = registry.lock().unwrap();
        inner.terminal.insert(
            "old".into(),
            TerminalRecord {
                state: TerminalState::Cancelled,
                recorded_at: Instant::now() - TERMINAL_RETENTION - Duration::from_millis(1),
            },
        );
        NativeSessionRegistry::prune_terminal(&mut inner);
        assert!(!inner.terminal.contains_key("old"));

        for index in 0..=MAX_TERMINAL_RECORDS {
            NativeSessionRegistry::record_terminal(
                &mut inner,
                format!("terminal-{index}"),
                TerminalState::Cancelled,
            );
        }
        assert_eq!(inner.terminal.len(), MAX_TERMINAL_RECORDS);
    }

    #[test]
    fn abandoned_expired_sessions_are_pruned_on_new_reservations() {
        let registry = NativeSessionRegistry::default();
        let authority = authority();
        registry
            .reserve("abandoned", "main", &authority.button_id)
            .unwrap();
        registry
            .bind_pending_authority("abandoned", &authority)
            .unwrap();
        registry
            .insert("abandoned", authority, Some(1), Some(2))
            .unwrap();
        std::thread::sleep(Duration::from_millis(2));

        registry.reserve("fresh", "main", "button-1").unwrap();
        let inner = registry.lock().unwrap();
        assert!(!inner.sessions.contains_key("abandoned"));
        assert!(matches!(
            inner.terminal.get("abandoned").map(|record| record.state),
            Some(TerminalState::Expired)
        ));
    }
}
