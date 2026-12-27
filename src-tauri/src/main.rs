#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native_auth;
mod secure_storage;
mod storage_runtime;
mod windows_smoke_reset;

use arboard::Clipboard;
use base64::{engine::general_purpose, Engine as _};
use enigo::{Enigo, Key, KeyboardControllable, MouseButton, MouseControllable};
use image::ImageEncoder;
use native_auth::capabilities::{dangerous_command_capabilities, Capability};
use native_auth::context::{foreground_window_for_target, target_window_identity};
use native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use native_auth::sessions::{
    observe_process_identity, NativeExecutionAuthorization, NativeSessionRegistry, OwnedTargetJob,
    OwnedTargetProcess, ProcessIdentity,
};
use screenshots::Screen;
use secure_storage::{decrypt_from_base64, encrypt_to_base64};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, VecDeque};
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use thiserror::Error;
use windows::Win32::Foundation::{CloseHandle, BOOL, FILETIME, HWND, LPARAM, RECT};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::SystemInformation::GetSystemTimePreciseAsFileTime;
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
    MOD_SHIFT, MOD_WIN,
};
use windows::Win32::UI::Shell::{
    ApplicationActivationManager, IApplicationActivationManager, AO_NOERRORUI,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, EnumWindows, GetClassNameW, GetForegroundWindow, GetSystemMetrics,
    GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    MoveWindow, PeekMessageW, SetForegroundWindow, ShowWindow, TranslateMessage, MSG, PM_REMOVE,
    SM_CXSCREEN, SM_CYSCREEN, SW_MAXIMIZE, SW_SHOW, WM_HOTKEY,
};

#[derive(Error, Debug)]
enum PlatformError {
    #[error("window not found")]
    WindowNotFound,
}

type Result<T> = std::result::Result<T, String>;

enum HotkeyCommand {
    Current(mpsc::Sender<Vec<String>>),
    ApplyExact {
        hotkeys: Vec<String>,
        reply: mpsc::Sender<NativeResult<Vec<String>>>,
    },
}

#[derive(Clone)]
struct HotkeyService {
    sender: mpsc::Sender<HotkeyCommand>,
    sync_lock: Arc<Mutex<()>>,
}

#[derive(Default)]
struct SecurityState {
    capture_screen_calls: VecDeque<Instant>,
    window_ops_calls: VecDeque<Instant>,
    set_hotkeys_calls: VecDeque<Instant>,
}

fn env_flag(name: &str) -> bool {
    parse_env_flag(std::env::var(name).ok().as_deref())
}

fn parse_env_flag(value: Option<&str>) -> bool {
    value.is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true"))
}

fn parse_csv_env(name: &str) -> Vec<String> {
    parse_csv(&std::env::var(name).unwrap_or_default())
}

fn parse_csv(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn is_allowed_case_insensitive(value: &str, allowlist: &[String]) -> bool {
    allowlist
        .iter()
        .any(|a| value.eq_ignore_ascii_case(a.as_str()))
}

fn basename_lower(path_like: &str) -> String {
    basename(path_like).to_ascii_lowercase()
}

fn basename(path_like: &str) -> String {
    path_like
        .split(['\\', '/'])
        .next_back()
        .unwrap_or(path_like)
        .to_string()
}

fn rate_limit(queue: &mut VecDeque<Instant>, window: Duration, max: usize) -> Result<()> {
    rate_limit_at(queue, Instant::now(), window, max)
}

fn rate_limit_at(
    queue: &mut VecDeque<Instant>,
    now: Instant,
    window: Duration,
    max: usize,
) -> Result<()> {
    while let Some(front) = queue.front() {
        if now.duration_since(*front) > window {
            queue.pop_front();
        } else {
            break;
        }
    }
    if queue.len() >= max {
        return Err("rate limit exceeded".into());
    }
    queue.push_back(now);
    Ok(())
}

fn normalize_hotkey_string(raw: &str) -> String {
    native_auth::revision::normalize_runtime_hotkey(raw).unwrap_or_default()
}

fn parse_hotkey(hotkey: &str) -> std::result::Result<(u32, u32), String> {
    // Returns (modifiers, vk)
    let parts: Vec<String> = hotkey
        .split('+')
        .map(|p| p.trim().to_ascii_uppercase())
        .filter(|p| !p.is_empty())
        .collect();

    if parts.is_empty() {
        return Err("Empty hotkey".into());
    }

    let mut mods: u32 = MOD_NOREPEAT.0;
    let mut key_part: Option<String> = None;

    for part in parts {
        match part.as_str() {
            "CTRL" | "CONTROL" => mods |= MOD_CONTROL.0,
            "ALT" => mods |= MOD_ALT.0,
            "SHIFT" => mods |= MOD_SHIFT.0,
            "META" | "WIN" | "WINDOWS" => mods |= MOD_WIN.0,
            other if key_part.is_none() => key_part = Some(other.to_string()),
            _ => return Err("Hotkey contains more than one key".into()),
        }
    }

    let key = key_part.ok_or_else(|| "Hotkey missing key".to_string())?;
    let vk: u32 = if key.len() == 1 {
        let ch = key.as_bytes()[0];
        match ch {
            b'A'..=b'Z' => ch as u32,
            b'0'..=b'9' => ch as u32,
            _ => return Err(format!("Unsupported key: {key}")),
        }
    } else if key.starts_with('F') && key.len() <= 3 {
        let num: u32 = key[1..]
            .parse()
            .map_err(|_| format!("Unsupported function key: {key}"))?;
        if !(1..=24).contains(&num) {
            return Err(format!("Unsupported function key: {key}"));
        }
        // VK_F1 is 0x70
        0x6F + num
    } else {
        match key.as_str() {
            "SPACE" => 0x20,
            "TAB" => 0x09,
            "ENTER" => 0x0D,
            "ESC" | "ESCAPE" => 0x1B,
            "UP" => 0x26,
            "DOWN" => 0x28,
            "LEFT" => 0x25,
            "RIGHT" => 0x27,
            _ => return Err(format!("Unsupported key: {key}")),
        }
    };

    Ok((mods, vk))
}

fn spawn_hotkey_thread(app: tauri::AppHandle) -> HotkeyService {
    let (tx, rx) = mpsc::channel::<HotkeyCommand>();

    thread::spawn(move || {
        let mut next_id: i32 = 1;
        let mut registered: std::collections::HashMap<i32, String> =
            std::collections::HashMap::new();

        fn unregister_ids(
            registered: &mut std::collections::HashMap<i32, String>,
            ids: &[i32],
        ) -> Vec<i32> {
            let mut failed = Vec::new();
            for id in ids {
                let mut removed = false;
                for _ in 0..3 {
                    if unsafe { UnregisterHotKey(HWND::default(), *id).is_ok() } {
                        removed = true;
                        break;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                if removed {
                    registered.remove(id);
                } else {
                    failed.push(*id);
                }
            }
            failed
        }

        fn unregister_all(registered: &mut std::collections::HashMap<i32, String>) {
            let ids = registered.keys().copied().collect::<Vec<_>>();
            let _ = unregister_ids(registered, &ids);
        }

        loop {
            // Pump WM_HOTKEY messages
            unsafe {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, HWND::default(), 0, 0, PM_REMOVE).as_bool() {
                    if msg.message == WM_HOTKEY {
                        let id = msg.wParam.0 as i32;
                        if let Some(hotkey) = registered.get(&id) {
                            let _ = app.emit("wb:global_hotkey", hotkey.clone());
                        }
                    }

                    let _ = TranslateMessage(&msg);
                    let _ = DispatchMessageW(&msg);
                }
            }

            match rx.recv_timeout(Duration::from_millis(30)) {
                Ok(HotkeyCommand::Current(reply)) => {
                    let mut current = registered.values().cloned().collect::<Vec<_>>();
                    current.sort();
                    current.dedup();
                    let _ = reply.send(current);
                }
                Ok(HotkeyCommand::ApplyExact { hotkeys, reply }) => {
                    let desired = hotkeys
                        .iter()
                        .map(|hotkey| normalize_hotkey_string(hotkey))
                        .collect::<BTreeSet<_>>();
                    if desired.contains("") || desired.len() != hotkeys.len() {
                        let _ = reply.send(Err(NativeAuthError::new(
                            NativeErrorCode::HotkeyRegistrationFailed,
                            "The OS-wide hotkey set could not be registered.",
                        )));
                        continue;
                    }

                    let removal_ids = registered
                        .iter()
                        .filter_map(|(id, hotkey)| (!desired.contains(hotkey)).then_some(*id))
                        .collect::<Vec<_>>();
                    if !unregister_ids(&mut registered, &removal_ids).is_empty() {
                        let _ = reply.send(Err(NativeAuthError::new(
                            NativeErrorCode::HotkeyRegistrationFailed,
                            "The OS-wide hotkey set could not be reduced safely.",
                        )));
                        continue;
                    }

                    let current = registered.values().cloned().collect::<BTreeSet<_>>();
                    let additions = desired.difference(&current).cloned().collect::<Vec<_>>();
                    let mut added_ids = Vec::new();
                    let mut failed = false;
                    for normalized in additions {
                        let (mods, vk) = match parse_hotkey(&normalized) {
                            Ok(value) => value,
                            Err(_) => {
                                failed = true;
                                break;
                            }
                        };
                        let id = next_id;
                        next_id = next_id.saturating_add(1);
                        let registered_ok = unsafe {
                            RegisterHotKey(HWND::default(), id, HOT_KEY_MODIFIERS(mods), vk).is_ok()
                        };
                        if !registered_ok {
                            failed = true;
                            break;
                        }
                        registered.insert(id, normalized);
                        added_ids.push(id);
                    }
                    if failed {
                        let _ = unregister_ids(&mut registered, &added_ids);
                        let _ = reply.send(Err(NativeAuthError::new(
                            NativeErrorCode::HotkeyRegistrationFailed,
                            "The OS-wide hotkey set could not be registered.",
                        )));
                    } else {
                        let mut applied = registered.values().cloned().collect::<Vec<_>>();
                        applied.sort();
                        applied.dedup();
                        let _ = reply.send(Ok(applied));
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    unregister_all(&mut registered);
                    break;
                }
            }
        }
    });

    HotkeyService {
        sender: tx,
        sync_lock: Arc::new(Mutex::new(())),
    }
}

impl HotkeyService {
    fn current(&self) -> NativeResult<Vec<String>> {
        let (reply, response) = mpsc::channel();
        self.sender
            .send(HotkeyCommand::Current(reply))
            .map_err(|_| NativeAuthError::platform_failure())?;
        response
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| NativeAuthError::platform_failure())
    }

    fn apply_exact(&self, hotkeys: Vec<String>) -> NativeResult<Vec<String>> {
        let (reply, response) = mpsc::channel();
        self.sender
            .send(HotkeyCommand::ApplyExact { hotkeys, reply })
            .map_err(|_| NativeAuthError::platform_failure())?;
        response
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| NativeAuthError::platform_failure())?
    }
}

trait HotkeyRegistrationBackend {
    fn current_hotkeys(&self) -> NativeResult<Vec<String>>;
    fn apply_exact_hotkeys(&self, hotkeys: Vec<String>) -> NativeResult<Vec<String>>;
}

impl HotkeyRegistrationBackend for HotkeyService {
    fn current_hotkeys(&self) -> NativeResult<Vec<String>> {
        self.current()
    }

    fn apply_exact_hotkeys(&self, hotkeys: Vec<String>) -> NativeResult<Vec<String>> {
        self.apply_exact(hotkeys)
    }
}

fn registration_transition(
    current: &BTreeSet<String>,
    desired: &BTreeSet<String>,
) -> (Vec<String>, Vec<String>) {
    (
        current.intersection(desired).cloned().collect(),
        desired.difference(current).cloned().collect(),
    )
}

fn registration_prompt_metadata(
    plan: &native_auth::db::AuthorizedGlobalHotkeyPlan,
    additions: &[String],
) -> Vec<String> {
    additions
        .iter()
        .filter_map(|hotkey| plan.approval_metadata_by_hotkey.get(hotkey))
        .flatten()
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

fn apply_latest_registration_reductions<B, L>(
    backend: &B,
    load_plan: &mut L,
) -> NativeResult<Vec<String>>
where
    B: HotkeyRegistrationBackend,
    L: FnMut() -> NativeResult<native_auth::db::AuthorizedGlobalHotkeyPlan>,
{
    let latest = match load_plan() {
        Ok(plan) => plan,
        Err(error) => {
            backend.apply_exact_hotkeys(Vec::new())?;
            return Err(error);
        }
    };
    let current = backend
        .current_hotkeys()?
        .into_iter()
        .collect::<BTreeSet<_>>();
    let desired = latest.hotkeys.into_iter().collect::<BTreeSet<_>>();
    let retained = current.intersection(&desired).cloned().collect::<Vec<_>>();
    backend.apply_exact_hotkeys(retained)
}

fn load_authorized_hotkey_plan_or_clear<B, L>(
    backend: &B,
    load_plan: &mut L,
) -> NativeResult<native_auth::db::AuthorizedGlobalHotkeyPlan>
where
    B: HotkeyRegistrationBackend,
    L: FnMut() -> NativeResult<native_auth::db::AuthorizedGlobalHotkeyPlan>,
{
    match load_plan() {
        Ok(plan) => Ok(plan),
        Err(error) => {
            if backend.apply_exact_hotkeys(Vec::new()).is_err() {
                return Err(NativeAuthError::new(
                    NativeErrorCode::HotkeyRegistrationFailed,
                    "The OS-wide hotkey set could not be cleared safely.",
                ));
            }
            Err(error)
        }
    }
}

fn reconcile_hotkey_registration<B, L, C>(
    backend: &B,
    plan: native_auth::db::AuthorizedGlobalHotkeyPlan,
    mut load_plan: L,
    mut request_consent: C,
) -> NativeResult<Vec<String>>
where
    B: HotkeyRegistrationBackend,
    L: FnMut() -> NativeResult<native_auth::db::AuthorizedGlobalHotkeyPlan>,
    C: FnMut(native_auth::consent::HotkeyRegistrationConsentPrompt) -> NativeResult<()>,
{
    let current = backend
        .current_hotkeys()?
        .into_iter()
        .collect::<BTreeSet<_>>();
    let desired = plan.hotkeys.iter().cloned().collect::<BTreeSet<_>>();
    let (reduced, additions) = registration_transition(&current, &desired);
    if reduced.len() != current.len() {
        backend.apply_exact_hotkeys(reduced)?;
    }
    if additions.is_empty() {
        return Ok(desired.into_iter().collect());
    }

    let approved_subjects = registration_prompt_metadata(&plan, &additions);
    if let Err(error) = request_consent(native_auth::consent::HotkeyRegistrationConsentPrompt {
        additions,
        approved_subjects,
    }) {
        apply_latest_registration_reductions(backend, &mut load_plan)?;
        return Err(error);
    }

    let current_plan = match load_plan() {
        Ok(plan) => plan,
        Err(error) => {
            backend.apply_exact_hotkeys(Vec::new())?;
            return Err(error);
        }
    };
    if current_plan != plan {
        apply_latest_registration_reductions(backend, &mut load_plan)?;
        return Err(NativeAuthError::new(
            NativeErrorCode::HotkeyRegistrationFailed,
            "The approved OS-wide hotkey set changed during consent.",
        ));
    }
    let applied = backend.apply_exact_hotkeys(plan.hotkeys)?;
    if applied != current_plan.hotkeys {
        return Err(NativeAuthError::new(
            NativeErrorCode::HotkeyRegistrationFailed,
            "The OS-wide hotkey set could not be registered.",
        ));
    }
    Ok(applied)
}

#[derive(Debug, Serialize)]
struct WindowContext {
    process_name: String,
    process_path: Option<String>,
    window_title: Option<String>,
    window_class_name: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
struct WindowMatch {
    process_name: Option<String>,
    title_contains: Option<String>,
    class_name_contains: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MouseMovePayload {
    x: i32,
    y: i32,
    relative: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MouseClickPayload {
    button: String,
    double: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct LaunchPayload {
    path: String,
    args: Option<Vec<String>>,
    working_directory: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LaunchWindowTargetPayload {
    path: String,
    args: Option<Vec<String>>,
    match_window: WindowMatch,
    timeout_ms: u64,
    terminate_on_session_end: Option<bool>,
}

#[derive(Debug, Serialize)]
struct LaunchWindowTargetResult {
    process_id: u32,
}

#[derive(Debug, Deserialize)]
struct RunCommandPayload {
    command: String,
    args: Option<Vec<String>>,
    shell: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct RunCommandCapturePayload {
    command: String,
    args: Option<Vec<String>>,
    shell: Option<bool>,
    timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
struct CommandCaptureResult {
    stdout: String,
    stderr: String,
    exit_code: i32,
}

const MAX_CAPTURE_STREAM_BYTES: u64 = 1024 * 1024;

struct CapturedStream {
    bytes: Vec<u8>,
    overflowed: bool,
}

#[derive(Debug, Deserialize)]
struct ResizePayload {
    match_window: Option<WindowMatch>,
    width: i32,
    height: i32,
}

#[derive(Debug, Deserialize)]
struct SnapPayload {
    match_window: Option<WindowMatch>,
    position: String,
}

#[derive(Debug, Deserialize)]
struct CapturePayload {
    region: Option<Region>,
}

#[derive(Debug, Deserialize)]
struct Region {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

fn enigo() -> Enigo {
    Enigo::new()
}

fn terminate_and_reap(child: &mut Child, job: Option<&OwnedTargetJob>) -> NativeResult<()> {
    let terminated = job.is_some_and(|job| job.terminate().is_ok());
    if !terminated {
        child
            .kill()
            .map_err(|_| NativeAuthError::platform_failure())?;
    }
    child
        .wait()
        .map(|_| ())
        .map_err(|_| NativeAuthError::platform_failure())
}

fn wait_for_child_with_authority<F>(
    child: &mut Child,
    job: &OwnedTargetJob,
    timeout: Duration,
    persisted_authority_interval: Duration,
    mut check_authority: F,
) -> NativeResult<ExitStatus>
where
    F: FnMut(bool) -> NativeResult<()>,
{
    let started = Instant::now();
    let mut last_persisted_authority_check = Instant::now();
    loop {
        let check_persisted_authority =
            last_persisted_authority_check.elapsed() >= persisted_authority_interval;
        if let Err(error) = check_authority(check_persisted_authority) {
            terminate_and_reap(child, Some(job))?;
            return Err(error);
        }
        if check_persisted_authority {
            last_persisted_authority_check = Instant::now();
        }

        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(_) => {
                terminate_and_reap(child, Some(job))?;
                return Err(NativeAuthError::platform_failure());
            }
        }
        if started.elapsed() >= timeout {
            terminate_and_reap(child, Some(job))?;
            return Err(NativeAuthError::new(
                NativeErrorCode::Timeout,
                "The native command timed out and was terminated.",
            ));
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn read_captured_stream(mut stream: impl Read) -> CapturedStream {
    let mut bytes = Vec::new();
    let _ = stream
        .by_ref()
        .take(MAX_CAPTURE_STREAM_BYTES + 1)
        .read_to_end(&mut bytes);
    let overflowed = bytes.len() as u64 > MAX_CAPTURE_STREAM_BYTES;
    bytes.truncate(MAX_CAPTURE_STREAM_BYTES as usize);
    CapturedStream { bytes, overflowed }
}

fn hwnd_to_context(hwnd: HWND) -> Result<WindowContext> {
    let title = get_window_text(hwnd);
    let class_name = get_window_class(hwnd);
    let (process_name, process_path) = get_process_info(hwnd);

    Ok(WindowContext {
        process_name: process_name.unwrap_or_else(|| "unknown".to_string()),
        process_path,
        window_title: title,
        window_class_name: class_name,
    })
}

fn get_window_text(hwnd: HWND) -> Option<String> {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len == 0 {
            return None;
        }
        let mut buffer: Vec<u16> = vec![0; (len + 1) as usize];
        let written = GetWindowTextW(hwnd, &mut buffer);
        if written == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buffer[..written as usize]))
    }
}

fn get_window_class(hwnd: HWND) -> Option<String> {
    unsafe {
        let mut buffer: [u16; 256] = [0; 256];
        let len = GetClassNameW(hwnd, &mut buffer);
        if len == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buffer[..len as usize]))
    }
}

fn get_process_info(hwnd: HWND) -> (Option<String>, Option<String>) {
    unsafe {
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return (None, None);
        }

        let path = process_image_path(pid);

        let process_name = path.as_ref().map(|p| basename(p));

        (process_name, path)
    }
}

fn process_image_path(process_id: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id).ok()?;
        if handle.is_invalid() {
            return None;
        }
        let mut buffer = vec![0_u16; 32_768];
        let mut length = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buffer.as_mut_ptr()),
            &mut length,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
        if length == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buffer[..length as usize]))
    }
}

fn matches(hwnd: HWND, criteria: &WindowMatch) -> bool {
    if !unsafe { IsWindowVisible(hwnd).as_bool() } {
        return false;
    }
    let title = get_window_text(hwnd).unwrap_or_default().to_lowercase();
    let class_name = get_window_class(hwnd).unwrap_or_default().to_lowercase();
    let (proc_name, _proc_path) = get_process_info(hwnd);
    let proc_name = proc_name.unwrap_or_default().to_lowercase();

    if let Some(p) = &criteria.process_name {
        if proc_name != p.to_lowercase() {
            return false;
        }
    }
    if let Some(t) = &criteria.title_contains {
        if !title.contains(&t.to_lowercase()) {
            return false;
        }
    }
    if let Some(c) = &criteria.class_name_contains {
        if !class_name.contains(&c.to_lowercase()) {
            return false;
        }
    }
    true
}

#[derive(Clone)]
struct EnumContext {
    criteria: WindowMatch,
    found: Option<HWND>,
}

fn find_window(criteria: &WindowMatch) -> Option<HWND> {
    let mut ctx = EnumContext {
        criteria: criteria.clone(),
        found: None,
    };

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut EnumContext);
        if matches(hwnd, &ctx.criteria) {
            ctx.found = Some(hwnd);
            return BOOL(0);
        }
        BOOL(1)
    }

    let lparam = LPARAM(&mut ctx as *mut _ as isize);
    unsafe {
        let _ = EnumWindows(Some(enum_cb), lparam);
    }

    ctx.found
}

#[derive(Clone)]
struct MatchingWindowEnumContext {
    criteria: WindowMatch,
    found: Vec<HWND>,
}

fn find_matching_windows(criteria: &WindowMatch) -> NativeResult<Vec<HWND>> {
    let mut ctx = MatchingWindowEnumContext {
        criteria: criteria.clone(),
        found: Vec::new(),
    };

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut MatchingWindowEnumContext);
        if matches(hwnd, &ctx.criteria) {
            ctx.found.push(hwnd);
        }
        BOOL(1)
    }

    let lparam = LPARAM(&mut ctx as *mut _ as isize);
    let enumeration = unsafe { EnumWindows(Some(enum_cb), lparam) };
    require_complete_window_enumeration(enumeration.is_ok())?;
    Ok(ctx.found)
}

fn require_complete_window_enumeration(succeeded: bool) -> NativeResult<()> {
    if succeeded {
        Ok(())
    } else {
        Err(NativeAuthError::platform_failure())
    }
}

fn newly_matching_windows(
    candidates: Vec<HWND>,
    preexisting_handles: &BTreeSet<usize>,
) -> Vec<HWND> {
    candidates
        .into_iter()
        .filter(|window| !preexisting_handles.contains(&(window.0 as usize)))
        .collect()
}

fn select_exact_window(candidates: &[HWND]) -> NativeResult<Option<HWND>> {
    match candidates {
        [] => Ok(None),
        [window] => Ok(Some(*window)),
        _ => Err(NativeAuthError::new(
            NativeErrorCode::TargetAmbiguous,
            "More than one launched target window matched.",
        )),
    }
}

fn retry_vanished_window_candidate<T>(result: NativeResult<T>) -> NativeResult<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.code == NativeErrorCode::TargetNotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn filetime_value(value: FILETIME) -> u64 {
    (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime)
}

fn process_entry_name(entry: &PROCESSENTRY32W) -> String {
    let length = entry
        .szExeFile
        .iter()
        .position(|value| *value == 0)
        .unwrap_or(entry.szExeFile.len());
    String::from_utf16_lossy(&entry.szExeFile[..length])
}

fn process_parent_id(process_id: u32) -> NativeResult<Option<u32>> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
        .map_err(|_| NativeAuthError::platform_failure())?;
    let result = (|| {
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        unsafe { Process32FirstW(snapshot, &mut entry) }
            .map_err(|_| NativeAuthError::platform_failure())?;
        loop {
            if entry.th32ProcessID == process_id {
                return Ok(Some(entry.th32ParentProcessID));
            }
            match unsafe { Process32NextW(snapshot, &mut entry) } {
                Ok(()) => {}
                Err(_)
                    if unsafe { windows::Win32::Foundation::GetLastError() }
                        == windows::Win32::Foundation::ERROR_NO_MORE_FILES =>
                {
                    return Ok(None)
                }
                Err(_) => return Err(NativeAuthError::platform_failure()),
            }
        }
    })();
    unsafe {
        let _ = CloseHandle(snapshot);
    }
    result
}

struct DirectChildProcessSnapshot {
    identities: Vec<ProcessIdentity>,
    first_observation_error: Option<NativeAuthError>,
}

fn retain_observed_process_identity(
    observation: NativeResult<ProcessIdentity>,
    identities: &mut Vec<ProcessIdentity>,
    first_error: &mut Option<NativeAuthError>,
) {
    match observation {
        Ok(identity) => identities.push(identity),
        Err(error) if first_error.is_none() => *first_error = Some(error),
        Err(_) => {}
    }
}

fn snapshot_direct_child_process_identities(
    expected_basename: &str,
    activation_process_id: u32,
) -> NativeResult<DirectChildProcessSnapshot> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
        .map_err(|_| NativeAuthError::platform_failure())?;
    let result = (|| {
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        unsafe { Process32FirstW(snapshot, &mut entry) }
            .map_err(|_| NativeAuthError::platform_failure())?;
        let mut identities = Vec::new();
        let mut first_observation_error = None;
        loop {
            if entry.th32ParentProcessID == activation_process_id
                && process_entry_name(&entry).eq_ignore_ascii_case(expected_basename)
            {
                // A short-lived child may disappear between the ToolHelp
                // snapshot and handle observation. Defer that per-entry error
                // and continue so every other live causal child can still be
                // pinned and armed before the launch fails closed.
                retain_observed_process_identity(
                    observe_process_identity(entry.th32ProcessID),
                    &mut identities,
                    &mut first_observation_error,
                );
            }
            match unsafe { Process32NextW(snapshot, &mut entry) } {
                Ok(()) => {}
                Err(_)
                    if unsafe { windows::Win32::Foundation::GetLastError() }
                        == windows::Win32::Foundation::ERROR_NO_MORE_FILES =>
                {
                    break
                }
                Err(_) => return Err(NativeAuthError::platform_failure()),
            }
        }
        Ok(DirectChildProcessSnapshot {
            identities,
            first_observation_error,
        })
    })();
    unsafe {
        let _ = CloseHandle(snapshot);
    }
    result
}

fn snapshot_matching_process_identities(
    expected_basename: &str,
) -> NativeResult<BTreeSet<ProcessIdentity>> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
        .map_err(|_| NativeAuthError::platform_failure())?;
    let result = (|| {
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        unsafe { Process32FirstW(snapshot, &mut entry) }
            .map_err(|_| NativeAuthError::platform_failure())?;
        let mut identities = BTreeSet::new();
        loop {
            if process_entry_name(&entry).eq_ignore_ascii_case(expected_basename) {
                identities.insert(observe_process_identity(entry.th32ProcessID)?);
            }
            match unsafe { Process32NextW(snapshot, &mut entry) } {
                Ok(()) => {}
                Err(_)
                    if unsafe { windows::Win32::Foundation::GetLastError() }
                        == windows::Win32::Foundation::ERROR_NO_MORE_FILES =>
                {
                    break
                }
                Err(_) => return Err(NativeAuthError::platform_failure()),
            }
        }
        Ok(identities)
    })();
    unsafe {
        let _ = CloseHandle(snapshot);
    }
    result
}

fn validate_target_image_path(actual_path: &str, expected_basename: &str) -> NativeResult<()> {
    if !Path::new(actual_path).is_absolute()
        || !basename(actual_path).eq_ignore_ascii_case(expected_basename)
    {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The launch target executable did not match the exact allowlisted identity.",
        ));
    }
    Ok(())
}

const WINDOWS_NOTEPAD_AUMID: &str = "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App";
const WINDOWS_NOTEPAD_PACKAGE_FAMILY: &str = "Microsoft.WindowsNotepad_8wekyb3d8bbwe";

struct ComApartment;

impl ComApartment {
    fn initialize() -> NativeResult<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(|_| NativeAuthError::platform_failure())?;
        }
        Ok(Self)
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn activate_windows_notepad() -> NativeResult<u32> {
    let _apartment = ComApartment::initialize()?;
    let manager: IApplicationActivationManager = unsafe {
        CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)
            .map_err(|_| NativeAuthError::platform_failure())?
    };
    let app_id = WINDOWS_NOTEPAD_AUMID
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let empty = [0_u16];
    unsafe {
        manager
            .ActivateApplication(
                windows::core::PCWSTR(app_id.as_ptr()),
                windows::core::PCWSTR(empty.as_ptr()),
                AO_NOERRORUI,
            )
            .map_err(|_| NativeAuthError::platform_failure())
    }
}

fn validate_new_causal_process(
    process: &OwnedTargetProcess,
    preexisting: &BTreeSet<ProcessIdentity>,
    launch_boundary: u64,
    causally_activated_process_id: u32,
) -> NativeResult<()> {
    process.revalidate_identity()?;
    let identity = process.identity();
    if !is_new_causal_identity(
        identity,
        preexisting,
        launch_boundary,
        causally_activated_process_id,
    ) {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The broker launch target was not a new post-launch process.",
        ));
    }
    Ok(())
}

fn is_new_causal_identity(
    identity: ProcessIdentity,
    preexisting: &BTreeSet<ProcessIdentity>,
    launch_boundary: u64,
    causally_activated_process_id: u32,
) -> bool {
    identity.process_id() == causally_activated_process_id
        && preexisting
            .iter()
            .all(|existing| existing.process_id() != identity.process_id())
        && identity.creation_time() > launch_boundary
}

fn is_new_direct_child_identity(
    identity: ProcessIdentity,
    preexisting: &BTreeSet<ProcessIdentity>,
    launch_boundary: u64,
    activation_identity: ProcessIdentity,
    observed_parent_process_id: Option<u32>,
) -> bool {
    identity.process_id() != activation_identity.process_id()
        && observed_parent_process_id == Some(activation_identity.process_id())
        && preexisting
            .iter()
            .all(|existing| existing.process_id() != identity.process_id())
        && identity.creation_time() > launch_boundary
        && identity.creation_time() >= activation_identity.creation_time()
}

fn require_opened_process_identity(
    process: &OwnedTargetProcess,
    expected: ProcessIdentity,
) -> NativeResult<()> {
    process.revalidate_identity()?;
    if process.identity() == expected {
        Ok(())
    } else {
        Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The activation child process identity changed before it could be pinned.",
        ))
    }
}

fn activation_target_ready_for_transfer(
    activation_process_running: bool,
    target_process_running: bool,
) -> NativeResult<()> {
    if activation_process_running {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The activation broker remained live during target ownership transfer.",
        ));
    }
    if !target_process_running {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The exact activation target exited before ownership transfer.",
        ));
    }
    Ok(())
}

fn validate_windows_notepad_process(
    process: &OwnedTargetProcess,
    actual_path: &str,
    expected_basename: &str,
) -> NativeResult<()> {
    if process.package_family_name()? != WINDOWS_NOTEPAD_PACKAGE_FAMILY
        || process.application_user_model_id()? != WINDOWS_NOTEPAD_AUMID
        || !process.is_in_current_session()?
        || !process.is_owned_by_current_user()?
    {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The activated target package or desktop-session identity was not authorized.",
        ));
    }
    validate_target_image_path(actual_path, expected_basename)
}

fn pin_new_activation_children(
    expected_basename: &str,
    preexisting: &BTreeSet<ProcessIdentity>,
    launch_boundary: u64,
    activation_identity: ProcessIdentity,
    children: &mut Vec<OwnedTargetProcess>,
) -> NativeResult<()> {
    let snapshot = snapshot_direct_child_process_identities(
        expected_basename,
        activation_identity.process_id(),
    )?;
    let mut first_error = snapshot.first_observation_error;

    for identity in snapshot.identities {
        if children.iter().any(|child| child.identity() == identity) {
            continue;
        }
        let candidate = (|| {
            if !is_new_direct_child_identity(
                identity,
                preexisting,
                launch_boundary,
                activation_identity,
                Some(activation_identity.process_id()),
            ) {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The activation child did not satisfy exact causal ownership.",
                ));
            }
            let mut child = OwnedTargetProcess::open_unarmed(identity.process_id())?;
            require_opened_process_identity(&child, identity)?;
            if process_parent_id(child.process_id())? != Some(activation_identity.process_id())
                || !child.is_running()?
            {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The activation child parent or running identity changed before it was pinned.",
                ));
            }
            // Exact PID + creation time and a fresh PPID snapshot now establish
            // causal ownership. Arm before package/window validation so every
            // later error retains exact cleanup authority.
            child.arm_termination(None)?;
            let image_path = child.image_path()?;
            validate_windows_notepad_process(&child, &image_path, expected_basename)?;
            child.revalidate_identity()?;
            if process_parent_id(child.process_id())? != Some(activation_identity.process_id()) {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The activation child parent changed after its exact handle was pinned.",
                ));
            }
            Ok(child)
        })();
        match candidate {
            Ok(child) => children.push(child),
            Err(error) => {
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
        }
    }

    if let Some(error) = first_error {
        return Err(error);
    }
    if children.len() > 1 {
        return Err(NativeAuthError::new(
            NativeErrorCode::TargetAmbiguous,
            "More than one causally activated Notepad child was observed.",
        ));
    }
    Ok(())
}

fn exact_window_for_owned_process(
    criteria: &WindowMatch,
    preexisting_handles: &BTreeSet<usize>,
    process: &OwnedTargetProcess,
) -> NativeResult<Option<(HWND, native_auth::context::TargetWindowIdentity)>> {
    let mut causal = Vec::new();
    for window in newly_matching_windows(find_matching_windows(criteria)?, preexisting_handles) {
        let Some(target) = retry_vanished_window_candidate(target_window_identity(window))? else {
            continue;
        };
        if target.process_id() == process.process_id() {
            causal.push((window, target));
        }
    }
    let (window, target) = match causal.as_slice() {
        [] => return Ok(None),
        [candidate] => *candidate,
        _ => {
            return Err(NativeAuthError::new(
                NativeErrorCode::TargetAmbiguous,
                "More than one window belonged to the exact activation child.",
            ))
        }
    };
    process.revalidate_identity()?;
    let final_target = target_window_identity(window)?;
    if final_target != target || final_target.process_id() != process.process_id() {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The exact activation child window identity changed before binding.",
        ));
    }
    Ok(Some((window, target)))
}

fn cleanup_activation_handoff(
    parent: &mut Option<OwnedTargetProcess>,
    children: &mut Vec<OwnedTargetProcess>,
    expected_basename: &str,
    preexisting: &BTreeSet<ProcessIdentity>,
    launch_boundary: u64,
    activation_identity: ProcessIdentity,
) -> NativeResult<()> {
    let mut first_error = None;
    if let Some(parent) = parent.as_ref() {
        if let Err(error) = parent.terminate_and_reap() {
            first_error = Some(error);
        }
    }

    // Quiesce the exact activation parent first, then make one final causal
    // child scan. This catches a child created immediately before authority
    // loss or timeout, even if no window had appeared yet.
    if let Err(error) = pin_new_activation_children(
        expected_basename,
        preexisting,
        launch_boundary,
        activation_identity,
        children,
    ) {
        if first_error.is_none() {
            first_error = Some(error);
        }
    }
    for child in children.iter() {
        if let Err(error) = child.terminate_and_reap() {
            if first_error.is_none() {
                first_error = Some(error);
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

struct NotepadLaunchBaseline<'a> {
    window_handles: &'a BTreeSet<usize>,
    processes: &'a BTreeSet<ProcessIdentity>,
}

fn launch_windows_notepad_target(
    authorization: &NativeExecutionAuthorization,
    payload: &LaunchWindowTargetPayload,
    expected_process: &str,
    timeout: Duration,
    baseline: NotepadLaunchBaseline<'_>,
    window_label: &str,
    registry: &NativeSessionRegistry,
) -> NativeResult<LaunchWindowTargetResult> {
    require_no_preexisting_activation_target(baseline.processes)?;
    let launch_boundary = filetime_value(unsafe { GetSystemTimePreciseAsFileTime() });
    let activated_process_id = activate_windows_notepad()?;
    if activated_process_id == 0 {
        return Err(NativeAuthError::platform_failure());
    }

    let mut parent = OwnedTargetProcess::open_unarmed(activated_process_id)?;
    // AAM causally returned this exact PID after the no-preexisting-target
    // gate. Arm its retained kernel handle immediately so every later
    // identity, package, child-discovery, or window failure has cleanup
    // authority over only that process object.
    parent.arm_termination(None)?;
    validate_new_causal_process(
        &parent,
        baseline.processes,
        launch_boundary,
        activated_process_id,
    )?;
    let activation_identity = parent.identity();
    let mut parent = Some(parent);
    let mut children = Vec::new();
    let result = (|| -> NativeResult<LaunchWindowTargetResult> {
        let parent_process = parent
            .as_ref()
            .expect("the exact activation parent remains pinned until transfer");
        let parent_image = parent_process.image_path()?;
        validate_windows_notepad_process(parent_process, &parent_image, expected_process)?;
        let started = Instant::now();

        loop {
            registry.revalidate_current_authority(authorization, window_label)?;
            pin_new_activation_children(
                expected_process,
                baseline.processes,
                launch_boundary,
                activation_identity,
                &mut children,
            )?;

            let parent_process = parent
                .as_ref()
                .expect("the exact activation parent remains pinned until transfer");
            let parent_running = parent_process.is_running()?;
            if !parent_running {
                // The AAM-returned process is an activation parent only. After
                // it exits, one final process-first scan must identify exactly
                // one already pinned direct child; the parent is never a valid
                // input target.
                pin_new_activation_children(
                    expected_process,
                    baseline.processes,
                    launch_boundary,
                    activation_identity,
                    &mut children,
                )?;
                if children.len() == 1 {
                    let child = &mut children[0];
                    activation_target_ready_for_transfer(false, child.is_running()?)?;
                    if process_parent_id(child.process_id())?
                        != Some(activation_identity.process_id())
                    {
                        return Err(NativeAuthError::new(
                            NativeErrorCode::ContextMismatch,
                            "The exact activation child parent changed before transfer.",
                        ));
                    }
                    child.revalidate_identity()?;
                    let image_path = child.image_path()?;
                    validate_windows_notepad_process(child, &image_path, expected_process)?;

                    let Some((window, target)) = exact_window_for_owned_process(
                        &payload.match_window,
                        baseline.window_handles,
                        child,
                    )?
                    else {
                        if started.elapsed() < timeout {
                            thread::sleep(Duration::from_millis(25));
                            continue;
                        }
                        return Err(NativeAuthError::new(
                            NativeErrorCode::Timeout,
                            "The causally activated target window did not appear before the timeout.",
                        ));
                    };
                    child.set_owned_window(target)?;

                    let focused = unsafe {
                        let _ = ShowWindow(window, SW_SHOW);
                        SetForegroundWindow(window).as_bool()
                    };
                    if !focused {
                        return Err(NativeAuthError::new(
                            NativeErrorCode::ContextMismatch,
                            "The causally activated target could not be focused.",
                        ));
                    }

                    // Focus is itself an observable boundary. Revalidate the
                    // exact kernel process and full HWND/PID/TID tuple after it,
                    // then do so once more immediately before registry transfer.
                    child.revalidate_identity()?;
                    let post_focus_target = target_window_identity(window)?;
                    if post_focus_target != target
                        || post_focus_target.process_id() != child.process_id()
                        || foreground_window_for_target(Some(target)).is_err()
                    {
                        return Err(NativeAuthError::new(
                            NativeErrorCode::ContextMismatch,
                            "The causally activated target did not remain the exact foreground window.",
                        ));
                    }
                    child.revalidate_identity()?;
                    if target_window_identity(window)? != target
                        || process_parent_id(child.process_id())?
                            != Some(activation_identity.process_id())
                    {
                        return Err(NativeAuthError::new(
                            NativeErrorCode::ContextMismatch,
                            "The exact activation child identity changed before ownership transfer.",
                        ));
                    }

                    let process = children.pop().expect("one exact activation child");
                    registry.bind_target_with_owned_process(
                        authorization,
                        window_label,
                        target,
                        process,
                        payload.terminate_on_session_end.unwrap_or(false),
                    )?;
                    return Ok(LaunchWindowTargetResult {
                        process_id: target.process_id(),
                    });
                }
            }

            if started.elapsed() >= timeout {
                return Err(NativeAuthError::new(
                    NativeErrorCode::Timeout,
                    "The causally activated target did not become ready before the timeout.",
                ));
            }
            thread::sleep(Duration::from_millis(25));
        }
    })();

    if let Err(primary_error) = result {
        if cleanup_activation_handoff(
            &mut parent,
            &mut children,
            expected_process,
            baseline.processes,
            launch_boundary,
            activation_identity,
        )
        .is_err()
        {
            eprintln!(
                "native exact-process cleanup could not be confirmed after {:?}",
                primary_error.code
            );
        }
        return Err(primary_error);
    }
    result
}

fn uses_windows_notepad_activation(payload: &LaunchWindowTargetPayload) -> bool {
    payload.path.eq_ignore_ascii_case("notepad.exe")
        && payload.args.as_ref().is_none_or(Vec::is_empty)
        && payload
            .match_window
            .process_name
            .as_deref()
            .is_some_and(|value| value.eq_ignore_ascii_case("notepad.exe"))
        && payload.match_window.title_contains.is_none()
        && payload.match_window.class_name_contains.is_none()
}

fn require_no_preexisting_activation_target(
    preexisting: &BTreeSet<ProcessIdentity>,
) -> NativeResult<()> {
    if preexisting.is_empty() {
        Ok(())
    } else {
        Err(NativeAuthError::new(
            NativeErrorCode::TargetAmbiguous,
            "Notepad activation was refused because a matching process already existed.",
        ))
    }
}

fn require_window(criteria: Option<WindowMatch>) -> std::result::Result<HWND, PlatformError> {
    if let Some(c) = criteria {
        if let Some(hwnd) = find_window(&c) {
            return Ok(hwnd);
        }
        return Err(PlatformError::WindowNotFound);
    }
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            Err(PlatformError::WindowNotFound)
        } else {
            Ok(hwnd)
        }
    }
}

fn authorize_dangerous(
    command: &str,
    authorization: Option<&NativeExecutionAuthorization>,
    window: &tauri::Window,
    registry: &NativeSessionRegistry,
    extra: &[Capability],
) -> NativeResult<()> {
    authorize_dangerous_for_window_label(command, authorization, window.label(), registry, extra)
}

fn authorize_dangerous_for_window_label(
    command: &str,
    authorization: Option<&NativeExecutionAuthorization>,
    window_label: &str,
    registry: &NativeSessionRegistry,
    extra: &[Capability],
) -> NativeResult<()> {
    let capabilities = required_dangerous_capabilities(command, extra)?;
    let authorization = authorization.ok_or_else(NativeAuthError::authorization_required)?;
    registry.revalidate_current_authority(authorization, window_label)?;
    registry.authorize(authorization, window_label, &capabilities)
}

fn required_dangerous_capabilities(
    command: &str,
    extra: &[Capability],
) -> NativeResult<Vec<Capability>> {
    let mut capabilities = dangerous_command_capabilities(command)?;
    capabilities.extend_from_slice(extra);
    capabilities.sort_unstable();
    capabilities.dedup();
    Ok(capabilities)
}

fn authorize_foreground_dangerous(
    command: &str,
    authorization: Option<&NativeExecutionAuthorization>,
    window: &tauri::Window,
    registry: &NativeSessionRegistry,
    extra: &[Capability],
) -> NativeResult<HWND> {
    authorize_dangerous(command, authorization, window, registry, extra)?;
    let authorization = authorization.ok_or_else(NativeAuthError::authorization_required)?;
    registry.foreground_target(authorization, window.label())
}

fn authorize_bound_foreground_dangerous(
    command: &str,
    authorization: Option<&NativeExecutionAuthorization>,
    window: &tauri::Window,
    registry: &NativeSessionRegistry,
    extra: &[Capability],
) -> NativeResult<HWND> {
    let capabilities = required_dangerous_capabilities(command, extra)?;
    let authorization = authorization.ok_or_else(NativeAuthError::authorization_required)?;
    let target = registry.authorize_bound_target(authorization, window.label(), &capabilities)?;
    foreground_window_for_target(Some(target))
}

#[tauri::command]
fn nw_secrets_encrypt(
    authorization: Option<NativeExecutionAuthorization>,
    plaintext: String,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<String> {
    authorize_dangerous(
        "nw_secrets_encrypt",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    encrypt_to_base64(&plaintext).map_err(|_| NativeAuthError::platform_failure())
}

#[tauri::command]
fn nw_secrets_decrypt(
    authorization: Option<NativeExecutionAuthorization>,
    ciphertext_b64: String,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<String> {
    authorize_dangerous(
        "nw_secrets_decrypt",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    decrypt_from_base64(&ciphertext_b64).map_err(|_| NativeAuthError::platform_failure())
}

#[tauri::command]
fn send_keystrokes(
    authorization: Option<NativeExecutionAuthorization>,
    sequence: String,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    let _target = authorize_bound_foreground_dangerous(
        "send_keystrokes",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    let mut enigo = enigo();
    enigo.key_sequence(&sequence);
    Ok(())
}

#[tauri::command]
fn send_key_chord(
    authorization: Option<NativeExecutionAuthorization>,
    chord: String,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    let chord = normalize_hotkey_string(&chord);
    let extra = if chord == "CTRL+C" {
        &[Capability::ClipboardWrite][..]
    } else {
        &[]
    };
    let _target = authorize_bound_foreground_dangerous(
        "send_key_chord",
        authorization.as_ref(),
        &window,
        &registry,
        extra,
    )?;
    let key = match chord.as_str() {
        "CTRL+A" => 'a',
        "CTRL+C" => 'c',
        _ => return Err(NativeAuthError::invalid_input()),
    };
    let mut enigo = enigo();
    enigo.key_down(Key::Control);
    enigo.key_click(Key::Layout(key));
    enigo.key_up(Key::Control);
    Ok(())
}

#[tauri::command]
fn mouse_move(
    authorization: Option<NativeExecutionAuthorization>,
    payload: MouseMovePayload,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    let extra = if payload.relative.as_deref() == Some("window") {
        &[Capability::WindowInspect][..]
    } else {
        &[]
    };
    let target = authorize_bound_foreground_dangerous(
        "mouse_move",
        authorization.as_ref(),
        &window,
        &registry,
        extra,
    )?;
    let mut enigo = enigo();

    let mut x = payload.x;
    let mut y = payload.y;

    if payload.relative.as_deref() == Some("window") {
        unsafe {
            let mut rect = RECT::default();
            GetWindowRect(target, &mut rect).map_err(|_| NativeAuthError::platform_failure())?;
            x += rect.left;
            y += rect.top;
        }
    }

    enigo.mouse_move_to(x, y);
    Ok(())
}

#[tauri::command]
fn mouse_click(
    authorization: Option<NativeExecutionAuthorization>,
    payload: MouseClickPayload,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    let _target = authorize_bound_foreground_dangerous(
        "mouse_click",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    let mut enigo = enigo();
    let button = match payload.button.as_str() {
        "left" => MouseButton::Left,
        "right" => MouseButton::Right,
        "middle" => MouseButton::Middle,
        _ => return Err(NativeAuthError::invalid_input()),
    };
    if payload.double.unwrap_or(false) {
        enigo.mouse_click(button);
        enigo.mouse_click(button);
    } else {
        enigo.mouse_click(button);
    }

    Ok(())
}

#[tauri::command]
fn get_active_window_context(
    authorization: Option<NativeExecutionAuthorization>,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<WindowContext> {
    let target = authorize_foreground_dangerous(
        "get_active_window_context",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    hwnd_to_context(target).map_err(|_| NativeAuthError::platform_failure())
}

/// Checks that a foreground-dependent workflow still owns its exact bound
/// target before continuing. It intentionally returns no window, process, or
/// target metadata and performs no input or window action.
#[tauri::command]
fn assert_bound_target(
    authorization: Option<NativeExecutionAuthorization>,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    let _target = authorize_bound_foreground_dangerous(
        "assert_bound_target",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    Ok(())
}

#[tauri::command]
fn focus_window(
    authorization: Option<NativeExecutionAuthorization>,
    match_window: Option<WindowMatch>,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
    security: tauri::State<'_, Mutex<SecurityState>>,
) -> NativeResult<()> {
    authorize_dangerous(
        "focus_window",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    if !env_flag("WB_ALLOW_WINDOW_AUTOMATION") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Window automation is disabled.",
        ));
    }
    {
        let mut state = security
            .lock()
            .map_err(|_| NativeAuthError::platform_failure())?;
        rate_limit(&mut state.window_ops_calls, Duration::from_secs(60), 30).map_err(|_| {
            NativeAuthError::new(NativeErrorCode::RateLimited, "Native rate limit exceeded.")
        })?;
    }
    let hwnd = require_window(match_window).map_err(|_| {
        NativeAuthError::new(
            NativeErrorCode::TargetNotFound,
            "The target window was not found.",
        )
    })?;
    unsafe {
        if !SetForegroundWindow(hwnd).as_bool() {
            return Err(NativeAuthError::platform_failure());
        }
        let _ = ShowWindow(hwnd, SW_SHOW);
    }
    Ok(())
}

#[tauri::command]
fn resize_window(
    authorization: Option<NativeExecutionAuthorization>,
    payload: ResizePayload,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
    security: tauri::State<'_, Mutex<SecurityState>>,
) -> NativeResult<()> {
    authorize_dangerous(
        "resize_window",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    if !env_flag("WB_ALLOW_WINDOW_AUTOMATION") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Window automation is disabled.",
        ));
    }
    {
        let mut state = security
            .lock()
            .map_err(|_| NativeAuthError::platform_failure())?;
        rate_limit(&mut state.window_ops_calls, Duration::from_secs(60), 30).map_err(|_| {
            NativeAuthError::new(NativeErrorCode::RateLimited, "Native rate limit exceeded.")
        })?;
    }
    let hwnd = require_window(payload.match_window).map_err(|_| {
        NativeAuthError::new(
            NativeErrorCode::TargetNotFound,
            "The target window was not found.",
        )
    })?;
    unsafe {
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).map_err(|_| NativeAuthError::platform_failure())?;

        MoveWindow(
            hwnd,
            rect.left,
            rect.top,
            payload.width,
            payload.height,
            true,
        )
        .map_err(|_| NativeAuthError::platform_failure())?;
    }
    Ok(())
}

#[tauri::command]
fn snap_window(
    authorization: Option<NativeExecutionAuthorization>,
    payload: SnapPayload,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
    security: tauri::State<'_, Mutex<SecurityState>>,
) -> NativeResult<()> {
    authorize_dangerous(
        "snap_window",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    if !env_flag("WB_ALLOW_WINDOW_AUTOMATION") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Window automation is disabled.",
        ));
    }
    {
        let mut state = security
            .lock()
            .map_err(|_| NativeAuthError::platform_failure())?;
        rate_limit(&mut state.window_ops_calls, Duration::from_secs(60), 30).map_err(|_| {
            NativeAuthError::new(NativeErrorCode::RateLimited, "Native rate limit exceeded.")
        })?;
    }
    let hwnd = require_window(payload.match_window).map_err(|_| {
        NativeAuthError::new(
            NativeErrorCode::TargetNotFound,
            "The target window was not found.",
        )
    })?;
    unsafe {
        let screen_w = GetSystemMetrics(SM_CXSCREEN);
        let screen_h = GetSystemMetrics(SM_CYSCREEN);
        let (x, y, w, h) = match payload.position.as_str() {
            "left" => (0, 0, screen_w / 2, screen_h),
            "right" => (screen_w / 2, 0, screen_w / 2, screen_h),
            "top" => (0, 0, screen_w, screen_h / 2),
            "bottom" => (0, screen_h / 2, screen_w, screen_h / 2),
            "center" => (screen_w / 4, screen_h / 4, screen_w / 2, screen_h / 2),
            "maximize" => {
                let _ = ShowWindow(hwnd, SW_MAXIMIZE);
                return Ok(());
            }
            _ => return Err(NativeAuthError::invalid_input()),
        };
        MoveWindow(hwnd, x, y, w, h, true).map_err(|_| NativeAuthError::platform_failure())?;
    }
    Ok(())
}

#[tauri::command]
fn launch_app(
    authorization: Option<NativeExecutionAuthorization>,
    payload: LaunchPayload,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    authorize_dangerous(
        "launch_app",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    if !env_flag("WB_ALLOW_PROCESS_EXEC") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Process execution is disabled.",
        ));
    }
    let allowlist = parse_csv_env("WB_ALLOWED_LAUNCH_APPS");
    if allowlist.is_empty() {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The application is not allowlisted.",
        ));
    }
    let base = basename_lower(&payload.path);
    if !allowlist.iter().any(|a| base == a.to_ascii_lowercase()) {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The application is not allowlisted.",
        ));
    }

    let mut cmd = Command::new(&payload.path);
    if let Some(args) = payload.args {
        cmd.args(args);
    }
    if let Some(cwd) = payload.working_directory {
        cmd.current_dir(cwd);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|_| NativeAuthError::platform_failure())
}

#[tauri::command]
async fn launch_window_target(
    authorization: Option<NativeExecutionAuthorization>,
    payload: LaunchWindowTargetPayload,
    window: tauri::Window,
    app: tauri::AppHandle,
) -> NativeResult<LaunchWindowTargetResult> {
    let window_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<NativeSessionRegistry>();
        launch_window_target_blocking(authorization, payload, &window_label, &registry)
    })
    .await
    .map_err(|_| NativeAuthError::platform_failure())?
}

fn launch_window_target_blocking(
    authorization: Option<NativeExecutionAuthorization>,
    payload: LaunchWindowTargetPayload,
    window_label: &str,
    registry: &NativeSessionRegistry,
) -> NativeResult<LaunchWindowTargetResult> {
    authorize_dangerous_for_window_label(
        "launch_window_target",
        authorization.as_ref(),
        window_label,
        registry,
        &[],
    )?;
    let authorization = authorization.ok_or_else(NativeAuthError::authorization_required)?;
    if !env_flag("WB_ALLOW_PROCESS_EXEC") || !env_flag("WB_ALLOW_WINDOW_AUTOMATION") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Process and window automation must both be enabled.",
        ));
    }
    let allowlist = parse_csv_env("WB_ALLOWED_LAUNCH_APPS");
    let base = basename_lower(&payload.path);
    if allowlist.is_empty()
        || !allowlist
            .iter()
            .any(|allowed| base == allowed.to_ascii_lowercase())
    {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The application is not allowlisted.",
        ));
    }
    let expected_process = payload
        .match_window
        .process_name
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(NativeAuthError::invalid_input)?;
    if !expected_process.eq_ignore_ascii_case(&base) {
        return Err(NativeAuthError::invalid_input());
    }
    let timeout = Duration::from_millis(payload.timeout_ms.clamp(1, 30_000));
    let preexisting_handles = find_matching_windows(&payload.match_window)?
        .into_iter()
        .map(|window| window.0 as usize)
        .collect::<BTreeSet<_>>();
    let preexisting_processes = snapshot_matching_process_identities(expected_process)?;
    let use_notepad_activation = uses_windows_notepad_activation(&payload);
    if use_notepad_activation {
        return launch_windows_notepad_target(
            &authorization,
            &payload,
            expected_process,
            timeout,
            NotepadLaunchBaseline {
                window_handles: &preexisting_handles,
                processes: &preexisting_processes,
            },
            window_label,
            registry,
        );
    }

    let mut command = Command::new(&payload.path);
    if let Some(args) = payload.args.as_ref() {
        command.args(args);
    }
    let (child, job) = OwnedTargetJob::spawn_suspended(&mut command)?;
    let mut launched_child = Some((child, job));
    let started = Instant::now();

    let result = loop {
        if let Err(error) = registry.revalidate_current_authority(&authorization, window_label) {
            break Err(error);
        }
        if let Some((child, _)) = launched_child.as_mut() {
            match child.try_wait() {
                Ok(Some(_)) => {}
                Ok(None) => {}
                Err(_) => break Err(NativeAuthError::platform_failure()),
            }
        }
        let candidates = match find_matching_windows(&payload.match_window) {
            Ok(candidates) => newly_matching_windows(candidates, &preexisting_handles),
            Err(error) => break Err(error),
        };
        let exact_window = match select_exact_window(&candidates) {
            Ok(value) => value,
            Err(error) => break Err(error),
        };
        if let Some(hwnd) = exact_window {
            let target = match retry_vanished_window_candidate(target_window_identity(hwnd)) {
                Ok(Some(target)) => target,
                Ok(None) => {
                    if started.elapsed() >= timeout {
                        break Err(NativeAuthError::new(
                            NativeErrorCode::Timeout,
                            "The launched target window did not appear before the timeout.",
                        ));
                    }
                    thread::sleep(Duration::from_millis(25));
                    continue;
                }
                Err(error) => break Err(error),
            };
            let revalidated_target =
                match retry_vanished_window_candidate(target_window_identity(hwnd)) {
                    Ok(Some(value)) => value,
                    Ok(None) => {
                        if started.elapsed() >= timeout {
                            break Err(NativeAuthError::new(
                                NativeErrorCode::Timeout,
                                "The launched target window did not appear before the timeout.",
                            ));
                        }
                        thread::sleep(Duration::from_millis(25));
                        continue;
                    }
                    Err(error) => break Err(error),
                };
            if revalidated_target != target {
                break Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The exact launch target identity changed before binding.",
                ));
            }
            // A newly observed HWND alone is not ownership proof. Generic
            // launches accept only an exact process inside their private job.
            let process = match OwnedTargetProcess::open_unarmed(target.process_id()) {
                Ok(process) => process,
                Err(error) => break Err(error),
            };
            if process.process_id() != target.process_id() {
                break Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The exact target window did not belong to the causally launched process.",
                ));
            }
            let target_is_launcher_job_member = if let Some((_, job)) = launched_child.as_ref() {
                match job.contains_process(&process) {
                    Ok(value) => value,
                    Err(error) => break Err(error),
                }
            } else {
                false
            };
            if !target_is_launcher_job_member {
                break Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The generic launch target was not owned by its private launcher job.",
                ));
            }
            if let Err(error) = process.revalidate_identity() {
                break Err(error);
            }
            let final_target = match target_window_identity(hwnd) {
                Ok(value) => value,
                Err(error) => break Err(error),
            };
            if final_target != target || final_target.process_id() != process.process_id() {
                break Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The exact launch target identity changed before ownership was armed.",
                ));
            }
            let focused = unsafe {
                let _ = ShowWindow(hwnd, SW_SHOW);
                SetForegroundWindow(hwnd).as_bool()
            };
            if !focused {
                break Err(NativeAuthError::platform_failure());
            }
            if foreground_window_for_target(Some(target)).is_err() {
                break Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The launched target did not remain foreground.",
                ));
            }
            let (_, job) = launched_child
                .take()
                .expect("the exact launcher child and job remain owned until transfer");
            if let Err(error) = registry.bind_target_with_owned_job(
                &authorization,
                window_label,
                target,
                process,
                job,
                payload.terminate_on_session_end.unwrap_or(false),
            ) {
                break Err(error);
            }
            break Ok(LaunchWindowTargetResult {
                process_id: target.process_id(),
            });
        }
        if started.elapsed() >= timeout {
            break Err(NativeAuthError::new(
                NativeErrorCode::Timeout,
                "The launched target window did not appear before the timeout.",
            ));
        }
        thread::sleep(Duration::from_millis(25));
    };

    if result.is_err() {
        if let Some((mut child, job)) = launched_child {
            if child.try_wait().ok().flatten().is_none() {
                let _ = terminate_and_reap(&mut child, Some(&job));
            }
        }
    }
    result
}

#[tauri::command]
fn run_command(
    authorization: Option<NativeExecutionAuthorization>,
    payload: RunCommandPayload,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    let extra = if payload.shell.unwrap_or(false) {
        &[Capability::ShellExecute][..]
    } else {
        &[]
    };
    authorize_dangerous(
        "run_command",
        authorization.as_ref(),
        &window,
        &registry,
        extra,
    )?;
    if !env_flag("WB_ALLOW_PROCESS_EXEC") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Process execution is disabled.",
        ));
    }

    let allowlist = parse_csv_env("WB_ALLOWED_COMMANDS");
    if allowlist.is_empty() {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The command is not allowlisted.",
        ));
    }

    if payload.shell.unwrap_or(false) {
        if !env_flag("WB_ALLOW_SHELL_EXEC") {
            return Err(NativeAuthError::new(
                NativeErrorCode::CapabilityDenied,
                "Shell execution is disabled.",
            ));
        }
        // In shell mode, require exact allowlist match of the full command string.
        if !is_allowed_case_insensitive(payload.command.trim(), &allowlist) {
            return Err(NativeAuthError::new(
                NativeErrorCode::CapabilityDenied,
                "The shell command is not allowlisted.",
            ));
        }
        Command::new("cmd")
            .args(["/C", &payload.command])
            .args(payload.args.unwrap_or_default())
            .spawn()
            .map(|_| ())
            .map_err(|_| NativeAuthError::platform_failure())
    } else {
        let base = basename_lower(&payload.command);
        if !allowlist.iter().any(|a| base == a.to_ascii_lowercase()) {
            return Err(NativeAuthError::new(
                NativeErrorCode::CapabilityDenied,
                "The command is not allowlisted.",
            ));
        }

        let mut cmd = Command::new(&payload.command);
        if let Some(args) = payload.args {
            cmd.args(args);
        }
        cmd.spawn()
            .map(|_| ())
            .map_err(|_| NativeAuthError::platform_failure())
    }
}

#[tauri::command]
async fn run_command_capture(
    authorization: Option<NativeExecutionAuthorization>,
    payload: RunCommandCapturePayload,
    window: tauri::Window,
    app: tauri::AppHandle,
) -> NativeResult<CommandCaptureResult> {
    let window_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<NativeSessionRegistry>();
        run_command_capture_blocking(authorization, payload, &window_label, &registry)
    })
    .await
    .map_err(|_| NativeAuthError::platform_failure())?
}

fn run_command_capture_blocking(
    authorization: Option<NativeExecutionAuthorization>,
    payload: RunCommandCapturePayload,
    window_label: &str,
    registry: &NativeSessionRegistry,
) -> NativeResult<CommandCaptureResult> {
    let extra = if payload.shell.unwrap_or(false) {
        &[Capability::ShellExecute][..]
    } else {
        &[]
    };
    authorize_dangerous_for_window_label(
        "run_command_capture",
        authorization.as_ref(),
        window_label,
        registry,
        extra,
    )?;
    let authorization = authorization.ok_or_else(NativeAuthError::authorization_required)?;
    if !env_flag("WB_ALLOW_PROCESS_EXEC") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Process execution is disabled.",
        ));
    }

    let allowlist = parse_csv_env("WB_ALLOWED_COMMANDS");
    if allowlist.is_empty() {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The command is not allowlisted.",
        ));
    }

    let timeout_ms = payload.timeout_ms.unwrap_or(30_000).clamp(1, 600_000);

    if payload.shell.unwrap_or(false) {
        if !env_flag("WB_ALLOW_SHELL_EXEC") {
            return Err(NativeAuthError::new(
                NativeErrorCode::CapabilityDenied,
                "Shell execution is disabled.",
            ));
        }
        if !is_allowed_case_insensitive(payload.command.trim(), &allowlist) {
            return Err(NativeAuthError::new(
                NativeErrorCode::CapabilityDenied,
                "The shell command is not allowlisted.",
            ));
        }
        return Err(NativeAuthError::new(
            NativeErrorCode::InvalidInput,
            "Captured shell execution is unavailable because process-tree termination cannot be guaranteed.",
        ));
    }
    let base = basename_lower(&payload.command);
    if !allowlist.iter().any(|a| base == a.to_ascii_lowercase()) {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The command is not allowlisted.",
        ));
    }
    let mut cmd = Command::new(&payload.command);
    if let Some(args) = payload.args {
        cmd.args(args);
    }

    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|_| NativeAuthError::platform_failure())?;
    let job = match OwnedTargetJob::attach(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = terminate_and_reap(&mut child, None);
            return Err(error);
        }
    };
    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            let _ = terminate_and_reap(&mut child, Some(&job));
            return Err(NativeAuthError::platform_failure());
        }
    };
    let stderr = match child.stderr.take() {
        Some(stderr) => stderr,
        None => {
            let _ = terminate_and_reap(&mut child, Some(&job));
            return Err(NativeAuthError::platform_failure());
        }
    };
    let stdout_reader = match thread::Builder::new()
        .name("wb-command-stdout".to_string())
        .spawn(move || read_captured_stream(stdout))
    {
        Ok(reader) => reader,
        Err(_) => {
            let _ = terminate_and_reap(&mut child, Some(&job));
            return Err(NativeAuthError::platform_failure());
        }
    };
    let stderr_reader = match thread::Builder::new()
        .name("wb-command-stderr".to_string())
        .spawn(move || read_captured_stream(stderr))
    {
        Ok(reader) => reader,
        Err(_) => {
            let _ = terminate_and_reap(&mut child, Some(&job));
            let _ = stdout_reader.join();
            return Err(NativeAuthError::platform_failure());
        }
    };
    let status_result = wait_for_child_with_authority(
        &mut child,
        &job,
        Duration::from_millis(timeout_ms.max(1)),
        Duration::from_millis(250),
        |check_persisted_authority| {
            registry.status(&authorization, window_label)?;
            if check_persisted_authority {
                registry.revalidate_current_authority(&authorization, window_label)?;
            }
            Ok(())
        },
    );
    // Closing a JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE handle is the last-resort
    // termination path if both TerminateJobObject and Child::kill failed.
    // Drop it before joining pipe readers so a surviving child cannot keep the
    // pipes open and hang this command indefinitely.
    drop(job);
    let status = match status_result {
        Ok(status) => status,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_reader.join();
            let _ = stderr_reader.join();
            return Err(error);
        }
    };
    registry.revalidate_current_authority(&authorization, window_label)?;
    let stdout = stdout_reader
        .join()
        .map_err(|_| NativeAuthError::platform_failure())?;
    let stderr = stderr_reader
        .join()
        .map_err(|_| NativeAuthError::platform_failure())?;
    if stdout.overflowed || stderr.overflowed {
        return Err(NativeAuthError::new(
            NativeErrorCode::PlatformFailure,
            "The native command output exceeded the bounded capture limit.",
        ));
    }
    Ok(CommandCaptureResult {
        stdout: String::from_utf8_lossy(&stdout.bytes).to_string(),
        stderr: String::from_utf8_lossy(&stderr.bytes).to_string(),
        exit_code: status.code().unwrap_or(-1),
    })
}

#[tauri::command]
fn clipboard_set_text(
    authorization: Option<NativeExecutionAuthorization>,
    text: String,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    authorize_dangerous(
        "clipboard_set_text",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    let mut clipboard = Clipboard::new().map_err(|_| NativeAuthError::platform_failure())?;
    clipboard
        .set_text(text)
        .map_err(|_| NativeAuthError::platform_failure())
}

#[tauri::command]
fn clipboard_get_text(
    authorization: Option<NativeExecutionAuthorization>,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<String> {
    authorize_dangerous(
        "clipboard_get_text",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    let mut clipboard = Clipboard::new().map_err(|_| NativeAuthError::platform_failure())?;
    clipboard
        .get_text()
        .map_err(|_| NativeAuthError::platform_failure())
}

#[tauri::command]
fn capture_screen(
    authorization: Option<NativeExecutionAuthorization>,
    payload: Option<CapturePayload>,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
    security: tauri::State<'_, Mutex<SecurityState>>,
) -> NativeResult<String> {
    authorize_dangerous(
        "capture_screen",
        authorization.as_ref(),
        &window,
        &registry,
        &[],
    )?;
    if !env_flag("WB_ALLOW_SCREEN_CAPTURE") {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Screen capture is disabled.",
        ));
    }
    {
        let mut state = security
            .lock()
            .map_err(|_| NativeAuthError::platform_failure())?;
        rate_limit(&mut state.capture_screen_calls, Duration::from_secs(60), 10).map_err(|_| {
            NativeAuthError::new(NativeErrorCode::RateLimited, "Native rate limit exceeded.")
        })?;
    }

    let screens = Screen::all().map_err(|_| NativeAuthError::platform_failure())?;
    let screen = screens.first().ok_or_else(|| {
        NativeAuthError::new(
            NativeErrorCode::TargetNotFound,
            "No capture target was found.",
        )
    })?;
    let img = if let Some(region) = payload.and_then(|p| p.region) {
        screen
            .capture_area(
                region.x,
                region.y,
                region.width as u32,
                region.height as u32,
            )
            .map_err(|_| NativeAuthError::platform_failure())?
    } else {
        screen
            .capture()
            .map_err(|_| NativeAuthError::platform_failure())?
    };

    let (width, height) = img.dimensions();
    let buffer = img.into_raw();
    let mut png_data: Vec<u8> = Vec::new();

    {
        let encoder = image::codecs::png::PngEncoder::new(&mut png_data);
        encoder
            .write_image(&buffer, width, height, image::ColorType::Rgba8.into())
            .map_err(|_| NativeAuthError::platform_failure())?;
    }

    Ok(general_purpose::STANDARD.encode(png_data))
}

#[tauri::command]
async fn sync_authorized_global_hotkeys(app: tauri::AppHandle) -> NativeResult<Vec<String>> {
    let worker_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let service = worker_app.state::<HotkeyService>();
        let security = worker_app.state::<Mutex<SecurityState>>();
        sync_authorized_global_hotkeys_blocking(&worker_app, &service, &security)
    })
    .await
    .map_err(|_| NativeAuthError::platform_failure())?
}

fn sync_authorized_global_hotkeys_blocking(
    app: &tauri::AppHandle,
    service: &HotkeyService,
    security: &Mutex<SecurityState>,
) -> NativeResult<Vec<String>> {
    let _sync = service
        .sync_lock
        .lock()
        .map_err(|_| NativeAuthError::platform_failure())?;
    let plan = load_authorized_hotkey_plan_or_clear(service, &mut || {
        native_auth::db::authorized_global_hotkey_plan(app)
    })?;
    if !env_flag("WB_ALLOW_GLOBAL_HOTKEYS") {
        service.apply_exact(Vec::new())?;
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "Global hotkeys are disabled.",
        ));
    }
    reconcile_hotkey_registration(
        service,
        plan,
        || native_auth::db::authorized_global_hotkey_plan(app),
        |prompt| {
            {
                let mut state = security
                    .lock()
                    .map_err(|_| NativeAuthError::platform_failure())?;
                rate_limit(&mut state.set_hotkeys_calls, Duration::from_secs(60), 5).map_err(
                    |_| {
                        NativeAuthError::new(
                            NativeErrorCode::RateLimited,
                            "Native rate limit exceeded.",
                        )
                    },
                )?;
            }
            native_auth::consent::request_hotkey_registration_consent(&prompt)
        },
    )
}

fn main() {
    let isolated_root = std::env::var_os("WORKFLOW_BUTTONS_DATA_DIR").map(std::path::PathBuf::from);
    let mut context = tauri::generate_context!();
    let isolated_windows = isolated_root.as_ref().map(|_| {
        let windows = context.config().app.windows.clone();
        // Construct isolated WebViews only after the database owner is held.
        // Their localStorage/cache must not read the default user's profile.
        for window in &mut context.config_mut().app.windows {
            window.create = false;
        }
        windows
    });
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .setup(move |app| {
            let database_parent = match isolated_root.as_ref() {
                Some(path) => path.clone(),
                None => app.path().app_data_dir()?.join("nobodyworld"),
            };
            app.manage(
                storage_runtime::StorageRuntime::acquire(&database_parent).map_err(|_| {
                    std::io::Error::other("Exclusive application storage is unavailable.")
                })?,
            );
            app.manage(Mutex::new(SecurityState::default()));
            app.manage(NativeSessionRegistry::new(app.handle().clone()));
            let service = spawn_hotkey_thread(app.handle().clone());
            app.manage(service);
            if let Some(windows) = &isolated_windows {
                for window in windows {
                    tauri::WebviewWindowBuilder::from_config(app, window)?
                        .data_directory(database_parent.join("webview").join(&window.label))
                        .build()?;
                }
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                let app = webview.app_handle();
                if let Some(runtime) = app.try_state::<storage_runtime::StorageRuntime>() {
                    let _ = runtime.replace_document(|| {
                        let registry =
                            app.try_state::<NativeSessionRegistry>().ok_or_else(|| {
                                std::io::Error::other("Native session invalidation is unavailable.")
                            })?;
                        registry.invalidate_window(webview.label()).map_err(|_| {
                            std::io::Error::other("Native session invalidation failed.")
                        })
                    });
                }
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                native_auth::clear_window_sessions(window.app_handle(), window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            storage_runtime::get_workflow_storage_context,
            native_auth::begin_authorized_execution_session,
            native_auth::close_authorized_execution_session,
            native_auth::cancel_authorized_execution_session,
            native_auth::get_authorized_execution_session_status,
            native_auth::revalidate_authorized_execution_session,
            native_auth::resolve_authorized_hotkey_trigger,
            nw_secrets_encrypt,
            nw_secrets_decrypt,
            send_keystrokes,
            send_key_chord,
            mouse_move,
            mouse_click,
            get_active_window_context,
            assert_bound_target,
            focus_window,
            snap_window,
            resize_window,
            launch_app,
            launch_window_target,
            run_command,
            run_command_capture,
            clipboard_set_text,
            clipboard_get_text,
            capture_screen,
            sync_authorized_global_hotkeys,
            windows_smoke_reset::reset_windows_smoke_fixtures
        ])
        .run(context)
        .expect("error while running Workflow Buttons application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limited_information_process_image_query_returns_an_absolute_path() {
        let path = process_image_path(std::process::id()).expect("current process image path");
        assert!(Path::new(&path).is_absolute());
        assert!(!basename(&path).is_empty());
    }

    #[derive(Default)]
    struct FakeHotkeyBackend {
        current: Mutex<Vec<String>>,
        applied: Mutex<Vec<Vec<String>>>,
        fail_apply: Mutex<bool>,
    }

    impl FakeHotkeyBackend {
        fn with_current(values: &[&str]) -> Self {
            Self {
                current: Mutex::new(values.iter().map(|value| (*value).to_string()).collect()),
                ..Self::default()
            }
        }

        fn applied(&self) -> Vec<Vec<String>> {
            self.applied.lock().expect("applied calls").clone()
        }
    }

    impl HotkeyRegistrationBackend for FakeHotkeyBackend {
        fn current_hotkeys(&self) -> NativeResult<Vec<String>> {
            Ok(self.current.lock().expect("current hotkeys").clone())
        }

        fn apply_exact_hotkeys(&self, hotkeys: Vec<String>) -> NativeResult<Vec<String>> {
            self.applied
                .lock()
                .expect("applied calls")
                .push(hotkeys.clone());
            if *self.fail_apply.lock().expect("fail apply") {
                return Err(NativeAuthError::new(
                    NativeErrorCode::HotkeyRegistrationFailed,
                    "simulated registration failure",
                ));
            }
            *self.current.lock().expect("current hotkeys") = hotkeys.clone();
            Ok(hotkeys)
        }
    }

    fn hotkey_plan(values: &[&str]) -> native_auth::db::AuthorizedGlobalHotkeyPlan {
        native_auth::db::AuthorizedGlobalHotkeyPlan {
            hotkeys: values.iter().map(|value| (*value).to_string()).collect(),
            approval_metadata_by_hotkey: values
                .iter()
                .map(|value| {
                    (
                        (*value).to_string(),
                        vec![format!("Button {value} (wb1:aaaa…)")],
                    )
                })
                .collect(),
            authority_fingerprint: values
                .iter()
                .map(|value| format!("{value}|grant"))
                .collect(),
        }
    }

    #[test]
    fn parses_environment_flags_strictly() {
        for value in [Some("1"), Some("true"), Some("TRUE"), Some("TrUe")] {
            assert!(parse_env_flag(value));
        }
        for value in [None, Some(""), Some("0"), Some("yes"), Some(" true ")] {
            assert!(!parse_env_flag(value));
        }
    }

    #[test]
    fn registration_reductions_are_prompt_free_and_additions_are_exact() {
        let current = ["CTRL+ALT+A", "CTRL+ALT+B"]
            .into_iter()
            .map(str::to_string)
            .collect::<BTreeSet<_>>();
        let desired = ["CTRL+ALT+B", "CTRL+ALT+C"]
            .into_iter()
            .map(str::to_string)
            .collect::<BTreeSet<_>>();
        let (reduced, additions) = registration_transition(&current, &desired);
        assert_eq!(reduced, vec!["CTRL+ALT+B"]);
        assert_eq!(additions, vec!["CTRL+ALT+C"]);

        let empty = BTreeSet::new();
        let (reduced, additions) = registration_transition(&current, &empty);
        assert!(reduced.is_empty());
        assert!(additions.is_empty());

        let (reduced, additions) = registration_transition(&desired, &desired);
        assert_eq!(reduced, desired.into_iter().collect::<Vec<_>>());
        assert!(additions.is_empty());
    }

    #[test]
    fn registration_prompt_metadata_is_limited_to_exact_additions() {
        let plan = native_auth::db::AuthorizedGlobalHotkeyPlan {
            hotkeys: vec!["CTRL+ALT+A".into(), "CTRL+ALT+B".into()],
            approval_metadata_by_hotkey: std::collections::BTreeMap::from([
                ("CTRL+ALT+A".into(), vec!["Button A (wb1:aaaa…)".into()]),
                ("CTRL+ALT+B".into(), vec!["Button B (wb1:bbbb…)".into()]),
            ]),
            authority_fingerprint: vec![],
        };
        assert_eq!(
            registration_prompt_metadata(&plan, &["CTRL+ALT+B".into()]),
            vec!["Button B (wb1:bbbb…)"]
        );
    }

    #[test]
    fn registration_additions_require_exact_consent() {
        let backend = FakeHotkeyBackend::with_current(&["CTRL+ALT+A"]);
        let plan = hotkey_plan(&["CTRL+ALT+A", "CTRL+ALT+B"]);
        let mut prompts = Vec::new();
        let applied = reconcile_hotkey_registration(
            &backend,
            plan.clone(),
            || Ok(plan.clone()),
            |prompt| {
                prompts.push(prompt);
                Ok(())
            },
        )
        .expect("approved additions");

        assert_eq!(applied, vec!["CTRL+ALT+A", "CTRL+ALT+B"]);
        assert_eq!(backend.applied(), vec![applied.clone()]);
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0].additions, vec!["CTRL+ALT+B"]);
        assert!(prompts[0]
            .approved_subjects
            .iter()
            .all(|subject| subject.contains("CTRL+ALT+B")));
    }

    #[test]
    fn registration_denial_keeps_only_safe_reductions() {
        let backend = FakeHotkeyBackend::with_current(&["CTRL+ALT+A", "CTRL+ALT+B"]);
        let plan = hotkey_plan(&["CTRL+ALT+B", "CTRL+ALT+C"]);
        let error = reconcile_hotkey_registration(
            &backend,
            plan.clone(),
            || Ok(plan.clone()),
            |_| {
                Err(NativeAuthError::new(
                    NativeErrorCode::HotkeyRegistrationDenied,
                    "denied",
                ))
            },
        )
        .expect_err("registration denial");

        assert_eq!(error.code, NativeErrorCode::HotkeyRegistrationDenied);
        assert_eq!(
            backend.current_hotkeys().unwrap(),
            vec!["CTRL+ALT+B".to_string()]
        );
        assert_eq!(
            backend.applied(),
            vec![
                vec!["CTRL+ALT+B".to_string()],
                vec!["CTRL+ALT+B".to_string()]
            ]
        );
    }

    #[test]
    fn registration_unchanged_and_empty_sets_are_prompt_free() {
        let unchanged_backend = FakeHotkeyBackend::with_current(&["CTRL+ALT+A"]);
        let unchanged = hotkey_plan(&["CTRL+ALT+A"]);
        let mut unchanged_prompted = false;
        assert_eq!(
            reconcile_hotkey_registration(
                &unchanged_backend,
                unchanged.clone(),
                || Ok(unchanged.clone()),
                |_| {
                    unchanged_prompted = true;
                    Ok(())
                },
            )
            .unwrap(),
            vec!["CTRL+ALT+A"]
        );
        assert!(!unchanged_prompted);
        assert!(unchanged_backend.applied().is_empty());

        let empty_backend = FakeHotkeyBackend::with_current(&["CTRL+ALT+A"]);
        let empty = hotkey_plan(&[]);
        let mut empty_prompted = false;
        assert!(reconcile_hotkey_registration(
            &empty_backend,
            empty.clone(),
            || Ok(empty.clone()),
            |_| {
                empty_prompted = true;
                Ok(())
            },
        )
        .unwrap()
        .is_empty());
        assert!(!empty_prompted);
        assert_eq!(empty_backend.applied(), vec![Vec::<String>::new()]);
    }

    #[test]
    fn registration_plan_change_after_consent_cannot_expand_authority() {
        let backend = FakeHotkeyBackend::with_current(&["CTRL+ALT+A"]);
        let approved = hotkey_plan(&["CTRL+ALT+A", "CTRL+ALT+B"]);
        let changed = hotkey_plan(&["CTRL+ALT+A", "CTRL+ALT+C"]);
        let mut reads = 0;
        let error = reconcile_hotkey_registration(
            &backend,
            approved,
            || {
                reads += 1;
                Ok(changed.clone())
            },
            |_| Ok(()),
        )
        .expect_err("changed plan");

        assert_eq!(error.code, NativeErrorCode::HotkeyRegistrationFailed);
        assert_eq!(
            backend.current_hotkeys().unwrap(),
            vec!["CTRL+ALT+A".to_string()]
        );
        assert!(reads >= 2);
        assert!(!backend
            .applied()
            .iter()
            .flatten()
            .any(|hotkey| hotkey == "CTRL+ALT+B" || hotkey == "CTRL+ALT+C"));
    }

    #[test]
    fn invalid_authority_clears_registrations_and_reports_cleanup_failure() {
        let backend = FakeHotkeyBackend::with_current(&["CTRL+ALT+A"]);
        let malformed = NativeAuthError::new(NativeErrorCode::GrantMalformed, "malformed");
        let error = load_authorized_hotkey_plan_or_clear(&backend, &mut || Err(malformed.clone()))
            .expect_err("malformed authority");
        assert_eq!(error.code, NativeErrorCode::GrantMalformed);
        assert_eq!(backend.applied(), vec![Vec::<String>::new()]);

        let failing_backend = FakeHotkeyBackend::with_current(&["CTRL+ALT+A"]);
        *failing_backend.fail_apply.lock().expect("fail apply") = true;
        let error =
            load_authorized_hotkey_plan_or_clear(&failing_backend, &mut || Err(malformed.clone()))
                .expect_err("failed cleanup");
        assert_eq!(error.code, NativeErrorCode::HotkeyRegistrationFailed);
    }

    #[test]
    fn captured_streams_are_bounded() {
        let exact = read_captured_stream(std::io::Cursor::new(vec![
            b'a';
            MAX_CAPTURE_STREAM_BYTES
                as usize
        ]));
        assert!(!exact.overflowed);
        assert_eq!(exact.bytes.len(), MAX_CAPTURE_STREAM_BYTES as usize);

        let oversized = read_captured_stream(std::io::Cursor::new(vec![
            b'b';
            MAX_CAPTURE_STREAM_BYTES
                as usize
                + 1
        ]));
        assert!(oversized.overflowed);
        assert_eq!(oversized.bytes.len(), MAX_CAPTURE_STREAM_BYTES as usize);
    }

    #[test]
    fn bounded_inert_child_is_killed_and_reaped() {
        let mut child = Command::new("ping")
            .args(["127.0.0.1", "-n", "20"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start inert child");
        let job = OwnedTargetJob::attach(&child).expect("attach kill-on-close job");
        terminate_and_reap(&mut child, Some(&job)).expect("terminate inert child");
        assert!(child.try_wait().expect("query reaped child").is_some());
    }

    #[test]
    fn exact_process_handle_pins_and_observes_private_job_member_exit() {
        let mut child = Command::new("ping")
            .args(["127.0.0.1", "-n", "20"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start inert child");
        let mut unrelated = Command::new("ping")
            .args(["127.0.0.1", "-n", "20"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start unrelated inert child");
        let existing_job = OwnedTargetJob::attach(&child).expect("place exact child in a job");
        let target =
            OwnedTargetProcess::open_unarmed(child.id()).expect("open exact process object");
        assert!(existing_job
            .contains_process(&target)
            .expect("query exact job membership"));
        assert!(target.is_running().expect("query exact process state"));
        existing_job.terminate().expect("terminate private job");
        target
            .wait_for_exit(Duration::from_secs(5))
            .expect("observe exact process exit");
        child.wait().expect("reap exact process");
        assert!(child.try_wait().expect("query reaped process").is_some());
        assert!(!target.is_running().expect("query exited process state"));
        assert!(unrelated
            .try_wait()
            .expect("query unrelated process")
            .is_none());
        terminate_and_reap(&mut unrelated, None).expect("clean unrelated inert child");
    }

    #[test]
    fn private_job_membership_rejects_an_external_process() {
        let mut member = Command::new("ping")
            .args(["127.0.0.1", "-n", "20"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start inert child");
        let mut external = Command::new("ping")
            .args(["127.0.0.1", "-n", "20"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start external inert child");
        let job = OwnedTargetJob::attach(&member).expect("attach exact member");
        let member_handle =
            OwnedTargetProcess::open_unarmed(member.id()).expect("open exact member");
        let external_handle =
            OwnedTargetProcess::open_unarmed(external.id()).expect("open external process");
        assert!(job
            .contains_process(&member_handle)
            .expect("query exact membership"));
        assert!(!job
            .contains_process(&external_handle)
            .expect("query external membership"));
        terminate_and_reap(&mut member, Some(&job)).expect("clean exact member");
        assert!(external
            .try_wait()
            .expect("query external process")
            .is_none());
        terminate_and_reap(&mut external, None).expect("clean external process");
    }

    #[test]
    fn bounded_child_is_killed_on_persisted_authority_loss() {
        for expected_code in [
            NativeErrorCode::GrantRevoked,
            NativeErrorCode::RevisionMismatch,
            NativeErrorCode::ContextMismatch,
        ] {
            let mut child = Command::new("ping")
                .args(["127.0.0.1", "-n", "20"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("start inert child");
            let job = OwnedTargetJob::attach(&child).expect("attach kill-on-close job");
            let mut in_memory_checks = 0_u32;
            let mut persisted_checks = 0_u32;
            let error = wait_for_child_with_authority(
                &mut child,
                &job,
                Duration::from_secs(2),
                Duration::from_millis(30),
                |check_persisted_authority| {
                    in_memory_checks += 1;
                    if check_persisted_authority {
                        persisted_checks += 1;
                        return Err(NativeAuthError::new(expected_code, "authority changed"));
                    }
                    Ok(())
                },
            )
            .expect_err("persisted authority loss");

            assert_eq!(error.code, expected_code);
            assert!(in_memory_checks >= 2);
            assert_eq!(persisted_checks, 1);
            assert!(child.try_wait().expect("query reaped child").is_some());
        }
    }

    #[test]
    fn bounded_child_is_killed_on_in_memory_cancellation_and_timeout() {
        let mut cancelled_child = Command::new("ping")
            .args(["127.0.0.1", "-n", "20"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start inert child");
        let cancelled_job =
            OwnedTargetJob::attach(&cancelled_child).expect("attach kill-on-close job");
        let mut checks = 0_u32;
        let cancelled = wait_for_child_with_authority(
            &mut cancelled_child,
            &cancelled_job,
            Duration::from_secs(2),
            Duration::from_secs(1),
            |_| {
                checks += 1;
                if checks >= 2 {
                    Err(NativeAuthError::new(
                        NativeErrorCode::SessionCancelled,
                        "cancelled",
                    ))
                } else {
                    Ok(())
                }
            },
        )
        .expect_err("in-memory cancellation");
        assert_eq!(cancelled.code, NativeErrorCode::SessionCancelled);
        assert!(cancelled_child
            .try_wait()
            .expect("query reaped child")
            .is_some());

        let mut timed_out_child = Command::new("ping")
            .args(["127.0.0.1", "-n", "20"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start inert child");
        let timed_out_job =
            OwnedTargetJob::attach(&timed_out_child).expect("attach kill-on-close job");
        let timed_out = wait_for_child_with_authority(
            &mut timed_out_child,
            &timed_out_job,
            Duration::from_millis(30),
            Duration::from_secs(1),
            |_| Ok(()),
        )
        .expect_err("bounded timeout");
        assert_eq!(timed_out.code, NativeErrorCode::Timeout);
        assert!(timed_out_child
            .try_wait()
            .expect("query reaped child")
            .is_some());
    }

    #[test]
    fn parses_csv_allowlists_and_discards_empty_entries() {
        assert_eq!(
            parse_csv(" notepad.exe, , CMD.EXE ,tool.exe,"),
            vec!["notepad.exe", "CMD.EXE", "tool.exe"]
        );
        assert!(parse_csv(" , ").is_empty());
    }

    #[test]
    fn normalizes_windows_and_forward_slash_basenames() {
        assert_eq!(basename(r"C:\\Windows\\NOTEPAD.EXE"), "NOTEPAD.EXE");
        assert_eq!(basename_lower(r"C:\\Windows\\NOTEPAD.EXE"), "notepad.exe");
        assert_eq!(basename_lower("C:/Tools/Runner.EXE"), "runner.exe");
        assert_eq!(basename_lower("COMMAND.EXE"), "command.exe");
    }

    #[test]
    fn matches_allowlists_case_insensitively() {
        let allowlist = vec!["Notepad.EXE".to_string(), "tool.exe".to_string()];
        assert!(is_allowed_case_insensitive("NOTEPAD.exe", &allowlist));
        assert!(!is_allowed_case_insensitive("cmd.exe", &allowlist));
    }

    #[test]
    fn rate_limit_rejects_at_capacity_and_expires_old_calls() {
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut queue = VecDeque::new();

        assert!(rate_limit_at(&mut queue, now, window, 2).is_ok());
        assert!(rate_limit_at(&mut queue, now, window, 2).is_ok());
        assert_eq!(
            rate_limit_at(&mut queue, now, window, 2).unwrap_err(),
            "rate limit exceeded"
        );

        let later = now + window + Duration::from_millis(1);
        assert!(rate_limit_at(&mut queue, later, window, 2).is_ok());
        assert_eq!(queue.len(), 1);
    }

    #[test]
    fn normalizes_hotkey_aliases_and_spacing() {
        assert_eq!(
            normalize_hotkey_string(" control + win + shift + p "),
            "CTRL+META+SHIFT+P"
        );
        assert_eq!(normalize_hotkey_string("Alt++F12"), "ALT+F12");
    }

    #[test]
    fn parses_supported_hotkeys() {
        let (mods, key) = parse_hotkey("CTRL+ALT+P").expect("valid hotkey");
        assert_eq!(mods, MOD_NOREPEAT.0 | MOD_CONTROL.0 | MOD_ALT.0);
        assert_eq!(key, u32::from(b'P'));

        assert_eq!(parse_hotkey("F24").expect("valid F24").1, 0x87);
        assert_eq!(parse_hotkey("META+SPACE").expect("valid space").1, 0x20);
    }

    #[test]
    fn rejects_invalid_hotkeys() {
        assert_eq!(parse_hotkey("").unwrap_err(), "Empty hotkey");
        assert_eq!(parse_hotkey("CTRL+ALT").unwrap_err(), "Hotkey missing key");
        assert_eq!(
            parse_hotkey("CTRL+F25").unwrap_err(),
            "Unsupported function key: F25"
        );
        assert_eq!(parse_hotkey("CTRL+?").unwrap_err(), "Unsupported key: ?");
    }

    #[test]
    fn launched_target_selection_denies_ambiguity_without_fallback() {
        assert_eq!(select_exact_window(&[]).expect("no target yet"), None);
        let only = HWND(std::ptr::dangling_mut::<core::ffi::c_void>());
        assert_eq!(
            select_exact_window(&[only]).expect("one exact target"),
            Some(only)
        );
        let another = HWND(std::ptr::without_provenance_mut::<core::ffi::c_void>(2));
        assert_eq!(
            select_exact_window(&[only, another])
                .expect_err("ambiguous target")
                .code,
            NativeErrorCode::TargetAmbiguous
        );
    }

    #[test]
    fn launched_target_selection_excludes_every_preexisting_window() {
        let existing = HWND(std::ptr::dangling_mut::<core::ffi::c_void>());
        let launched = HWND(std::ptr::without_provenance_mut::<core::ffi::c_void>(2));
        let preexisting = BTreeSet::from([existing.0 as usize]);

        assert_eq!(
            newly_matching_windows(vec![existing, launched], &preexisting),
            vec![launched]
        );
        assert!(newly_matching_windows(vec![existing], &preexisting).is_empty());
    }

    #[test]
    fn window_enumeration_failure_never_becomes_an_empty_candidate_set() {
        assert!(require_complete_window_enumeration(true).is_ok());
        assert_eq!(
            require_complete_window_enumeration(false)
                .expect_err("a partial baseline or polling enumeration must fail closed")
                .code,
            NativeErrorCode::PlatformFailure
        );
    }

    #[test]
    fn notepad_aumid_route_is_exact_and_does_not_capture_generic_launches() {
        let exact = LaunchWindowTargetPayload {
            path: "notepad.exe".into(),
            args: None,
            match_window: WindowMatch {
                process_name: Some("notepad.exe".into()),
                title_contains: None,
                class_name_contains: None,
            },
            timeout_ms: 5_000,
            terminate_on_session_end: Some(true),
        };
        assert!(uses_windows_notepad_activation(&exact));

        let mut arbitrary_path = exact;
        arbitrary_path.path = r"C:\untrusted\notepad.exe".into();
        assert!(!uses_windows_notepad_activation(&arbitrary_path));
    }

    #[test]
    fn notepad_activation_rejects_preexisting_identity_and_creation_mismatch() {
        use crate::native_auth::sessions::process_identity_for_test;

        let preexisting = process_identity_for_test(40, 100);
        assert_eq!(
            require_no_preexisting_activation_target(&BTreeSet::from([preexisting]))
                .expect_err("preexisting matching process must prevent activation")
                .code,
            NativeErrorCode::TargetAmbiguous
        );

        let candidate = process_identity_for_test(41, 200);
        assert!(is_new_causal_identity(candidate, &BTreeSet::new(), 199, 41));
        assert!(!is_new_causal_identity(
            candidate,
            &BTreeSet::new(),
            200,
            41
        ));
        assert!(!is_new_causal_identity(
            candidate,
            &BTreeSet::new(),
            199,
            42
        ));
        assert!(!is_new_causal_identity(
            candidate,
            &BTreeSet::from([candidate]),
            199,
            41
        ));

        let parent = process_identity_for_test(41, 200);
        let child = process_identity_for_test(42, 201);
        assert!(is_new_direct_child_identity(
            child,
            &BTreeSet::new(),
            199,
            parent,
            Some(41)
        ));
        assert!(!is_new_direct_child_identity(
            child,
            &BTreeSet::new(),
            201,
            parent,
            Some(41)
        ));
        assert!(!is_new_direct_child_identity(
            child,
            &BTreeSet::new(),
            199,
            parent,
            Some(99)
        ));
        assert!(!is_new_direct_child_identity(
            parent,
            &BTreeSet::new(),
            199,
            parent,
            Some(41)
        ));
        assert!(!is_new_direct_child_identity(
            child,
            &BTreeSet::from([child]),
            199,
            parent,
            Some(41)
        ));
    }

    #[test]
    fn notepad_transfer_requires_exited_parent_and_running_child() {
        assert!(activation_target_ready_for_transfer(false, true).is_ok());
        assert_eq!(
            activation_target_ready_for_transfer(true, true)
                .expect_err("the transient AAM parent must never be bound")
                .code,
            NativeErrorCode::ContextMismatch
        );
        assert_eq!(
            activation_target_ready_for_transfer(false, false)
                .expect_err("an exited child cannot transfer")
                .code,
            NativeErrorCode::ContextMismatch
        );
    }

    #[test]
    fn vanished_activation_child_does_not_hide_a_later_live_child() {
        use crate::native_auth::sessions::process_identity_for_test;

        let live = process_identity_for_test(42, 201);
        let mut identities = Vec::new();
        let mut first_error = None;
        retain_observed_process_identity(
            Err(NativeAuthError::new(
                NativeErrorCode::TargetNotFound,
                "The transient activation child exited before observation.",
            )),
            &mut identities,
            &mut first_error,
        );
        retain_observed_process_identity(Ok(live), &mut identities, &mut first_error);

        assert_eq!(identities, vec![live]);
        assert_eq!(
            first_error
                .expect("the deferred observation failure remains fail-closed")
                .code,
            NativeErrorCode::TargetNotFound
        );
    }

    #[test]
    fn launched_target_polling_retries_a_vanished_candidate_then_accepts_a_stable_one() {
        let observations = [
            Err(NativeAuthError::new(
                NativeErrorCode::TargetNotFound,
                "The transient candidate vanished.",
            )),
            Ok(41_u32),
        ];

        let stable = observations.into_iter().find_map(|observation| {
            retry_vanished_window_candidate(observation)
                .expect("only TARGET_NOT_FOUND is retryable")
        });

        assert_eq!(stable, Some(41));
        assert_eq!(
            retry_vanished_window_candidate::<u32>(Err(NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The candidate identity changed.",
            )))
            .expect_err("non-transient failures remain fail-closed")
            .code,
            NativeErrorCode::ContextMismatch
        );
    }
}
