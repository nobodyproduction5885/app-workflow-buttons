use crate::native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use crate::native_auth::revision::{ButtonModel, WorkflowModel};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
pub enum Capability {
    #[serde(rename = "keyboard.input")]
    KeyboardInput,
    #[serde(rename = "mouse.input")]
    MouseInput,
    #[serde(rename = "clipboard.read")]
    ClipboardRead,
    #[serde(rename = "clipboard.write")]
    ClipboardWrite,
    #[serde(rename = "screen.capture")]
    ScreenCapture,
    #[serde(rename = "image.match")]
    ImageMatch,
    #[serde(rename = "window.inspect")]
    WindowInspect,
    #[serde(rename = "window.control")]
    WindowControl,
    #[serde(rename = "process.launch")]
    ProcessLaunch,
    #[serde(rename = "process.execute")]
    ProcessExecute,
    #[serde(rename = "shell.execute")]
    ShellExecute,
    #[serde(rename = "file.read")]
    FileRead,
    #[serde(rename = "file.write")]
    FileWrite,
    #[serde(rename = "knowledge.read")]
    KnowledgeRead,
    #[serde(rename = "http.request")]
    HttpRequest,
    #[serde(rename = "browser.control")]
    BrowserControl,
    #[serde(rename = "secrets.read")]
    SecretsRead,
    #[serde(rename = "hotkey.global")]
    HotkeyGlobal,
}

impl Capability {
    #[cfg(test)]
    pub const ALL: [Self; 18] = [
        Self::KeyboardInput,
        Self::MouseInput,
        Self::ClipboardRead,
        Self::ClipboardWrite,
        Self::ScreenCapture,
        Self::ImageMatch,
        Self::WindowInspect,
        Self::WindowControl,
        Self::ProcessLaunch,
        Self::ProcessExecute,
        Self::ShellExecute,
        Self::FileRead,
        Self::FileWrite,
        Self::KnowledgeRead,
        Self::HttpRequest,
        Self::BrowserControl,
        Self::SecretsRead,
        Self::HotkeyGlobal,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::KeyboardInput => "keyboard.input",
            Self::MouseInput => "mouse.input",
            Self::ClipboardRead => "clipboard.read",
            Self::ClipboardWrite => "clipboard.write",
            Self::ScreenCapture => "screen.capture",
            Self::ImageMatch => "image.match",
            Self::WindowInspect => "window.inspect",
            Self::WindowControl => "window.control",
            Self::ProcessLaunch => "process.launch",
            Self::ProcessExecute => "process.execute",
            Self::ShellExecute => "shell.execute",
            Self::FileRead => "file.read",
            Self::FileWrite => "file.write",
            Self::KnowledgeRead => "knowledge.read",
            Self::HttpRequest => "http.request",
            Self::BrowserControl => "browser.control",
            Self::SecretsRead => "secrets.read",
            Self::HotkeyGlobal => "hotkey.global",
        }
    }

    pub fn is_high_risk(self) -> bool {
        matches!(
            self,
            Self::KeyboardInput
                | Self::MouseInput
                | Self::ClipboardRead
                | Self::ScreenCapture
                | Self::WindowControl
                | Self::ProcessLaunch
                | Self::ProcessExecute
                | Self::ShellExecute
                | Self::FileRead
                | Self::FileWrite
                | Self::BrowserControl
                | Self::SecretsRead
                | Self::HotkeyGlobal
        )
    }
}

pub const DANGEROUS_COMMANDS: [(&str, &[Capability]); 19] = [
    ("send_keystrokes", &[Capability::KeyboardInput]),
    ("send_key_chord", &[Capability::KeyboardInput]),
    ("mouse_move", &[Capability::MouseInput]),
    ("mouse_click", &[Capability::MouseInput]),
    ("get_active_window_context", &[Capability::WindowInspect]),
    ("assert_bound_target", &[Capability::WindowInspect]),
    (
        "focus_window",
        &[Capability::WindowInspect, Capability::WindowControl],
    ),
    (
        "resize_window",
        &[Capability::WindowInspect, Capability::WindowControl],
    ),
    (
        "snap_window",
        &[Capability::WindowInspect, Capability::WindowControl],
    ),
    ("launch_app", &[Capability::ProcessLaunch]),
    (
        "launch_window_target",
        &[
            Capability::WindowInspect,
            Capability::WindowControl,
            Capability::ProcessLaunch,
        ],
    ),
    ("run_command", &[Capability::ProcessExecute]),
    ("run_command_capture", &[Capability::ProcessExecute]),
    ("clipboard_set_text", &[Capability::ClipboardWrite]),
    ("clipboard_get_text", &[Capability::ClipboardRead]),
    ("capture_screen", &[Capability::ScreenCapture]),
    ("nw_secrets_encrypt", &[Capability::SecretsRead]),
    ("nw_secrets_decrypt", &[Capability::SecretsRead]),
    (
        "sync_authorized_global_hotkeys",
        &[Capability::HotkeyGlobal],
    ),
];

pub fn dangerous_command_capabilities(command: &str) -> NativeResult<Vec<Capability>> {
    DANGEROUS_COMMANDS
        .iter()
        .find_map(|(name, values)| (*name == command).then(|| values.to_vec()))
        .ok_or_else(|| {
            NativeAuthError::new(
                NativeErrorCode::CapabilityDenied,
                "The native command has no capability mapping.",
            )
        })
}

fn object(value: &Value) -> NativeResult<&Map<String, Value>> {
    value.as_object().ok_or_else(NativeAuthError::invalid_input)
}

fn required_kind(value: &Value, name: &str) -> NativeResult<String> {
    object(value)?
        .get(name)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(NativeAuthError::invalid_input)
}

fn literal_boolean(operation: &Value, name: &str) -> bool {
    operation
        .get("inputs")
        .and_then(Value::as_object)
        .and_then(|inputs| inputs.get(name))
        .and_then(Value::as_object)
        .is_some_and(|input| {
            input.get("type").and_then(Value::as_str) == Some("literal")
                && input.get("value").and_then(Value::as_bool) == Some(true)
        })
}

fn mouse_move_may_inspect_window(operation: &Value) -> bool {
    let Some(target) = operation
        .get("inputs")
        .and_then(Value::as_object)
        .and_then(|inputs| inputs.get("to"))
        .and_then(Value::as_object)
    else {
        return true;
    };
    if target.get("type").and_then(Value::as_str) != Some("literal") {
        return true;
    }
    target
        .get("value")
        .and_then(Value::as_object)
        .and_then(|value| value.get("relative"))
        .and_then(Value::as_str)
        == Some("window")
}

fn image_target_may_read_file(operation: &Value) -> bool {
    let Some(target) = operation
        .get("inputs")
        .and_then(Value::as_object)
        .and_then(|inputs| inputs.get("target"))
        .and_then(Value::as_object)
    else {
        return true;
    };
    if target.get("type").and_then(Value::as_str) != Some("literal") {
        return true;
    }
    target
        .get("value")
        .and_then(Value::as_object)
        .and_then(|value| value.get("kind"))
        .and_then(Value::as_str)
        != Some("snip")
}

fn has_context_input(operation: &Value) -> bool {
    operation
        .get("inputs")
        .and_then(Value::as_object)
        .is_some_and(|inputs| {
            inputs
                .values()
                .any(|input| input.get("type").and_then(Value::as_str) == Some("context"))
        })
}

pub fn derive_for_action(action: &Value) -> NativeResult<Vec<Capability>> {
    let action_type = required_kind(action, "type")?;
    let capabilities = match action_type.as_str() {
        "launch_app" => vec![Capability::ProcessLaunch],
        "run_command" => {
            if action.get("shell").and_then(Value::as_bool) == Some(true) {
                vec![Capability::ProcessExecute, Capability::ShellExecute]
            } else {
                vec![Capability::ProcessExecute]
            }
        }
        "focus_window" | "window_snap" | "window_resize" => {
            vec![Capability::WindowInspect, Capability::WindowControl]
        }
        "keystrokes" => vec![Capability::KeyboardInput],
        "mouse_move" => {
            if action.get("relative").and_then(Value::as_str) == Some("window") {
                vec![Capability::MouseInput, Capability::WindowInspect]
            } else {
                vec![Capability::MouseInput]
            }
        }
        "mouse_click" => vec![Capability::MouseInput],
        "delay" => vec![],
        "clipboard_set" => vec![Capability::ClipboardWrite],
        "clipboard_get" => vec![Capability::ClipboardRead],
        "http_request" => vec![Capability::HttpRequest],
        "click_region" => {
            if action.get("target").is_some_and(|target| !target.is_null()) {
                vec![
                    Capability::MouseInput,
                    Capability::WindowInspect,
                    Capability::WindowControl,
                ]
            } else if action.get("relativeTo").and_then(Value::as_str) == Some("screen") {
                vec![Capability::MouseInput]
            } else {
                vec![Capability::MouseInput, Capability::WindowInspect]
            }
        }
        _ => {
            return Err(NativeAuthError::new(
                NativeErrorCode::InvalidInput,
                "The executable subject contains an unsupported action.",
            ))
        }
    };
    Ok(capabilities)
}

const DATA_ONLY_OPS: &[&str] = &[
    "list",
    "table",
    "sort",
    "by",
    "filter",
    "map",
    "reduce",
    "last",
    "letter",
    "column",
    "if",
    "loop",
    "for_each",
    "wait",
    "break",
    "continue",
    "log",
    "assign",
    "noop",
    "format_execution_id",
    "assert_equal",
];

pub fn derive_for_operation(operation: &Value) -> NativeResult<Vec<Capability>> {
    let kind = required_kind(operation, "kind")?;
    let mut capabilities = if DATA_ONLY_OPS.contains(&kind.as_str()) {
        vec![]
    } else {
        match kind.as_str() {
            "mouse_move" => {
                if mouse_move_may_inspect_window(operation) {
                    vec![Capability::MouseInput, Capability::WindowInspect]
                } else {
                    vec![Capability::MouseInput]
                }
            }
            "mouse_click" => vec![Capability::MouseInput],
            "key_sequence" => vec![Capability::KeyboardInput],
            "key_chord" => {
                let chord = operation
                    .get("inputs")
                    .and_then(Value::as_object)
                    .and_then(|inputs| inputs.get("chord"))
                    .and_then(Value::as_object);
                let requires_clipboard_write = chord.is_none_or(|input| {
                    input.get("type").and_then(Value::as_str) != Some("literal")
                        || input
                            .get("value")
                            .and_then(Value::as_str)
                            .is_some_and(|value| value.trim().eq_ignore_ascii_case("CTRL+C"))
                });
                if requires_clipboard_write {
                    vec![Capability::KeyboardInput, Capability::ClipboardWrite]
                } else {
                    vec![Capability::KeyboardInput]
                }
            }
            "window_focus" | "window_snap" | "window_resize" => {
                vec![Capability::WindowInspect, Capability::WindowControl]
            }
            "assert_bound_target" => vec![Capability::WindowInspect],
            "launch_app" => vec![Capability::ProcessLaunch],
            "launch_window_target" => vec![
                Capability::WindowInspect,
                Capability::WindowControl,
                Capability::ProcessLaunch,
            ],
            "run_command" => {
                if literal_boolean(operation, "shell") {
                    vec![Capability::ProcessExecute, Capability::ShellExecute]
                } else {
                    vec![Capability::ProcessExecute]
                }
            }
            "http_request" | "pv_prompt_get" | "pv_prompt_render" | "pv_execute_prompt" => {
                vec![Capability::HttpRequest]
            }
            "clipboard_get" => vec![Capability::ClipboardRead],
            "clipboard_set" => vec![Capability::ClipboardWrite],
            "file_read" => vec![Capability::FileRead],
            "file_write" => vec![Capability::FileWrite],
            "kb_search" | "kb_get_doc" => vec![Capability::KnowledgeRead],
            "browser_open" | "browser_click" | "browser_type" => {
                vec![Capability::BrowserControl]
            }
            "capture_snip" => vec![Capability::ScreenCapture],
            "find_image" => {
                let mut values = vec![
                    Capability::ScreenCapture,
                    Capability::ImageMatch,
                    Capability::ProcessExecute,
                    Capability::HttpRequest,
                ];
                if image_target_may_read_file(operation) {
                    values.push(Capability::FileRead);
                }
                values
            }
            "find_image_in_file" => vec![
                Capability::ImageMatch,
                Capability::ProcessExecute,
                Capability::FileRead,
            ],
            "vision_click" | "move_mouse_to_icon" => {
                let mut values = vec![
                    Capability::MouseInput,
                    Capability::ScreenCapture,
                    Capability::ImageMatch,
                    Capability::ProcessExecute,
                    Capability::HttpRequest,
                ];
                if image_target_may_read_file(operation) {
                    values.push(Capability::FileRead);
                }
                values
            }
            _ => {
                return Err(NativeAuthError::new(
                    NativeErrorCode::InvalidInput,
                    "The executable workflow contains an unsupported operation.",
                ))
            }
        }
    };

    if has_context_input(operation) {
        capabilities.push(Capability::WindowInspect);
    }
    Ok(capabilities
        .into_iter()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect())
}

pub fn derive_for_subject(
    button: &ButtonModel,
    workflow: Option<&WorkflowModel>,
) -> NativeResult<Vec<Capability>> {
    let mut capabilities = BTreeSet::new();
    if let Some(reference) = &button.workflow {
        let workflow = workflow
            .filter(|workflow| workflow.id == reference.id)
            .ok_or_else(|| {
                NativeAuthError::new(
                    NativeErrorCode::SubjectNotFound,
                    "The referenced workflow was not found.",
                )
            })?;
        for operation in &workflow.ops {
            capabilities.extend(derive_for_operation(operation)?);
        }
    } else {
        for action in button.actions.as_deref().unwrap_or(&[]) {
            capabilities.extend(derive_for_action(action)?);
        }
    }

    if button
        .triggers
        .iter()
        .any(|trigger| trigger.get("type").and_then(Value::as_str) == Some("hotkey"))
    {
        capabilities.insert(Capability::HotkeyGlobal);
    }
    if button
        .context
        .as_ref()
        .and_then(|context| context.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("global")
        != "global"
    {
        capabilities.insert(Capability::WindowInspect);
    }
    Ok(capabilities.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_auth::revision::ButtonModel;
    use serde_json::json;

    #[test]
    fn capability_enum_order_matches_typescript_contract() {
        let values = Capability::ALL
            .into_iter()
            .map(Capability::as_str)
            .collect::<Vec<_>>();
        assert_eq!(
            values,
            vec![
                "keyboard.input",
                "mouse.input",
                "clipboard.read",
                "clipboard.write",
                "screen.capture",
                "image.match",
                "window.inspect",
                "window.control",
                "process.launch",
                "process.execute",
                "shell.execute",
                "file.read",
                "file.write",
                "knowledge.read",
                "http.request",
                "browser.control",
                "secrets.read",
                "hotkey.global",
            ]
        );
    }

    #[test]
    fn workflow_reference_excludes_dormant_actions() {
        let button = ButtonModel {
            id: "button".to_string(),
            title: "Button".to_string(),
            triggers: vec![],
            context: None,
            workflow: Some(crate::native_auth::revision::WorkflowReference {
                id: "workflow".to_string(),
            }),
            actions: Some(vec![json!({"type":"keystrokes","sequence":"secret"})]),
            is_enabled: Some(true),
        };
        let workflow = WorkflowModel {
            id: "workflow".to_string(),
            name: "Workflow".to_string(),
            variables: vec![],
            ops: vec![json!({"id":"assign","kind":"assign"})],
            entry_op_id: "assign".to_string(),
        };

        assert_eq!(
            derive_for_subject(&button, Some(&workflow)).expect("capabilities"),
            Vec::<Capability>::new()
        );
    }

    #[test]
    fn dangerous_command_map_is_exhaustive_and_unknown_commands_fail_closed() {
        let expected = [
            "send_keystrokes",
            "send_key_chord",
            "mouse_move",
            "mouse_click",
            "get_active_window_context",
            "assert_bound_target",
            "focus_window",
            "resize_window",
            "snap_window",
            "launch_app",
            "launch_window_target",
            "run_command",
            "run_command_capture",
            "clipboard_set_text",
            "clipboard_get_text",
            "capture_screen",
            "nw_secrets_encrypt",
            "nw_secrets_decrypt",
            "sync_authorized_global_hotkeys",
        ];
        assert_eq!(
            DANGEROUS_COMMANDS
                .iter()
                .map(|(name, _)| *name)
                .collect::<Vec<_>>(),
            expected
        );
        assert_eq!(
            dangerous_command_capabilities("unknown")
                .expect_err("unknown commands must deny")
                .code,
            NativeErrorCode::CapabilityDenied
        );
    }

    #[test]
    fn every_supported_operation_has_a_capability_derivation() {
        let kinds = [
            "list",
            "table",
            "sort",
            "by",
            "filter",
            "map",
            "reduce",
            "last",
            "letter",
            "column",
            "if",
            "loop",
            "for_each",
            "wait",
            "break",
            "continue",
            "log",
            "assign",
            "noop",
            "mouse_move",
            "mouse_click",
            "key_sequence",
            "key_chord",
            "window_focus",
            "window_snap",
            "window_resize",
            "assert_bound_target",
            "launch_app",
            "launch_window_target",
            "run_command",
            "http_request",
            "pv_prompt_get",
            "pv_prompt_render",
            "pv_execute_prompt",
            "clipboard_get",
            "clipboard_set",
            "file_read",
            "file_write",
            "kb_search",
            "kb_get_doc",
            "browser_open",
            "browser_click",
            "browser_type",
            "capture_snip",
            "find_image",
            "find_image_in_file",
            "format_execution_id",
            "assert_equal",
            "vision_click",
            "move_mouse_to_icon",
        ];
        for kind in kinds {
            derive_for_operation(&json!({"id":kind,"kind":kind}))
                .unwrap_or_else(|_| panic!("missing operation mapping: {kind}"));
        }
        assert_eq!(
            derive_for_operation(&json!({"id":"unknown","kind":"unknown"}))
                .expect_err("unknown operation must deny")
                .code,
            NativeErrorCode::InvalidInput
        );
    }

    #[test]
    fn windows_smoke_fixtures_match_shared_revision_and_capability_contract() {
        let manifest: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/windows-smoke-v1/manifest.json"
        ))
        .expect("windows smoke manifest");
        let records = manifest["records"].as_array().expect("manifest records");
        let fixture_files = [
            (
                "notepad.json",
                include_str!("../../../tests/fixtures/windows-smoke-v1/notepad.json"),
            ),
            (
                "image-success.json",
                include_str!("../../../tests/fixtures/windows-smoke-v1/image-success.json"),
            ),
            (
                "image-not-found.json",
                include_str!("../../../tests/fixtures/windows-smoke-v1/image-not-found.json"),
            ),
            (
                "notepad-control.json",
                include_str!("../../../tests/fixtures/windows-smoke-v1/notepad-control.json"),
            ),
        ];

        for (name, raw) in fixture_files {
            let fixture: Value = serde_json::from_str(raw).expect("fixture json");
            let button: ButtonModel =
                serde_json::from_value(fixture["button"].clone()).expect("fixture button");
            let workflow: WorkflowModel =
                serde_json::from_value(fixture["workflow"].clone()).expect("fixture workflow");
            let record = records
                .iter()
                .find(|record| record["file"].as_str() == Some(name))
                .expect("manifest fixture record");
            let expected_capabilities: Vec<Capability> =
                serde_json::from_value(record["expectedCapabilities"].clone())
                    .expect("fixture capabilities");
            let identity = crate::native_auth::revision::derive_revision(&button, Some(&workflow))
                .expect("fixture revision");

            assert_eq!(
                derive_for_subject(&button, Some(&workflow)).expect("fixture capabilities"),
                expected_capabilities,
                "{name} capabilities"
            );
            assert_eq!(
                identity.revision_hash,
                record["expectedRevisionHash"]
                    .as_str()
                    .expect("fixture revision hash"),
                "{name} revision"
            );
        }
    }
}
