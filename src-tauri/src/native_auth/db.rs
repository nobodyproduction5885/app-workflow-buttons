use crate::native_auth::capabilities::{derive_for_subject, Capability};
use crate::native_auth::context::{
    button_matches_context_snapshot, capture_active_context_snapshot, is_contextual,
    ResolvedHotkeyTrigger,
};
use crate::native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use crate::native_auth::revision::{
    derive_revision, executable_hotkeys, normalize_runtime_hotkey, ButtonModel, RevisionIdentity,
    SubjectType, WorkflowModel, WorkflowReference,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::PathBuf;
use std::time::Duration;

const GRANTS_SETTING_KEY: &str = "workflow-buttons:v1:capability-grants";
const BUSY_TIMEOUT: Duration = Duration::from_millis(250);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowCapabilityGrant {
    pub schema_version: u8,
    pub id: String,
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub revision_hash: String,
    pub capabilities: Vec<Capability>,
    pub approved_at: String,
    pub source: String,
    #[serde(default)]
    pub revoked_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PersistedGrantEnvelope {
    schema_version: u8,
    grants: Vec<WorkflowCapabilityGrant>,
}

#[derive(Clone, Debug)]
pub struct AuthorizationExpectation {
    pub expected_button_id: String,
    pub subject_type: SubjectType,
    pub subject_id: String,
    pub expected_revision_hash: String,
    pub expected_grant_id: String,
    pub expected_capabilities: Vec<Capability>,
}

#[derive(Clone, Debug)]
pub struct VerifiedAuthorization {
    pub button: ButtonModel,
    pub identity: RevisionIdentity,
    pub capabilities: Vec<Capability>,
    pub grant: WorkflowCapabilityGrant,
}

fn db_path(app: &tauri::AppHandle) -> NativeResult<PathBuf> {
    Ok(crate::storage_runtime::database_path(app))
}

fn open_read_only(app: &tauri::AppHandle) -> NativeResult<Connection> {
    let path = db_path(app)?;
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| NativeAuthError::platform_failure())?;
    connection
        .busy_timeout(BUSY_TIMEOUT)
        .map_err(|_| NativeAuthError::platform_failure())?;
    Ok(connection)
}

fn table_columns(connection: &Connection, table: &str) -> NativeResult<HashSet<String>> {
    let sql = format!("PRAGMA table_info('{table}')");
    let mut statement = connection
        .prepare(&sql)
        .map_err(|_| NativeAuthError::platform_failure())?;
    let values = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|_| NativeAuthError::platform_failure())?;
    let mut columns = HashSet::new();
    for value in values {
        columns.insert(value.map_err(|_| NativeAuthError::platform_failure())?);
    }
    Ok(columns)
}

fn require_columns(connection: &Connection, table: &str, required: &[&str]) -> NativeResult<()> {
    let columns = table_columns(connection, table)?;
    if required.iter().all(|column| columns.contains(*column)) {
        Ok(())
    } else {
        Err(NativeAuthError::platform_failure())
    }
}

fn verify_schema(connection: &Connection) -> NativeResult<()> {
    require_columns(
        connection,
        "settings",
        &["key", "value_json", "integrity_checksum"],
    )?;
    require_columns(
        connection,
        "wb_buttons",
        &[
            "id",
            "title",
            "triggers_json",
            "context_json",
            "workflow_id",
            "actions_json",
            "is_enabled",
        ],
    )?;
    require_columns(connection, "wb_workflows", &["id", "name", "workflow_json"])
}

fn parse_json(raw: Option<String>, fallback: Value) -> NativeResult<Value> {
    match raw {
        Some(raw) if !raw.is_empty() => {
            serde_json::from_str(&raw).map_err(|_| NativeAuthError::invalid_input())
        }
        _ => Ok(fallback),
    }
}

type ButtonRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    i64,
);

fn load_button_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ButtonRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    ))
}

fn button_from_row(raw: ButtonRow) -> NativeResult<ButtonModel> {
    let (id, title, triggers, context, workflow_id, actions, is_enabled) = raw;
    let triggers = parse_json(triggers, json!([]))?
        .as_array()
        .cloned()
        .ok_or_else(NativeAuthError::invalid_input)?;
    let context = parse_json(context, json!({"type":"global"}))?;
    if !context.is_object() {
        return Err(NativeAuthError::invalid_input());
    }
    let actions = match actions {
        Some(raw) if !raw.is_empty() => Some(
            serde_json::from_str::<Vec<Value>>(&raw)
                .map_err(|_| NativeAuthError::invalid_input())?,
        ),
        _ => None,
    };
    Ok(ButtonModel {
        id,
        title,
        triggers,
        context: Some(context),
        workflow: workflow_id.map(|id| WorkflowReference { id }),
        actions,
        is_enabled: Some(is_enabled != 0),
    })
}

fn load_button(connection: &Connection, button_id: &str) -> NativeResult<ButtonModel> {
    let row = connection
        .query_row(
            "SELECT id, title, triggers_json, context_json, workflow_id, actions_json, is_enabled
             FROM wb_buttons WHERE id = ? LIMIT 1",
            [button_id],
            load_button_row,
        )
        .optional()
        .map_err(|_| NativeAuthError::platform_failure())?
        .ok_or_else(|| {
            NativeAuthError::new(
                NativeErrorCode::SubjectNotFound,
                "The executable button was not found.",
            )
        })?;
    button_from_row(row)
}

fn load_all_buttons(connection: &Connection) -> NativeResult<Vec<ButtonModel>> {
    let mut statement = connection
        .prepare(
            "SELECT id, title, triggers_json, context_json, workflow_id, actions_json, is_enabled
             FROM wb_buttons ORDER BY id",
        )
        .map_err(|_| NativeAuthError::platform_failure())?;
    let rows = statement
        .query_map([], load_button_row)
        .map_err(|_| NativeAuthError::platform_failure())?;
    let mut buttons = Vec::new();
    for row in rows {
        buttons.push(button_from_row(
            row.map_err(|_| NativeAuthError::platform_failure())?,
        )?);
    }
    Ok(buttons)
}

fn load_workflow(connection: &Connection, id: &str) -> NativeResult<WorkflowModel> {
    let raw = connection
        .query_row(
            "SELECT id, name, workflow_json FROM wb_workflows WHERE id = ? LIMIT 1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|_| NativeAuthError::platform_failure())?
        .ok_or_else(|| {
            NativeAuthError::new(
                NativeErrorCode::SubjectNotFound,
                "The referenced workflow was not found.",
            )
        })?;
    let (row_id, row_name, workflow_json) = raw;
    let workflow: WorkflowModel =
        serde_json::from_str(&workflow_json).map_err(|_| NativeAuthError::invalid_input())?;
    if workflow.id != row_id || workflow.name != row_name {
        return Err(NativeAuthError::invalid_input());
    }
    Ok(workflow)
}

fn parse_grants(connection: &Connection) -> NativeResult<Vec<WorkflowCapabilityGrant>> {
    let row = connection
        .query_row(
            "SELECT value_json, integrity_checksum FROM settings WHERE key = ? LIMIT 1",
            [GRANTS_SETTING_KEY],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()
        .map_err(|_| NativeAuthError::platform_failure())?;
    let Some((Some(value_json), checksum)) = row else {
        return Ok(Vec::new());
    };

    if let Some(checksum) = checksum {
        let actual = format!("{:x}", Sha256::digest(value_json.as_bytes()));
        if actual != checksum {
            return Err(NativeAuthError::new(
                NativeErrorCode::GrantMalformed,
                "Stored workflow approvals failed integrity validation.",
            ));
        }
    }

    let envelope: PersistedGrantEnvelope = serde_json::from_str(&value_json).map_err(|_| {
        NativeAuthError::new(
            NativeErrorCode::GrantMalformed,
            "Stored workflow approvals are malformed.",
        )
    })?;
    if envelope.schema_version != 1 {
        return Err(NativeAuthError::new(
            NativeErrorCode::GrantMalformed,
            "Stored workflow approvals use an unsupported version.",
        ));
    }
    for grant in &envelope.grants {
        validate_grant(grant)?;
    }
    Ok(envelope.grants)
}

fn validate_grant(grant: &WorkflowCapabilityGrant) -> NativeResult<()> {
    let capabilities = grant
        .capabilities
        .iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let valid = grant.schema_version == 1
        && !grant.id.is_empty()
        && !grant.subject_id.is_empty()
        && grant.revision_hash.len() == 68
        && grant.revision_hash.starts_with("wb1:")
        && grant
            .revision_hash
            .chars()
            .skip(4)
            .all(|value| value.is_ascii_hexdigit() && !value.is_ascii_uppercase())
        && capabilities == grant.capabilities
        && !grant.approved_at.is_empty()
        && grant.source == "local-user";
    if valid {
        Ok(())
    } else {
        Err(NativeAuthError::new(
            NativeErrorCode::GrantMalformed,
            "Stored workflow approvals are malformed.",
        ))
    }
}

fn candidate_authorization(
    button: ButtonModel,
    workflow: Option<WorkflowModel>,
    grants: &[WorkflowCapabilityGrant],
    expectation: &AuthorizationExpectation,
) -> NativeResult<VerifiedAuthorization> {
    if button.id != expectation.expected_button_id {
        return Err(NativeAuthError::new(
            NativeErrorCode::SubjectNotFound,
            "The expected executable button was not found.",
        ));
    }
    let identity = derive_revision(&button, workflow.as_ref())?;
    if identity.subject_type != expectation.subject_type
        || identity.subject_id != expectation.subject_id
        || identity.revision_hash != expectation.expected_revision_hash
    {
        return Err(NativeAuthError::new(
            NativeErrorCode::RevisionMismatch,
            "The executable revision changed.",
        ));
    }
    let capabilities = derive_for_subject(&button, workflow.as_ref())?;
    if capabilities != expectation.expected_capabilities {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The executable capability set changed.",
        ));
    }
    if button.is_enabled == Some(false) {
        return Err(NativeAuthError::new(
            NativeErrorCode::SubjectDisabled,
            "The executable subject is disabled.",
        ));
    }

    let grant = grants
        .iter()
        .find(|grant| grant.id == expectation.expected_grant_id)
        .cloned()
        .ok_or_else(|| {
            NativeAuthError::new(
                NativeErrorCode::GrantNotFound,
                "The expected workflow approval was not found.",
            )
        })?;
    if grant.revoked_at.is_some() {
        return Err(NativeAuthError::new(
            NativeErrorCode::GrantRevoked,
            "The expected workflow approval was revoked.",
        ));
    }
    if grant.subject_type != identity.subject_type || grant.subject_id != identity.subject_id {
        return Err(NativeAuthError::new(
            NativeErrorCode::GrantNotFound,
            "The expected workflow approval does not cover this subject.",
        ));
    }
    if grant.revision_hash != identity.revision_hash {
        return Err(NativeAuthError::new(
            NativeErrorCode::RevisionMismatch,
            "The workflow approval does not cover the current revision.",
        ));
    }
    if grant.capabilities != capabilities {
        return Err(NativeAuthError::new(
            NativeErrorCode::CapabilityDenied,
            "The workflow approval does not match the current capability set.",
        ));
    }

    Ok(VerifiedAuthorization {
        button,
        identity,
        capabilities,
        grant,
    })
}

pub fn verify_authorization(
    app: &tauri::AppHandle,
    expectation: &AuthorizationExpectation,
) -> NativeResult<VerifiedAuthorization> {
    let expected = expectation
        .expected_capabilities
        .iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    if expected != expectation.expected_capabilities
        || expectation.expected_button_id.is_empty()
        || expectation.subject_id.is_empty()
        || expectation.expected_grant_id.is_empty()
    {
        return Err(NativeAuthError::invalid_input());
    }

    let connection = open_read_only(app)?;
    let transaction = connection
        .unchecked_transaction()
        .map_err(|_| NativeAuthError::platform_failure())?;
    verify_schema(&transaction)?;
    let grants = parse_grants(&transaction)?;
    let button = load_button(&transaction, &expectation.expected_button_id)?;
    let workflow = match &button.workflow {
        Some(reference) => Some(load_workflow(&transaction, &reference.id)?),
        None => None,
    };
    let verified = candidate_authorization(button, workflow, &grants, expectation)?;
    transaction
        .commit()
        .map_err(|_| NativeAuthError::platform_failure())?;
    Ok(verified)
}

#[derive(Clone, Debug)]
pub struct AuthorizedHotkeyCandidate {
    pub verified: VerifiedAuthorization,
    pub normalized_hotkeys: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizedGlobalHotkeyPlan {
    pub hotkeys: Vec<String>,
    pub approval_metadata_by_hotkey: BTreeMap<String, Vec<String>>,
    pub authority_fingerprint: Vec<String>,
}

fn exact_active_grant(
    grants: &[WorkflowCapabilityGrant],
    identity: &RevisionIdentity,
    capabilities: &[Capability],
) -> Option<WorkflowCapabilityGrant> {
    let mut matches = grants
        .iter()
        .filter(|grant| {
            grant.revoked_at.is_none()
                && grant.subject_type == identity.subject_type
                && grant.subject_id == identity.subject_id
                && grant.revision_hash == identity.revision_hash
                && grant.capabilities == capabilities
        })
        .cloned()
        .collect::<Vec<_>>();
    matches.sort_by(|left, right| left.id.cmp(&right.id));
    matches.into_iter().next()
}

fn authorized_hotkey_candidates_from_connection(
    connection: &Connection,
) -> NativeResult<Vec<AuthorizedHotkeyCandidate>> {
    let grants = parse_grants(connection)?;
    let mut candidates = Vec::new();
    for button in load_all_buttons(connection)? {
        if button.is_enabled == Some(false) {
            continue;
        }
        let workflow = match &button.workflow {
            Some(reference) => match load_workflow(connection, &reference.id) {
                Ok(workflow) => Some(workflow),
                Err(_) => continue,
            },
            None => None,
        };
        let identity = match derive_revision(&button, workflow.as_ref()) {
            Ok(identity) => identity,
            Err(_) => continue,
        };
        let capabilities = match derive_for_subject(&button, workflow.as_ref()) {
            Ok(capabilities) => capabilities,
            Err(_) => continue,
        };
        if !capabilities.contains(&Capability::HotkeyGlobal) {
            continue;
        }
        let Some(grant) = exact_active_grant(&grants, &identity, &capabilities) else {
            continue;
        };
        let normalized_hotkeys = executable_hotkeys(&button)?
            .into_iter()
            .map(|hotkey| normalize_runtime_hotkey(&hotkey))
            .collect::<NativeResult<Vec<_>>>()?;
        if !normalized_hotkeys.is_empty() {
            candidates.push(AuthorizedHotkeyCandidate {
                verified: VerifiedAuthorization {
                    button,
                    identity,
                    capabilities,
                    grant,
                },
                normalized_hotkeys,
            });
        }
    }
    candidates.sort_by(|left, right| left.verified.button.id.cmp(&right.verified.button.id));
    Ok(candidates)
}

pub fn authorized_hotkey_candidates(
    app: &tauri::AppHandle,
) -> NativeResult<Vec<AuthorizedHotkeyCandidate>> {
    let connection = open_read_only(app)?;
    let transaction = connection
        .unchecked_transaction()
        .map_err(|_| NativeAuthError::platform_failure())?;
    verify_schema(&transaction)?;
    let candidates = authorized_hotkey_candidates_from_connection(&transaction)?;
    transaction
        .commit()
        .map_err(|_| NativeAuthError::platform_failure())?;
    Ok(candidates)
}

pub fn authorized_global_hotkey_plan(
    app: &tauri::AppHandle,
) -> NativeResult<AuthorizedGlobalHotkeyPlan> {
    let candidates = authorized_hotkey_candidates(app)?;
    let mut hotkeys = BTreeSet::new();
    let mut approval_metadata_by_hotkey = BTreeMap::<String, BTreeSet<String>>::new();
    let mut authority_fingerprint = BTreeSet::new();
    for candidate in &candidates {
        for hotkey in &candidate.normalized_hotkeys {
            let same_hotkey = candidates
                .iter()
                .filter(|other| other.normalized_hotkeys.contains(hotkey))
                .collect::<Vec<_>>();
            let global_count = same_hotkey
                .iter()
                .filter(|other| is_contextual(&other.verified.button) == Ok(false))
                .count();
            let duplicate_context = same_hotkey.iter().enumerate().any(|(index, left)| {
                same_hotkey.iter().skip(index + 1).any(|right| {
                    left.verified.button.context == right.verified.button.context
                        && is_contextual(&left.verified.button) == Ok(true)
                })
            });
            if global_count > 1 || duplicate_context {
                return Err(NativeAuthError::new(
                    NativeErrorCode::HotkeyRegistrationAmbiguous,
                    "An OS-global hotkey has more than one equally valid target.",
                ));
            }
            hotkeys.insert(hotkey.clone());
        }
        let approval_metadata = format!(
            "{} ({}…)",
            candidate.verified.identity.display_name,
            &candidate.verified.identity.revision_hash
                [..16.min(candidate.verified.identity.revision_hash.len())]
        );
        for hotkey in &candidate.normalized_hotkeys {
            approval_metadata_by_hotkey
                .entry(hotkey.clone())
                .or_default()
                .insert(approval_metadata.clone());
        }
        authority_fingerprint.insert(format!(
            "{}|{}|{}|{}|{}",
            candidate.verified.button.id,
            candidate.verified.identity.subject_id,
            candidate.verified.identity.revision_hash,
            candidate.verified.grant.id,
            candidate.normalized_hotkeys.join(",")
        ));
    }
    Ok(AuthorizedGlobalHotkeyPlan {
        hotkeys: hotkeys.into_iter().collect(),
        approval_metadata_by_hotkey: approval_metadata_by_hotkey
            .into_iter()
            .map(|(hotkey, metadata)| (hotkey, metadata.into_iter().collect()))
            .collect(),
        authority_fingerprint: authority_fingerprint.into_iter().collect(),
    })
}

pub fn resolve_authorized_hotkey_trigger(
    app: &tauri::AppHandle,
    combination: &str,
) -> NativeResult<ResolvedHotkeyTrigger> {
    let candidates = authorized_hotkey_candidates(app)?
        .into_iter()
        .collect::<Vec<_>>();
    resolve_authorized_hotkey_trigger_from_candidates(
        candidates,
        combination,
        &capture_active_context_snapshot(),
    )
}

fn resolve_authorized_hotkey_trigger_from_candidates(
    candidates: Vec<AuthorizedHotkeyCandidate>,
    combination: &str,
    active_context: &crate::native_auth::context::ActiveWindowSnapshot,
) -> NativeResult<ResolvedHotkeyTrigger> {
    let normalized = normalize_runtime_hotkey(combination)?;
    let candidates = candidates
        .into_iter()
        .filter(|candidate| candidate.normalized_hotkeys.contains(&normalized))
        .collect::<Vec<_>>();

    let mut contextual = Vec::new();
    let mut global = Vec::new();
    for candidate in candidates {
        if is_contextual(&candidate.verified.button)? {
            if button_matches_context_snapshot(&candidate.verified.button, active_context)? {
                contextual.push(candidate);
            }
        } else {
            global.push(candidate);
        }
    }

    let selected = choose_trigger_candidate(contextual, global)?;

    Ok(ResolvedHotkeyTrigger {
        button_id: selected.verified.button.id,
        subject_type: selected.verified.identity.subject_type,
        subject_id: selected.verified.identity.subject_id,
        revision_hash: selected.verified.identity.revision_hash,
        grant_id: selected.verified.grant.id,
        capabilities: selected.verified.capabilities,
    })
}

fn choose_trigger_candidate<T>(mut contextual: Vec<T>, mut global: Vec<T>) -> NativeResult<T> {
    if contextual.len() == 1 {
        Ok(contextual.pop().expect("one contextual candidate"))
    } else if contextual.len() > 1 {
        Err(NativeAuthError::new(
            NativeErrorCode::AmbiguousTrigger,
            "More than one approved button matches this trigger.",
        ))
    } else if global.len() == 1 {
        Ok(global.pop().expect("one global candidate"))
    } else if global.len() > 1 {
        Err(NativeAuthError::new(
            NativeErrorCode::AmbiguousTrigger,
            "More than one approved button matches this trigger.",
        ))
    } else {
        Err(NativeAuthError::new(
            NativeErrorCode::ContextMismatch,
            "No approved button matches the current context.",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_auth::context::active_context_snapshot_for_test;
    use serde_json::json;

    #[test]
    fn rejects_duplicate_or_noncanonical_grant_capabilities() {
        let grant = WorkflowCapabilityGrant {
            schema_version: 1,
            id: "grant".to_string(),
            subject_type: SubjectType::ButtonActions,
            subject_id: "button".to_string(),
            revision_hash: format!("wb1:{}", "a".repeat(64)),
            capabilities: vec![Capability::MouseInput, Capability::KeyboardInput],
            approved_at: "2026-07-24T00:00:00.000Z".to_string(),
            source: "local-user".to_string(),
            revoked_at: None,
        };

        assert_eq!(
            validate_grant(&grant).expect_err("noncanonical grant").code,
            NativeErrorCode::GrantMalformed
        );
    }

    fn authorization_fixture() -> (
        ButtonModel,
        WorkflowCapabilityGrant,
        AuthorizationExpectation,
    ) {
        let button = ButtonModel {
            id: "button".into(),
            title: "Button".into(),
            triggers: vec![],
            context: Some(json!({"type":"global"})),
            workflow: None,
            actions: Some(vec![json!({"type":"keystrokes","sequence":"hello"})]),
            is_enabled: Some(true),
        };
        let identity = derive_revision(&button, None).unwrap();
        let capabilities = derive_for_subject(&button, None).unwrap();
        let grant = WorkflowCapabilityGrant {
            schema_version: 1,
            id: "grant".into(),
            subject_type: identity.subject_type,
            subject_id: identity.subject_id.clone(),
            revision_hash: identity.revision_hash.clone(),
            capabilities: capabilities.clone(),
            approved_at: "2026-07-24T00:00:00.000Z".into(),
            source: "local-user".into(),
            revoked_at: None,
        };
        let expectation = AuthorizationExpectation {
            expected_button_id: button.id.clone(),
            subject_type: identity.subject_type,
            subject_id: identity.subject_id,
            expected_revision_hash: identity.revision_hash,
            expected_grant_id: grant.id.clone(),
            expected_capabilities: capabilities,
        };
        (button, grant, expectation)
    }

    #[test]
    fn validates_exact_grant_and_denies_stale_revoked_or_wrong_scope() {
        let (button, grant, expectation) = authorization_fixture();
        candidate_authorization(
            button.clone(),
            None,
            std::slice::from_ref(&grant),
            &expectation,
        )
        .expect("exact grant");

        let mut stale = grant.clone();
        stale.revision_hash = format!("wb1:{}", "b".repeat(64));
        assert_eq!(
            candidate_authorization(button.clone(), None, &[stale], &expectation)
                .unwrap_err()
                .code,
            NativeErrorCode::RevisionMismatch
        );

        let mut revoked = grant.clone();
        revoked.revoked_at = Some("2026-07-24T01:00:00.000Z".into());
        assert_eq!(
            candidate_authorization(button.clone(), None, &[revoked], &expectation)
                .unwrap_err()
                .code,
            NativeErrorCode::GrantRevoked
        );

        let mut under_scoped = grant.clone();
        under_scoped.capabilities.clear();
        assert_eq!(
            candidate_authorization(button.clone(), None, &[under_scoped], &expectation)
                .unwrap_err()
                .code,
            NativeErrorCode::CapabilityDenied
        );

        let mut over_scoped = grant;
        over_scoped.capabilities.push(Capability::MouseInput);
        assert_eq!(
            candidate_authorization(button, None, &[over_scoped], &expectation)
                .unwrap_err()
                .code,
            NativeErrorCode::CapabilityDenied
        );

        let (button, grant, mut wrong_button) = authorization_fixture();
        wrong_button.expected_button_id = "sibling-button".into();
        assert_eq!(
            candidate_authorization(button, None, &[grant], &wrong_button)
                .unwrap_err()
                .code,
            NativeErrorCode::SubjectNotFound
        );
    }

    #[test]
    fn hotkey_resolution_prefers_context_and_fails_closed_on_ties() {
        assert_eq!(
            choose_trigger_candidate(vec!["context"], vec!["global"]).unwrap(),
            "context"
        );
        assert_eq!(
            choose_trigger_candidate(Vec::<&str>::new(), vec!["global"]).unwrap(),
            "global"
        );
        assert_eq!(
            choose_trigger_candidate(vec!["one", "two"], vec!["global"])
                .unwrap_err()
                .code,
            NativeErrorCode::AmbiguousTrigger
        );
        assert_eq!(
            choose_trigger_candidate(Vec::<&str>::new(), vec!["one", "two"])
                .unwrap_err()
                .code,
            NativeErrorCode::AmbiguousTrigger
        );
        assert_eq!(
            choose_trigger_candidate(Vec::<&str>::new(), Vec::<&str>::new())
                .unwrap_err()
                .code,
            NativeErrorCode::ContextMismatch
        );
    }

    fn create_hotkey_db() -> Connection {
        let connection = Connection::open_in_memory().expect("in-memory authority db");
        connection
            .execute_batch(
                "
                CREATE TABLE settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT,
                    integrity_checksum TEXT
                );
                CREATE TABLE wb_buttons (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    triggers_json TEXT,
                    context_json TEXT,
                    workflow_id TEXT,
                    actions_json TEXT,
                    is_enabled INTEGER NOT NULL
                );
                CREATE TABLE wb_workflows (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    workflow_json TEXT NOT NULL
                );
                ",
            )
            .expect("authority schema");
        connection
    }

    fn insert_hotkey_button(
        connection: &Connection,
        id: &str,
        context: serde_json::Value,
        grant_id: &str,
        grants: &mut Vec<serde_json::Value>,
    ) {
        let button = ButtonModel {
            id: id.to_string(),
            title: id.to_string(),
            triggers: vec![json!({"type":"hotkey","hotkey":"CTRL+ALT+F23"})],
            context: Some(context.clone()),
            workflow: None,
            actions: Some(vec![json!({"type":"delay","ms":25})]),
            is_enabled: Some(true),
        };
        let identity = derive_revision(&button, None).expect("revision");
        let capabilities = derive_for_subject(&button, None).expect("capabilities");
        connection
            .execute(
                "INSERT INTO wb_buttons (
                    id, title, triggers_json, context_json, workflow_id, actions_json, is_enabled
                 ) VALUES (?, ?, ?, ?, NULL, ?, 1)",
                rusqlite::params![
                    id,
                    id,
                    serde_json::to_string(&button.triggers).unwrap(),
                    serde_json::to_string(&context).unwrap(),
                    serde_json::to_string(button.actions.as_ref().unwrap()).unwrap(),
                ],
            )
            .expect("insert button");
        grants.push(json!({
            "schemaVersion": 1,
            "id": grant_id,
            "subjectType": identity.subject_type,
            "subjectId": identity.subject_id,
            "revisionHash": identity.revision_hash,
            "capabilities": capabilities,
            "approvedAt": "2026-07-25T00:00:00.000Z",
            "source": "local-user"
        }));
    }

    fn write_hotkey_grants(connection: &Connection, grants: &[serde_json::Value]) {
        let envelope = json!({"schemaVersion":1,"grants":grants});
        connection
            .execute(
                "INSERT INTO settings (key, value_json, integrity_checksum)
                 VALUES (?, ?, NULL)",
                rusqlite::params![GRANTS_SETTING_KEY, envelope.to_string()],
            )
            .expect("insert grants");
    }

    #[test]
    fn db_backed_hotkey_resolution_binds_exact_button_and_context() {
        let connection = create_hotkey_db();
        let mut grants = Vec::new();
        insert_hotkey_button(
            &connection,
            "global-button",
            json!({"type":"global"}),
            "grant-global",
            &mut grants,
        );
        insert_hotkey_button(
            &connection,
            "context-button",
            json!({"type":"window","match":{"processName":"Code.exe","titleContains":"the project"}}),
            "grant-context",
            &mut grants,
        );
        write_hotkey_grants(&connection, &grants);
        let candidates =
            authorized_hotkey_candidates_from_connection(&connection).expect("candidates");

        let matching = active_context_snapshot_for_test(
            "code.EXE",
            Some(r"C:\Code.exe"),
            Some("the project — editor"),
            Some("EditorWindow"),
        );
        let selected = resolve_authorized_hotkey_trigger_from_candidates(
            candidates.clone(),
            " alt + ctrl + F23 ",
            &matching,
        )
        .expect("contextual selection");
        assert_eq!(selected.button_id, "context-button");
        assert_eq!(selected.grant_id, "grant-context");

        let nonmatching = active_context_snapshot_for_test(
            "notepad.exe",
            Some(r"C:\Windows\notepad.exe"),
            Some("Untitled"),
            Some("Notepad"),
        );
        let fallback = resolve_authorized_hotkey_trigger_from_candidates(
            candidates,
            "CTRL+ALT+F23",
            &nonmatching,
        )
        .expect("global fallback");
        assert_eq!(fallback.button_id, "global-button");
        assert_eq!(fallback.grant_id, "grant-global");
    }

    #[test]
    fn db_backed_hotkey_resolution_denies_equal_contextual_matches() {
        let connection = create_hotkey_db();
        let mut grants = Vec::new();
        let context = json!({
            "type":"app",
            "match":{"processName":"Code.exe"}
        });
        insert_hotkey_button(
            &connection,
            "context-a",
            context.clone(),
            "grant-a",
            &mut grants,
        );
        insert_hotkey_button(&connection, "context-b", context, "grant-b", &mut grants);
        write_hotkey_grants(&connection, &grants);
        let candidates =
            authorized_hotkey_candidates_from_connection(&connection).expect("candidates");
        let matching =
            active_context_snapshot_for_test("Code.exe", None, Some("Editor"), Some("Window"));

        assert_eq!(
            resolve_authorized_hotkey_trigger_from_candidates(
                candidates,
                "CTRL+ALT+F23",
                &matching,
            )
            .expect_err("ambiguous contextual trigger")
            .code,
            NativeErrorCode::AmbiguousTrigger
        );
    }

    #[test]
    fn forged_grant_checksum_cannot_produce_hotkey_registration_authority() {
        let connection = create_hotkey_db();
        let mut grants = Vec::new();
        insert_hotkey_button(
            &connection,
            "forged-button",
            json!({"type":"global"}),
            "forged-grant",
            &mut grants,
        );
        write_hotkey_grants(&connection, &grants);
        connection
            .execute(
                "UPDATE settings SET integrity_checksum = ? WHERE key = ?",
                rusqlite::params!["0".repeat(64), GRANTS_SETTING_KEY],
            )
            .expect("forge checksum");

        assert_eq!(
            authorized_hotkey_candidates_from_connection(&connection)
                .expect_err("forged checksum")
                .code,
            NativeErrorCode::GrantMalformed
        );
    }
}
