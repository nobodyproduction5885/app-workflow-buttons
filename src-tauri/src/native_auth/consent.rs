use crate::native_auth::capabilities::Capability;
use crate::native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use crate::native_auth::revision::SubjectType;
use std::cell::RefCell;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetWindowThreadProcessId, MessageBoxW, PostMessageW, SetWindowsHookExW,
    UnhookWindowsHookEx, HCBT_ACTIVATE, HHOOK, IDYES, MB_DEFBUTTON2, MB_ICONWARNING,
    MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO, WH_CBT, WM_CLOSE,
};

const PROMPT_TIMEOUT: Duration = Duration::from_secs(60);
const PROMPT_CLOSE_HANDLE_WAIT: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug)]
struct PromptWindow {
    hwnd: isize,
    thread_id: u32,
}

thread_local! {
    static PROMPT_WINDOW_SENDER: RefCell<Option<mpsc::Sender<PromptWindow>>> =
        const { RefCell::new(None) };
}

#[derive(Clone, Debug)]
pub struct ConsentPrompt {
    pub display_name: String,
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub revision_hash: String,
    pub capabilities: Vec<Capability>,
    pub trigger_source: String,
    pub execution_id: String,
    pub expires_in: Duration,
}

#[derive(Clone, Debug)]
pub struct HotkeyRegistrationConsentPrompt {
    pub additions: Vec<String>,
    pub approved_subjects: Vec<String>,
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn is_unsafe_prompt_character(character: char) -> bool {
    character.is_control()
        || matches!(
            character,
            // Zero-width and directionality controls can visually reorder or
            // concatenate otherwise trusted prompt labels.
            '\u{00AD}'
                | '\u{034F}'
                | '\u{061C}'
                | '\u{115F}'..='\u{1160}'
                | '\u{17B4}'..='\u{17B5}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{2028}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{3164}'
                | '\u{FEFF}'
                | '\u{FFA0}'
                | '\u{FFF9}'..='\u{FFFB}'
                | '\u{1D173}'..='\u{1D17A}'
                | '\u{E0001}'
                | '\u{E0020}'..='\u{E007F}'
        )
}

fn prompt_metadata(value: &str, max_chars: usize) -> String {
    value
        .chars()
        .map(|character| {
            if is_unsafe_prompt_character(character) {
                ' '
            } else {
                character
            }
        })
        .take(max_chars)
        .collect()
}

fn prompt_body(prompt: &ConsentPrompt) -> String {
    let subject_type = prompt.subject_type.as_str();
    let capabilities = prompt
        .capabilities
        .iter()
        .map(|capability| format!("• {}", capability.as_str()))
        .collect::<Vec<_>>()
        .join("\r\n");
    let warning = if prompt.capabilities.iter().any(|value| value.is_high_risk()) {
        "\r\n\r\nWarning: this run requests higher-risk native capabilities."
    } else {
        ""
    };
    format!(
        "Allow this Workflow Buttons run?\r\n\r\nName: {}\r\nSubject: {} ({})\r\nRevision: {}…\r\n\r\nRequired capabilities:\r\n{}{}\r\n\r\nTrigger: {}\r\nExecution ID: {}\r\nSession expires in: {} seconds\r\n\r\nThis approval applies only to this run.",
        prompt_metadata(&prompt.display_name, 160),
        subject_type,
        prompt_metadata(&prompt.subject_id, 160),
        &prompt.revision_hash[..16.min(prompt.revision_hash.len())],
        capabilities,
        warning,
        prompt_metadata(&prompt.trigger_source, 40),
        prompt_metadata(&prompt.execution_id, 128),
        prompt.expires_in.as_secs(),
    )
}

unsafe extern "system" fn prompt_window_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HCBT_ACTIVATE as i32 {
        PROMPT_WINDOW_SENDER.with(|sender| {
            if let Some(sender) = sender.borrow_mut().take() {
                let _ = sender.send(PromptWindow {
                    hwnd: wparam.0 as isize,
                    thread_id: GetCurrentThreadId(),
                });
            }
        });
    }
    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

fn close_owned_prompt_window(prompt_window: PromptWindow) {
    let hwnd = HWND(prompt_window.hwnd as *mut _);
    let actual_thread_id = unsafe { GetWindowThreadProcessId(hwnd, None) };
    if actual_thread_id == prompt_window.thread_id {
        unsafe {
            let _ = PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}

fn request_message_box(
    title_text: String,
    body_text: String,
    denied_code: NativeErrorCode,
    denied_message: &'static str,
    timeout_code: NativeErrorCode,
    timeout_message: &'static str,
) -> NativeResult<()> {
    let title = wide(&title_text);
    let body = wide(&body_text);
    let (result_sender, result_receiver) = mpsc::channel();
    let (window_sender, window_receiver) = mpsc::channel();
    thread::spawn(move || {
        PROMPT_WINDOW_SENDER.with(|sender| {
            *sender.borrow_mut() = Some(window_sender);
        });
        let hook = unsafe {
            SetWindowsHookExW(
                WH_CBT,
                Some(prompt_window_hook),
                HINSTANCE::default(),
                GetCurrentThreadId(),
            )
        };
        let hook = match hook {
            Ok(hook) => hook,
            Err(_) => {
                PROMPT_WINDOW_SENDER.with(|sender| {
                    sender.borrow_mut().take();
                });
                let _ = result_sender.send(Err(NativeAuthError::new(
                    NativeErrorCode::PlatformFailure,
                    "The native consent prompt could not be created.",
                )));
                return;
            }
        };
        let result = unsafe {
            MessageBoxW(
                HWND::default(),
                PCWSTR(body.as_ptr()),
                PCWSTR(title.as_ptr()),
                MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND | MB_TOPMOST,
            )
        };
        unsafe {
            let _ = UnhookWindowsHookEx(hook);
        }
        PROMPT_WINDOW_SENDER.with(|sender| {
            sender.borrow_mut().take();
        });
        let _ = result_sender.send(Ok(result == IDYES));
    });

    match result_receiver.recv_timeout(PROMPT_TIMEOUT) {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err(NativeAuthError::new(denied_code, denied_message)),
        Ok(Err(error)) => Err(error),
        Err(_) => {
            if let Ok(prompt_window) = window_receiver.recv_timeout(PROMPT_CLOSE_HANDLE_WAIT) {
                close_owned_prompt_window(prompt_window);
            }
            Err(NativeAuthError::new(timeout_code, timeout_message))
        }
    }
}

pub fn request_native_consent(prompt: &ConsentPrompt) -> NativeResult<()> {
    request_message_box(
        format!(
            "Workflow Buttons consent — {}",
            prompt_metadata(&prompt.execution_id, 128)
        ),
        prompt_body(prompt),
        NativeErrorCode::NativeConsentDenied,
        "Native consent was denied.",
        NativeErrorCode::Timeout,
        "Native consent timed out.",
    )
}

fn registration_prompt_body(prompt: &HotkeyRegistrationConsentPrompt) -> String {
    let additions = prompt
        .additions
        .iter()
        .map(|hotkey| format!("• {}", prompt_metadata(hotkey, 80)))
        .collect::<Vec<_>>()
        .join("\r\n");
    let subjects = prompt
        .approved_subjects
        .iter()
        .map(|subject| format!("• {}", prompt_metadata(subject, 200)))
        .collect::<Vec<_>>()
        .join("\r\n");
    format!(
        "Allow these Workflow Buttons OS-wide hotkeys?\r\n\r\nNew registrations:\r\n{}\r\n\r\nApproved buttons or workflows:\r\n{}\r\n\r\nThese shortcuts are available across Windows. This approval applies only to the exact additions shown. Removing registrations never requires approval.",
        additions, subjects
    )
}

pub fn request_hotkey_registration_consent(
    prompt: &HotkeyRegistrationConsentPrompt,
) -> NativeResult<()> {
    request_message_box(
        "Workflow Buttons — OS-wide hotkey consent".to_string(),
        registration_prompt_body(prompt),
        NativeErrorCode::HotkeyRegistrationDenied,
        "OS-wide hotkey registration was denied.",
        NativeErrorCode::HotkeyRegistrationDenied,
        "OS-wide hotkey registration consent timed out.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_contains_only_metadata() {
        let body = prompt_body(&ConsentPrompt {
            display_name: "Harmless workflow".into(),
            subject_type: SubjectType::Workflow,
            subject_id: "workflow-1".into(),
            revision_hash: format!("wb1:{}", "a".repeat(64)),
            capabilities: vec![Capability::WindowInspect],
            trigger_source: "button-list".into(),
            execution_id: "execution-1".into(),
            expires_in: Duration::from_secs(120),
        });
        assert!(body.contains("only to this run"));
        assert!(body.contains("window.inspect"));
        assert!(!body.contains("payload"));
    }

    #[test]
    fn registration_prompt_contains_only_exact_metadata() {
        let body = registration_prompt_body(&HotkeyRegistrationConsentPrompt {
            additions: vec!["CTRL+SHIFT+P".into()],
            approved_subjects: vec!["Harmless workflow (wb1:aaaaaaaaaaaa…)".into()],
        });
        assert!(body.contains("CTRL+SHIFT+P"));
        assert!(body.contains("OS-wide"));
        assert!(!body.contains("payload"));
    }

    #[test]
    fn prompt_metadata_cannot_inject_lines_or_unbounded_text() {
        let value = format!("trusted\r\nForged: Yes{}", "x".repeat(500));
        let sanitized = prompt_metadata(&value, 32);
        assert!(!sanitized.contains('\r'));
        assert!(!sanitized.contains('\n'));
        assert_eq!(sanitized.chars().count(), 32);
    }

    #[test]
    fn prompt_metadata_removes_unicode_spoofing_controls() {
        let unsafe_characters = [
            '\u{00AD}',
            '\u{034F}',
            '\u{061C}',
            '\u{115F}',
            '\u{1160}',
            '\u{17B4}',
            '\u{17B5}',
            '\u{180E}',
            '\u{200B}',
            '\u{200C}',
            '\u{200D}',
            '\u{200E}',
            '\u{200F}',
            '\u{2028}',
            '\u{2029}',
            '\u{202A}',
            '\u{202B}',
            '\u{202C}',
            '\u{202D}',
            '\u{202E}',
            '\u{2060}',
            '\u{2061}',
            '\u{2066}',
            '\u{2067}',
            '\u{2068}',
            '\u{2069}',
            '\u{206A}',
            '\u{206F}',
            '\u{3164}',
            '\u{FEFF}',
            '\u{FFA0}',
            '\u{FFF9}',
            '\u{FFFB}',
            '\u{1D173}',
            '\u{1D17A}',
            '\u{E0001}',
            '\u{E0020}',
            '\u{E007F}',
        ];
        let value = unsafe_characters.iter().collect::<String>();
        let sanitized = prompt_metadata(&value, usize::MAX);

        assert_eq!(sanitized, " ".repeat(unsafe_characters.len()));
        assert!(!sanitized.chars().any(is_unsafe_prompt_character));
    }

    #[test]
    fn prompt_metadata_preserves_safe_unicode() {
        assert_eq!(
            prompt_metadata("Résumé — 安全なワークフロー", usize::MAX),
            "Résumé — 安全なワークフロー"
        );
    }
}
