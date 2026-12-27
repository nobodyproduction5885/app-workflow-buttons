use crate::native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use crate::native_auth::revision::ButtonModel;
use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::{CloseHandle, HMODULE, HWND};
use windows::Win32::System::ProcessStatus::K32GetModuleFileNameExW;
use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsWindow,
};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppMatch {
    #[serde(default)]
    process_name: Option<String>,
    #[serde(default)]
    process_path_contains: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WindowMatch {
    #[serde(default)]
    process_name: Option<String>,
    #[serde(default)]
    title_contains: Option<String>,
    #[serde(default)]
    class_name_contains: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum ButtonContext {
    Global,
    App { r#match: AppMatch },
    Window { r#match: WindowMatch },
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct RuntimeWindowContext {
    process_name: String,
    process_path: Option<String>,
    window_title: Option<String>,
    window_class_name: Option<String>,
}

/// An opaque identity for the foreground target captured before native consent.
///
/// The HWND is never exposed to the WebView. The process id prevents reuse of a
/// recycled HWND while a consent prompt is open or a session is active.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TargetWindowIdentity {
    hwnd: isize,
    process_id: u32,
    thread_id: u32,
}

impl TargetWindowIdentity {
    pub(crate) fn process_id(self) -> u32 {
        self.process_id
    }
}

#[cfg(test)]
pub(crate) fn target_window_identity_for_test(
    hwnd: isize,
    process_id: u32,
    thread_id: u32,
) -> TargetWindowIdentity {
    TargetWindowIdentity {
        hwnd,
        process_id,
        thread_id,
    }
}

/// One immutable observation of the active target used to resolve every
/// candidate for a single hotkey event.
///
/// Capturing once prevents a foreground-window change during iteration from
/// making different candidates observe different authority inputs.
#[derive(Clone, Debug)]
pub struct ActiveWindowSnapshot {
    target: Option<TargetWindowIdentity>,
    runtime: Option<RuntimeWindowContext>,
}

#[cfg(test)]
pub(crate) fn active_context_snapshot_for_test(
    process_name: &str,
    process_path: Option<&str>,
    window_title: Option<&str>,
    window_class_name: Option<&str>,
) -> ActiveWindowSnapshot {
    ActiveWindowSnapshot {
        target: None,
        runtime: Some(RuntimeWindowContext {
            process_name: process_name.to_string(),
            process_path: process_path.map(str::to_string),
            window_title: window_title.map(str::to_string),
            window_class_name: window_class_name.map(str::to_string),
        }),
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedHotkeyTrigger {
    pub button_id: String,
    pub subject_type: crate::native_auth::revision::SubjectType,
    pub subject_id: String,
    pub revision_hash: String,
    pub grant_id: String,
    pub capabilities: Vec<crate::native_auth::capabilities::Capability>,
}

fn context_for(button: &ButtonModel) -> NativeResult<ButtonContext> {
    match button.context.as_ref() {
        Some(value) => {
            serde_json::from_value(value.clone()).map_err(|_| NativeAuthError::invalid_input())
        }
        None => Ok(ButtonContext::Global),
    }
}

fn equals_case_insensitive(expected: &str, actual: &str) -> bool {
    expected.to_lowercase() == actual.to_lowercase()
}

fn contains_case_insensitive(actual: Option<&str>, expected: &str) -> bool {
    actual.is_some_and(|value| value.to_lowercase().contains(&expected.to_lowercase()))
}

fn optional_equals_case_insensitive(expected: Option<&str>, actual: &str) -> bool {
    expected
        .filter(|value| !value.is_empty())
        .is_none_or(|value| equals_case_insensitive(value, actual))
}

fn optional_contains_case_insensitive(expected: Option<&str>, actual: Option<&str>) -> bool {
    expected
        .filter(|value| !value.is_empty())
        .is_none_or(|value| contains_case_insensitive(actual, value))
}

fn matches_context(context: &ButtonContext, runtime: &RuntimeWindowContext) -> bool {
    match context {
        ButtonContext::Global => true,
        ButtonContext::App { r#match } => {
            optional_equals_case_insensitive(r#match.process_name.as_deref(), &runtime.process_name)
                && optional_contains_case_insensitive(
                    r#match.process_path_contains.as_deref(),
                    runtime.process_path.as_deref(),
                )
        }
        ButtonContext::Window { r#match } => {
            optional_equals_case_insensitive(r#match.process_name.as_deref(), &runtime.process_name)
                && optional_contains_case_insensitive(
                    r#match.title_contains.as_deref(),
                    runtime.window_title.as_deref(),
                )
                && optional_contains_case_insensitive(
                    r#match.class_name_contains.as_deref(),
                    runtime.window_class_name.as_deref(),
                )
        }
    }
}

fn window_text(hwnd: HWND) -> Option<String> {
    unsafe {
        let length = GetWindowTextLengthW(hwnd);
        if length == 0 {
            return None;
        }
        let mut buffer = vec![0_u16; (length + 1) as usize];
        let written = GetWindowTextW(hwnd, &mut buffer);
        (written > 0).then(|| String::from_utf16_lossy(&buffer[..written as usize]))
    }
}

fn window_class(hwnd: HWND) -> Option<String> {
    unsafe {
        let mut buffer = [0_u16; 256];
        let written = GetClassNameW(hwnd, &mut buffer);
        (written > 0).then(|| String::from_utf16_lossy(&buffer[..written as usize]))
    }
}

fn process_info(hwnd: HWND) -> NativeResult<(u32, u32, String, Option<String>)> {
    unsafe {
        let mut process_id = 0_u32;
        let thread_id = GetWindowThreadProcessId(hwnd, Some(&mut process_id));
        if process_id == 0 || thread_id == 0 {
            return Err(NativeAuthError::new(
                NativeErrorCode::TargetNotFound,
                "The active target window is unavailable.",
            ));
        }
        let handle =
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id).map_err(|_| {
                NativeAuthError::new(
                    NativeErrorCode::TargetNotFound,
                    "The active target window is unavailable.",
                )
            })?;
        let mut buffer = vec![0_u16; 32_768];
        let length = K32GetModuleFileNameExW(handle, HMODULE::default(), &mut buffer);
        let _ = CloseHandle(handle);
        let process_path =
            (length > 0).then(|| String::from_utf16_lossy(&buffer[..length as usize]));
        let process_name = process_path
            .as_deref()
            .and_then(|path| path.rsplit(['\\', '/']).next())
            .unwrap_or("unknown")
            .to_string();
        Ok((process_id, thread_id, process_name, process_path))
    }
}

fn runtime_context(hwnd: HWND) -> NativeResult<(u32, u32, RuntimeWindowContext)> {
    let (process_id, thread_id, process_name, process_path) = process_info(hwnd)?;
    Ok((
        process_id,
        thread_id,
        RuntimeWindowContext {
            process_name,
            process_path,
            window_title: window_text(hwnd),
            window_class_name: window_class(hwnd),
        },
    ))
}

fn identity_hwnd(identity: TargetWindowIdentity) -> HWND {
    HWND(identity.hwnd as *mut core::ffi::c_void)
}

pub fn target_window_identity(hwnd: HWND) -> NativeResult<TargetWindowIdentity> {
    let (process_id, thread_id, _) = runtime_context(hwnd)?;
    Ok(TargetWindowIdentity {
        hwnd: hwnd.0 as isize,
        process_id,
        thread_id,
    })
}

pub fn is_contextual(button: &ButtonModel) -> NativeResult<bool> {
    Ok(!matches!(context_for(button)?, ButtonContext::Global))
}

pub fn capture_active_context_snapshot() -> ActiveWindowSnapshot {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return ActiveWindowSnapshot {
            target: None,
            runtime: None,
        };
    }
    match runtime_context(hwnd) {
        Ok((process_id, thread_id, runtime)) => ActiveWindowSnapshot {
            target: Some(TargetWindowIdentity {
                hwnd: hwnd.0 as isize,
                process_id,
                thread_id,
            }),
            runtime: Some(runtime),
        },
        Err(_) => ActiveWindowSnapshot {
            target: None,
            runtime: None,
        },
    }
}

pub fn button_matches_context_snapshot(
    button: &ButtonModel,
    snapshot: &ActiveWindowSnapshot,
) -> NativeResult<bool> {
    let context = context_for(button)?;
    if matches!(context, ButtonContext::Global) {
        return Ok(true);
    }
    Ok(snapshot
        .runtime
        .as_ref()
        .is_some_and(|runtime| matches_context(&context, runtime)))
}

pub fn matching_target_from_snapshot(
    button: &ButtonModel,
    snapshot: &ActiveWindowSnapshot,
) -> NativeResult<Option<TargetWindowIdentity>> {
    if !button_matches_context_snapshot(button, snapshot)? {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The current window does not match this button.",
        ));
    }
    if is_contextual(button)? {
        snapshot
            .target
            .ok_or_else(|| {
                NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The current window does not match this button.",
                )
            })
            .map(Some)
    } else {
        Ok(None)
    }
}

pub fn capture_matching_target(button: &ButtonModel) -> NativeResult<Option<TargetWindowIdentity>> {
    if !is_contextual(button)? {
        return Ok(None);
    }
    matching_target_from_snapshot(button, &capture_active_context_snapshot())
}

pub fn revalidate_target(
    button: &ButtonModel,
    target: Option<TargetWindowIdentity>,
) -> NativeResult<()> {
    let context = context_for(button)?;
    match (context, target) {
        (ButtonContext::Global, None) => Ok(()),
        (ButtonContext::Global, Some(target)) => {
            let hwnd = identity_hwnd(target);
            if !unsafe { IsWindow(hwnd) }.as_bool() {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The authorized target window is no longer available.",
                ));
            }
            let (process_id, thread_id, _) = runtime_context(hwnd).map_err(|_| {
                NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The authorized target window is no longer available.",
                )
            })?;
            if process_id != target.process_id || thread_id != target.thread_id {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The authorized target window identity changed.",
                ));
            }
            Ok(())
        }
        (_, None) => Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The current window does not match this button.",
        )),
        (context, Some(target)) => {
            let hwnd = identity_hwnd(target);
            if !unsafe { IsWindow(hwnd) }.as_bool() {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The authorized target window is no longer available.",
                ));
            }
            let (process_id, thread_id, runtime) = runtime_context(hwnd).map_err(|_| {
                NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The authorized target window is no longer available.",
                )
            })?;
            if process_id != target.process_id
                || thread_id != target.thread_id
                || !matches_context(&context, &runtime)
            {
                return Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "The authorized target window no longer matches this button.",
                ));
            }
            Ok(())
        }
    }
}

/// Returns the current foreground window only when it is the exact contextual
/// target captured before native consent. Global subjects intentionally bind no
/// target and may use whichever foreground window is current.
///
/// Foreground-dependent commands call this immediately before their platform
/// operation so a contextual session cannot redirect keyboard, mouse, or
/// active-window inspection to a different window while leaving the originally
/// authorized target open in the background.
pub fn foreground_window_for_target(target: Option<TargetWindowIdentity>) -> NativeResult<HWND> {
    let foreground = unsafe { GetForegroundWindow() };
    if foreground.0.is_null() {
        return Err(NativeAuthError::new(
            NativeErrorCode::TargetNotFound,
            "The active target window is unavailable.",
        ));
    }
    if let Some(target) = target {
        let (process_id, thread_id, _) = runtime_context(foreground).map_err(|_| {
            NativeAuthError::new(
                NativeErrorCode::ContextMismatch,
                "The authorized target window is no longer available.",
            )
        })?;
        require_foreground_target(
            TargetWindowIdentity {
                hwnd: foreground.0 as isize,
                process_id,
                thread_id,
            },
            Some(target),
        )?;
    }
    Ok(foreground)
}

fn require_foreground_target(
    foreground: TargetWindowIdentity,
    target: Option<TargetWindowIdentity>,
) -> NativeResult<()> {
    if target.is_some_and(|target| target != foreground) {
        return Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "The active window is not the authorized contextual target.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use serde_json::json;

    fn runtime() -> RuntimeWindowContext {
        RuntimeWindowContext {
            process_name: "Code.exe".into(),
            process_path: Some(r"C:\Program Files\Microsoft VS Code\Code.exe".into()),
            window_title: Some("the project — Visual Studio Code".into()),
            window_class_name: Some("Chrome_WidgetWin_1".into()),
        }
    }

    #[test]
    fn matches_global_app_and_window_contexts_case_insensitively() {
        assert!(matches_context(&ButtonContext::Global, &runtime()));
        assert!(matches_context(
            &ButtonContext::App {
                r#match: AppMatch {
                    process_name: Some("code.EXE".into()),
                    process_path_contains: Some("MICROSOFT VS CODE".into()),
                },
            },
            &runtime(),
        ));
        assert!(matches_context(
            &ButtonContext::Window {
                r#match: WindowMatch {
                    process_name: Some("CODE.exe".into()),
                    title_contains: Some("the project".into()),
                    class_name_contains: Some("widgetwin".into()),
                },
            },
            &runtime(),
        ));
    }

    #[test]
    fn rejects_context_mismatches_and_missing_optional_runtime_values() {
        let mut missing = runtime();
        missing.process_path = None;
        assert!(!matches_context(
            &ButtonContext::App {
                r#match: AppMatch {
                    process_name: None,
                    process_path_contains: Some("Microsoft".into()),
                },
            },
            &missing,
        ));
        assert!(!matches_context(
            &ButtonContext::Window {
                r#match: WindowMatch {
                    process_name: Some("notepad.exe".into()),
                    title_contains: None,
                    class_name_contains: None,
                },
            },
            &runtime(),
        ));
        assert!(matches_context(
            &ButtonContext::App {
                r#match: AppMatch {
                    process_name: Some(String::new()),
                    process_path_contains: Some(String::new()),
                },
            },
            &runtime(),
        ));
    }

    #[test]
    fn parses_the_typescript_context_shape() {
        let button = ButtonModel {
            id: "button".into(),
            title: "Button".into(),
            triggers: vec![],
            context: Some(json!({
                "type": "window",
                "match": {
                    "processName": "Code.exe",
                    "titleContains": "the project",
                    "classNameContains": "Widget"
                }
            })),
            workflow: None,
            actions: None,
            is_enabled: Some(true),
        };
        assert!(is_contextual(&button).unwrap());
    }

    #[test]
    fn one_snapshot_is_reused_for_all_candidate_matches() {
        let target = TargetWindowIdentity {
            hwnd: 42,
            process_id: 7,
            thread_id: 8,
        };
        let snapshot = ActiveWindowSnapshot {
            target: Some(target),
            runtime: Some(runtime()),
        };
        let contextual = ButtonModel {
            id: "contextual".into(),
            title: "Contextual".into(),
            triggers: vec![],
            context: Some(json!({
                "type": "app",
                "match": {"processName": "CODE.EXE"}
            })),
            workflow: None,
            actions: None,
            is_enabled: Some(true),
        };
        let global = ButtonModel {
            id: "global".into(),
            title: "Global".into(),
            triggers: vec![],
            context: Some(json!({"type": "global"})),
            workflow: None,
            actions: None,
            is_enabled: Some(true),
        };

        assert!(button_matches_context_snapshot(&contextual, &snapshot).unwrap());
        assert_eq!(
            matching_target_from_snapshot(&contextual, &snapshot).unwrap(),
            Some(target)
        );
        assert!(button_matches_context_snapshot(&global, &snapshot).unwrap());
        assert_eq!(
            matching_target_from_snapshot(&global, &snapshot).unwrap(),
            None
        );

        let unavailable = ActiveWindowSnapshot {
            target: None,
            runtime: None,
        };
        assert!(!button_matches_context_snapshot(&contextual, &unavailable).unwrap());
        assert!(button_matches_context_snapshot(&global, &unavailable).unwrap());
    }

    #[test]
    fn foreground_side_effects_require_the_exact_bound_target_identity() {
        let bound = TargetWindowIdentity {
            hwnd: 42,
            process_id: 7,
            thread_id: 8,
        };
        assert!(require_foreground_target(bound, Some(bound)).is_ok());
        assert!(require_foreground_target(bound, None).is_ok());

        for changed in [
            TargetWindowIdentity { hwnd: 43, ..bound },
            TargetWindowIdentity {
                process_id: 9,
                ..bound
            },
            TargetWindowIdentity {
                thread_id: 10,
                ..bound
            },
        ] {
            assert_eq!(
                require_foreground_target(changed, Some(bound))
                    .expect_err("changed foreground identity")
                    .code,
                NativeErrorCode::ContextMismatch
            );
        }
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ContextParityFixtures {
        schema_version: u8,
        runtime: ContextParityRuntime,
        cases: Vec<ContextParityCase>,
    }

    #[derive(Clone, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ContextParityRuntime {
        process_name: String,
        #[serde(default)]
        process_path: Option<String>,
        #[serde(default)]
        window_title: Option<String>,
        #[serde(default)]
        window_class_name: Option<String>,
    }

    impl From<ContextParityRuntime> for RuntimeWindowContext {
        fn from(runtime: ContextParityRuntime) -> Self {
            Self {
                process_name: runtime.process_name,
                process_path: runtime.process_path,
                window_title: runtime.window_title,
                window_class_name: runtime.window_class_name,
            }
        }
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ContextParityCase {
        name: String,
        context: serde_json::Value,
        runtime: Option<ContextParityRuntime>,
        expected: bool,
    }

    #[test]
    fn matches_shared_typescript_context_parity_fixtures() {
        let fixtures: ContextParityFixtures = serde_json::from_str(include_str!(
            "../../../tests/fixtures/native-authorization-v1/context-parity.json"
        ))
        .expect("shared context parity fixtures");
        assert_eq!(fixtures.schema_version, 1);
        for fixture in fixtures.cases {
            let context: ButtonContext =
                serde_json::from_value(fixture.context).expect("fixture context");
            let runtime = RuntimeWindowContext::from(
                fixture.runtime.unwrap_or_else(|| fixtures.runtime.clone()),
            );
            assert_eq!(
                matches_context(&context, &runtime),
                fixture.expected,
                "{}",
                fixture.name
            );
        }
    }
}
