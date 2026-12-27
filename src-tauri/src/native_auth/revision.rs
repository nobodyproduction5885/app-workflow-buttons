use crate::native_auth::canonical::canonical_json;
use crate::native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowReference {
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ButtonModel {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub triggers: Vec<Value>,
    #[serde(default)]
    pub context: Option<Value>,
    #[serde(default)]
    pub workflow: Option<WorkflowReference>,
    #[serde(default)]
    pub actions: Option<Vec<Value>>,
    #[serde(default)]
    pub is_enabled: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowModel {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub variables: Vec<Value>,
    #[serde(default)]
    pub ops: Vec<Value>,
    pub entry_op_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SubjectType {
    Workflow,
    ButtonActions,
}

impl SubjectType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Workflow => "workflow",
            Self::ButtonActions => "button-actions",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevisionIdentity {
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub display_name: String,
    pub canonical_projection: String,
    pub revision_hash: String,
}

fn object(value: &Value) -> NativeResult<&Map<String, Value>> {
    value.as_object().ok_or_else(NativeAuthError::invalid_input)
}

fn required_string<'a>(values: &'a Map<String, Value>, name: &str) -> NativeResult<&'a str> {
    values
        .get(name)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(NativeAuthError::invalid_input)
}

fn selected_object(value: &Value, required: &[&str], optional: &[&str]) -> NativeResult<Value> {
    let input = object(value)?;
    let mut output = Map::new();
    for name in required {
        let selected = input
            .get(*name)
            .ok_or_else(NativeAuthError::invalid_input)?;
        output.insert((*name).to_string(), selected.clone());
    }
    for name in optional {
        if let Some(selected) = input.get(*name) {
            output.insert((*name).to_string(), selected.clone());
        }
    }
    Ok(Value::Object(output))
}

fn project_variable(value: &Value) -> NativeResult<Value> {
    selected_object(value, &["id", "name", "type"], &["initialValue"])
}

fn project_operation(value: &Value) -> NativeResult<Value> {
    selected_object(
        value,
        &["id", "kind"],
        &[
            "inputs",
            "outputs",
            "next",
            "nextTrue",
            "nextFalse",
            "nextLoop",
        ],
    )
}

fn project_action(value: &Value) -> NativeResult<Value> {
    let input = object(value)?;
    let action_type = required_string(input, "type")?;
    let optional = match action_type {
        "launch_app" => &["path", "args", "workingDirectory"][..],
        "run_command" => &["command", "args", "shell"][..],
        "focus_window" => &["match", "timeoutMs"][..],
        "keystrokes" => &["sequence"][..],
        "mouse_move" => &["x", "y", "relative"][..],
        "mouse_click" => &["button", "double"][..],
        "delay" => &["ms"][..],
        "clipboard_set" => &["text"][..],
        "clipboard_get" => &["variableName"][..],
        "http_request" => &["method", "url", "headers", "body", "timeoutMs"][..],
        "window_snap" => &["position", "target"][..],
        "window_resize" => &["width", "height", "target"][..],
        "click_region" => &["relativeTo", "x", "y", "target", "button"][..],
        _ => {
            return Err(NativeAuthError::new(
                NativeErrorCode::InvalidInput,
                "The executable subject contains an unsupported action.",
            ))
        }
    };

    let mut output = Map::new();
    output.insert("type".to_string(), Value::String(action_type.to_string()));
    for name in optional {
        if let Some(selected) = input.get(*name) {
            output.insert((*name).to_string(), selected.clone());
        }
    }
    Ok(Value::Object(output))
}

pub fn executable_hotkeys(button: &ButtonModel) -> NativeResult<Vec<String>> {
    let mut hotkeys = BTreeSet::new();
    for trigger in &button.triggers {
        let values = object(trigger)?;
        if values.get("type").and_then(Value::as_str) != Some("hotkey") {
            continue;
        }
        let hotkey = values
            .get("hotkey")
            .and_then(Value::as_str)
            .ok_or_else(NativeAuthError::invalid_input)?
            .trim()
            .to_uppercase();
        if !hotkey.is_empty() {
            hotkeys.insert(hotkey);
        }
    }
    Ok(hotkeys.into_iter().collect())
}

/// Canonicalizes an observed/runtime hotkey chord without changing the wb1
/// projection, whose textual normalization is already versioned.
pub fn normalize_runtime_hotkey(raw: &str) -> NativeResult<String> {
    let mut control = false;
    let mut alt = false;
    let mut shift = false;
    let mut meta = false;
    let mut key: Option<String> = None;
    for part in raw
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        match part.to_ascii_uppercase().as_str() {
            "CTRL" | "CONTROL" => control = true,
            "ALT" => alt = true,
            "SHIFT" => shift = true,
            "META" | "WIN" | "WINDOWS" => meta = true,
            value if key.is_none() => key = Some(value.to_string()),
            _ => return Err(NativeAuthError::invalid_input()),
        }
    }
    let key = key.ok_or_else(NativeAuthError::invalid_input)?;
    let key = match key.as_str() {
        value
            if value.len() == 1
                && value
                    .as_bytes()
                    .first()
                    .is_some_and(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit()) =>
        {
            value.to_string()
        }
        value if value.starts_with('F') && value.len() <= 3 => {
            let number = value[1..]
                .parse::<u8>()
                .map_err(|_| NativeAuthError::invalid_input())?;
            if !(1..=24).contains(&number) {
                return Err(NativeAuthError::invalid_input());
            }
            format!("F{number}")
        }
        value @ ("SPACE" | "TAB" | "ENTER" | "UP" | "DOWN" | "LEFT" | "RIGHT") => value.to_string(),
        "ESC" | "ESCAPE" => "ESC".to_string(),
        _ => return Err(NativeAuthError::invalid_input()),
    };
    let mut parts = Vec::new();
    if control {
        parts.push("CTRL".to_string());
    }
    if alt {
        parts.push("ALT".to_string());
    }
    if meta {
        parts.push("META".to_string());
    }
    if shift {
        parts.push("SHIFT".to_string());
    }
    parts.push(key);
    Ok(parts.join("+"))
}

pub fn executable_projection(
    button: &ButtonModel,
    workflow: Option<&WorkflowModel>,
) -> NativeResult<Value> {
    let context = button
        .context
        .clone()
        .unwrap_or_else(|| json!({ "type": "global" }));
    object(&context)?;
    let hotkey_triggers = executable_hotkeys(button)?;

    if let Some(reference) = &button.workflow {
        let workflow = workflow
            .filter(|workflow| workflow.id == reference.id)
            .ok_or_else(|| {
                NativeAuthError::new(
                    NativeErrorCode::SubjectNotFound,
                    "The referenced workflow was not found.",
                )
            })?;
        let variables = workflow
            .variables
            .iter()
            .map(project_variable)
            .collect::<NativeResult<Vec<_>>>()?;
        let operations = workflow
            .ops
            .iter()
            .map(project_operation)
            .collect::<NativeResult<Vec<_>>>()?;
        Ok(json!({
            "projectionSchemaVersion": 1,
            "subjectType": "workflow",
            "workflowId": workflow.id,
            "buttonContext": context,
            "hotkeyTriggers": hotkey_triggers,
            "workflow": {
                "variables": variables,
                "operations": operations,
                "entryOperationId": workflow.entry_op_id,
            },
        }))
    } else {
        let actions = button
            .actions
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(project_action)
            .collect::<NativeResult<Vec<_>>>()?;
        Ok(json!({
            "projectionSchemaVersion": 1,
            "subjectType": "button-actions",
            "buttonId": button.id,
            "buttonContext": context,
            "hotkeyTriggers": hotkey_triggers,
            "actions": actions,
        }))
    }
}

pub fn derive_revision(
    button: &ButtonModel,
    workflow: Option<&WorkflowModel>,
) -> NativeResult<RevisionIdentity> {
    let projection = executable_projection(button, workflow)?;
    let canonical_projection = canonical_json(&projection)?;
    let digest = Sha256::digest(canonical_projection.as_bytes());
    let revision_hash = format!("wb1:{digest:x}");
    let (subject_type, subject_id, display_name) = if let Some(reference) = &button.workflow {
        let workflow = workflow
            .filter(|workflow| workflow.id == reference.id)
            .ok_or_else(|| {
                NativeAuthError::new(
                    NativeErrorCode::SubjectNotFound,
                    "The referenced workflow was not found.",
                )
            })?;
        (
            SubjectType::Workflow,
            workflow.id.clone(),
            workflow.name.clone(),
        )
    } else {
        (
            SubjectType::ButtonActions,
            button.id.clone(),
            button.title.clone(),
        )
    };

    Ok(RevisionIdentity {
        subject_type,
        subject_id,
        display_name,
        canonical_projection,
        revision_hash,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn action_button() -> ButtonModel {
        ButtonModel {
            id: "button-1".to_string(),
            title: "Button".to_string(),
            triggers: vec![json!({"type":"hotkey","hotkey":" ctrl + p "})],
            context: Some(json!({"type":"global"})),
            workflow: None,
            actions: Some(vec![json!({"type":"delay","ms":10})]),
            is_enabled: Some(true),
        }
    }

    #[test]
    fn derives_wb1_sha256_and_normalized_hotkeys() {
        let identity = derive_revision(&action_button(), None).expect("revision");
        assert!(identity.revision_hash.starts_with("wb1:"));
        assert_eq!(identity.revision_hash.len(), 68);
        assert!(identity
            .revision_hash
            .chars()
            .skip(4)
            .all(|character| character.is_ascii_hexdigit() && !character.is_ascii_uppercase()));
        assert!(identity.canonical_projection.contains(r#""CTRL + P""#));
    }

    #[test]
    fn runtime_hotkey_normalization_is_ordered_and_rejects_multiple_keys() {
        assert_eq!(
            normalize_runtime_hotkey("shift + control + p").unwrap(),
            "CTRL+SHIFT+P"
        );
        assert_eq!(
            normalize_runtime_hotkey("Windows+Alt+F2").unwrap(),
            "ALT+META+F2"
        );
        assert_eq!(normalize_runtime_hotkey("ctrl+escape").unwrap(), "CTRL+ESC");
        assert!(normalize_runtime_hotkey("Ctrl+A+B").is_err());
        assert!(normalize_runtime_hotkey("Ctrl+F25").is_err());
        assert!(normalize_runtime_hotkey("Ctrl+PageDown").is_err());
        assert!(normalize_runtime_hotkey("Ctrl+?").is_err());
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ParityFixtures {
        schema_version: u8,
        cases: Vec<ParityCase>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ParityCase {
        name: String,
        button: ButtonModel,
        workflow: Option<WorkflowModel>,
        expected_canonical: String,
        expected_revision_hash: String,
        expected_capabilities: Vec<crate::native_auth::capabilities::Capability>,
    }

    #[test]
    fn matches_shared_typescript_parity_fixtures() {
        let fixtures: ParityFixtures = serde_json::from_str(include_str!(
            "../../../tests/fixtures/native-authorization-v1/parity.json"
        ))
        .expect("shared parity fixtures");
        assert_eq!(fixtures.schema_version, 1);
        for fixture in fixtures.cases {
            let identity = derive_revision(&fixture.button, fixture.workflow.as_ref())
                .unwrap_or_else(|_| panic!("revision fixture: {}", fixture.name));
            assert_eq!(
                identity.canonical_projection, fixture.expected_canonical,
                "{} canonical JSON",
                fixture.name
            );
            assert_eq!(
                identity.revision_hash, fixture.expected_revision_hash,
                "{} revision",
                fixture.name
            );
            assert_eq!(
                crate::native_auth::capabilities::derive_for_subject(
                    &fixture.button,
                    fixture.workflow.as_ref()
                )
                .unwrap_or_else(|_| panic!("capability fixture: {}", fixture.name)),
                fixture.expected_capabilities,
                "{} capabilities",
                fixture.name
            );
        }
    }
}
