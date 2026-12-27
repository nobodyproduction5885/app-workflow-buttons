use rusqlite::{
    params, params_from_iter, Connection, OpenFlags, OptionalExtension, Transaction,
    TransactionBehavior,
};
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::time::Duration;

const COLLECTION_ID: &str = "wb-acceptance-windows-smoke-v1";
const WORKFLOW_IDS: [&str; 4] = [
    "wb-acceptance-notepad-v1",
    "wb-acceptance-image-success-v1",
    "wb-acceptance-image-not-found-v1",
    "wb-acceptance-notepad-control-v1",
];
const BUTTON_IDS: [&str; 4] = [
    "wb-acceptance-notepad-button-v1",
    "wb-acceptance-image-success-button-v1",
    "wb-acceptance-image-not-found-button-v1",
    "wb-acceptance-notepad-control-button-v1",
];
const GRANTS_SETTING_KEY: &str = "workflow-buttons:v1:capability-grants";
const EXECUTIONS_SETTING_KEY: &str = "workflow-buttons:v1:executions";
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowsSmokeResetResult {
    collection_removed: bool,
    workflows_removed: usize,
    buttons_removed: usize,
    grants_removed: usize,
    executions_removed: usize,
    jobs_removed: usize,
    job_logs_removed: usize,
    runs_removed: usize,
    run_logs_removed: usize,
    hotkey_sync_required: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResetDiagnostic {
    root_cause_class: &'static str,
    operation: &'static str,
    rollback_succeeded: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowsSmokeResetCommandError {
    error_class: &'static str,
    code: &'static str,
    stage: &'static str,
    committed: bool,
    diagnostic: ResetDiagnostic,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FailurePoint {
    BeforeFirstJobLog,
    AfterSomeJobLogs,
    BeforeFirstJob,
    AfterSomeJobs,
    BeforeCommit,
}

#[derive(Clone, Copy, Debug)]
struct InternalFailure {
    code: &'static str,
    stage: &'static str,
    root_cause_class: &'static str,
    operation: &'static str,
}

type InternalResult<T> = std::result::Result<T, InternalFailure>;

fn preflight_failure() -> InternalFailure {
    InternalFailure {
        code: "FIXTURE_RESET_PREFLIGHT_FAILED",
        stage: "preflight",
        root_cause_class: "NATIVE_TRANSACTION_PREFLIGHT_FAILURE",
        operation: "preflight",
    }
}

fn persistence_failure(stage: &'static str, operation: &'static str) -> InternalFailure {
    InternalFailure {
        code: "FIXTURE_RESET_TRANSACTION_FAILED",
        stage,
        root_cause_class: "NATIVE_TRANSACTION_PERSISTENCE_FAILURE",
        operation,
    }
}

fn commit_failure() -> InternalFailure {
    InternalFailure {
        code: "FIXTURE_RESET_TRANSACTION_FAILED",
        stage: "before_commit",
        root_cause_class: "NATIVE_TRANSACTION_COMMIT_FAILURE",
        operation: "commit",
    }
}

fn command_error(
    failure: InternalFailure,
    rollback_succeeded: Option<bool>,
) -> WindowsSmokeResetCommandError {
    WindowsSmokeResetCommandError {
        error_class: "WindowsSmokeFixtureResetError",
        code: failure.code,
        stage: failure.stage,
        committed: false,
        diagnostic: ResetDiagnostic {
            root_cause_class: failure.root_cause_class,
            operation: failure.operation,
            rollback_succeeded,
        },
    }
}

fn db_path(app: &tauri::AppHandle) -> std::result::Result<PathBuf, WindowsSmokeResetCommandError> {
    Ok(crate::storage_runtime::database_path(app))
}

fn placeholders(count: usize) -> String {
    std::iter::repeat_n("?", count)
        .collect::<Vec<_>>()
        .join(", ")
}

fn sha256_hex(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn expected_button_for_workflow(workflow_id: &str) -> Option<&'static str> {
    WORKFLOW_IDS
        .iter()
        .position(|candidate| *candidate == workflow_id)
        .map(|index| BUTTON_IDS[index])
}

fn parse_object(raw: Option<&str>) -> Map<String, Value> {
    raw.and_then(|value| serde_json::from_str::<Value>(value).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default()
}

fn maybe_fail(
    configured: Option<FailurePoint>,
    current: FailurePoint,
    stage: &'static str,
    operation: &'static str,
) -> InternalResult<()> {
    if configured == Some(current) {
        Err(persistence_failure(stage, operation))
    } else {
        Ok(())
    }
}

fn verify_setting_checksum(raw: &str, checksum: Option<&str>) -> InternalResult<()> {
    if checksum.is_some_and(|expected| sha256_hex(raw) != expected) {
        Err(preflight_failure())
    } else {
        Ok(())
    }
}

fn load_setting(
    transaction: &Transaction<'_>,
    key: &str,
) -> InternalResult<Option<(String, Option<String>)>> {
    transaction
        .query_row(
            "SELECT value_json, integrity_checksum FROM settings WHERE key = ? LIMIT 1",
            [key],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .optional()
        .map_err(|_| preflight_failure())
}

fn update_setting(transaction: &Transaction<'_>, key: &str, raw: &str) -> InternalResult<()> {
    let affected = transaction
        .execute(
            "UPDATE settings
             SET value_json = ?, integrity_checksum = ?, updated_at = CURRENT_TIMESTAMP
             WHERE key = ?",
            params![raw, sha256_hex(raw), key],
        )
        .map_err(|_| persistence_failure("after_execution_deletion", "fixture-record-delete"))?;
    if affected != 1 {
        return Err(persistence_failure(
            "after_execution_deletion",
            "fixture-record-delete",
        ));
    }
    Ok(())
}

struct FilteredSetting {
    updated_raw: Option<String>,
    removed: usize,
    fixture_execution_ids: BTreeSet<String>,
}

fn filter_grants(transaction: &Transaction<'_>) -> InternalResult<FilteredSetting> {
    let Some((raw, checksum)) = load_setting(transaction, GRANTS_SETTING_KEY)? else {
        return Ok(FilteredSetting {
            updated_raw: None,
            removed: 0,
            fixture_execution_ids: BTreeSet::new(),
        });
    };
    verify_setting_checksum(&raw, checksum.as_deref())?;
    let mut value = serde_json::from_str::<Value>(&raw).map_err(|_| preflight_failure())?;
    let grants = value
        .as_object_mut()
        .and_then(|object| object.get_mut("grants"))
        .and_then(Value::as_array_mut)
        .ok_or_else(preflight_failure)?;
    let before = grants.len();
    grants.retain(|grant| {
        let subject_id = grant
            .as_object()
            .and_then(|object| object.get("subjectId"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        !WORKFLOW_IDS.contains(&subject_id) && !BUTTON_IDS.contains(&subject_id)
    });
    let removed = before - grants.len();
    let updated_raw = if removed == 0 {
        None
    } else {
        Some(serde_json::to_string(&value).map_err(|_| preflight_failure())?)
    };
    Ok(FilteredSetting {
        updated_raw,
        removed,
        fixture_execution_ids: BTreeSet::new(),
    })
}

fn filter_executions(transaction: &Transaction<'_>) -> InternalResult<FilteredSetting> {
    let Some((raw, checksum)) = load_setting(transaction, EXECUTIONS_SETTING_KEY)? else {
        return Ok(FilteredSetting {
            updated_raw: None,
            removed: 0,
            fixture_execution_ids: BTreeSet::new(),
        });
    };
    verify_setting_checksum(&raw, checksum.as_deref())?;
    let outer = serde_json::from_str::<Value>(&raw).map_err(|_| preflight_failure())?;
    let (mut executions, nested_string) = match outer {
        Value::Array(values) => (values, false),
        Value::String(value) => (
            serde_json::from_str::<Vec<Value>>(&value).map_err(|_| preflight_failure())?,
            true,
        ),
        _ => return Err(preflight_failure()),
    };
    let mut fixture_execution_ids = BTreeSet::new();
    let before = executions.len();
    executions.retain(|execution| {
        let Some(object) = execution.as_object() else {
            return true;
        };
        let workflow_id = object
            .get("workflowId")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !WORKFLOW_IDS.contains(&workflow_id) {
            return true;
        }
        if let Some(instance_id) = object.get("instanceId").and_then(Value::as_str) {
            fixture_execution_ids.insert(instance_id.to_string());
        }
        false
    });
    let removed = before - executions.len();
    let updated_raw = if removed == 0 {
        None
    } else if nested_string {
        let inner = serde_json::to_string(&executions).map_err(|_| preflight_failure())?;
        Some(serde_json::to_string(&inner).map_err(|_| preflight_failure())?)
    } else {
        Some(serde_json::to_string(&executions).map_err(|_| preflight_failure())?)
    };
    Ok(FilteredSetting {
        updated_raw,
        removed,
        fixture_execution_ids,
    })
}

#[derive(Clone)]
struct WorkflowRow {
    id: String,
    collection_id: Option<String>,
}

#[derive(Clone)]
struct ButtonRow {
    id: String,
    collection_id: Option<String>,
    workflow_id: Option<String>,
    hotkey: Option<String>,
}

#[derive(Clone)]
struct JobRow {
    id: String,
    workflow_id: String,
    button_id: String,
}

#[derive(Clone)]
struct JobLogRow {
    id: String,
    job_id: String,
}

#[derive(Clone)]
struct RunRow {
    id: String,
}

fn query_workflows(transaction: &Transaction<'_>) -> InternalResult<Vec<WorkflowRow>> {
    let sql = format!(
        "SELECT id, collection_id FROM wb_workflows WHERE id IN ({}) ORDER BY id",
        placeholders(WORKFLOW_IDS.len())
    );
    let mut statement = transaction.prepare(&sql).map_err(|_| preflight_failure())?;
    let rows = statement
        .query_map(params_from_iter(WORKFLOW_IDS), |row| {
            Ok(WorkflowRow {
                id: row.get(0)?,
                collection_id: row.get(1)?,
            })
        })
        .map_err(|_| preflight_failure())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| preflight_failure())
}

fn query_buttons(transaction: &Transaction<'_>) -> InternalResult<Vec<ButtonRow>> {
    let sql = format!(
        "SELECT id, collection_id, workflow_id, hotkey
         FROM wb_buttons WHERE id IN ({}) ORDER BY id",
        placeholders(BUTTON_IDS.len())
    );
    let mut statement = transaction.prepare(&sql).map_err(|_| preflight_failure())?;
    let rows = statement
        .query_map(params_from_iter(BUTTON_IDS), |row| {
            Ok(ButtonRow {
                id: row.get(0)?,
                collection_id: row.get(1)?,
                workflow_id: row.get(2)?,
                hotkey: row.get(3)?,
            })
        })
        .map_err(|_| preflight_failure())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| preflight_failure())
}

fn query_ids(
    transaction: &Transaction<'_>,
    sql: &str,
    values: &[String],
) -> InternalResult<Vec<String>> {
    let mut statement = transaction.prepare(sql).map_err(|_| preflight_failure())?;
    let rows = statement
        .query_map(params_from_iter(values), |row| row.get::<_, String>(0))
        .map_err(|_| preflight_failure())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| preflight_failure())
}

fn delete_exact_id(
    transaction: &Transaction<'_>,
    sql: &str,
    id: &str,
    stage: &'static str,
    operation: &'static str,
) -> InternalResult<()> {
    let affected = transaction
        .execute(sql, [id])
        .map_err(|_| persistence_failure(stage, operation))?;
    if affected != 1 {
        return Err(persistence_failure(stage, operation));
    }
    Ok(())
}

fn reset_in_transaction(
    transaction: &Transaction<'_>,
    failure_point: Option<FailurePoint>,
) -> InternalResult<WindowsSmokeResetResult> {
    let foreign_keys_enabled: i64 = transaction
        .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
        .map_err(|_| preflight_failure())?;
    let deferred_foreign_keys: i64 = transaction
        .query_row("PRAGMA defer_foreign_keys", [], |row| row.get(0))
        .map_err(|_| preflight_failure())?;
    if foreign_keys_enabled != 1 || deferred_foreign_keys != 0 {
        return Err(preflight_failure());
    }
    let initial_fk_violation = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|_| preflight_failure())?;
    if initial_fk_violation != 0 {
        return Err(preflight_failure());
    }

    let collection_present: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM wb_collections WHERE id = ?)",
            [COLLECTION_ID],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|_| preflight_failure())?
        == 1;
    let workflows = query_workflows(transaction)?;
    let buttons = query_buttons(transaction)?;
    let workflow_set = WORKFLOW_IDS.iter().copied().collect::<HashSet<_>>();
    let button_set = BUTTON_IDS.iter().copied().collect::<HashSet<_>>();

    if workflows.iter().any(|row| {
        !workflow_set.contains(row.id.as_str())
            || row
                .collection_id
                .as_deref()
                .is_some_and(|value| value != COLLECTION_ID)
    }) {
        return Err(preflight_failure());
    }
    if buttons.iter().any(|row| {
        if !button_set.contains(row.id.as_str())
            || row
                .collection_id
                .as_deref()
                .is_some_and(|value| value != COLLECTION_ID)
        {
            return true;
        }
        match row.workflow_id.as_deref() {
            None => false,
            Some(workflow_id) => {
                !workflow_set.contains(workflow_id)
                    || expected_button_for_workflow(workflow_id) != Some(row.id.as_str())
            }
        }
    }) {
        return Err(preflight_failure());
    }

    let collection_workflows = query_ids(
        transaction,
        "SELECT id FROM wb_workflows WHERE collection_id = ?",
        &[COLLECTION_ID.to_string()],
    )?;
    let collection_buttons = query_ids(
        transaction,
        "SELECT id FROM wb_buttons WHERE collection_id = ?",
        &[COLLECTION_ID.to_string()],
    )?;
    let has_unrelated_collection_children = collection_workflows
        .iter()
        .any(|id| !workflow_set.contains(id.as_str()))
        || collection_buttons
            .iter()
            .any(|id| !button_set.contains(id.as_str()));
    let collection_removed = collection_present && !has_unrelated_collection_children;
    let hotkey_sync_required = buttons
        .iter()
        .any(|row| row.hotkey.as_ref().is_some_and(|value| !value.is_empty()));

    let grants = filter_grants(transaction)?;
    let executions = filter_executions(transaction)?;

    let mut job_statement = transaction
        .prepare("SELECT id, type, metadata_json FROM jobs ORDER BY id")
        .map_err(|_| preflight_failure())?;
    let all_jobs = job_statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|_| preflight_failure())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| preflight_failure())?;
    let mut jobs = Vec::new();
    for (id, job_type, metadata_json) in all_jobs {
        let metadata = parse_object(metadata_json.as_deref());
        let workflow_id = metadata
            .get("workflowId")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let button_id = metadata
            .get("buttonId")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let has_workflow = workflow_set.contains(workflow_id);
        let has_button = button_set.contains(button_id);
        if !has_workflow && !has_button {
            if executions.fixture_execution_ids.contains(&id) {
                return Err(preflight_failure());
            }
            continue;
        }
        if job_type != "workflow"
            || !has_workflow
            || !has_button
            || expected_button_for_workflow(workflow_id) != Some(button_id)
        {
            return Err(preflight_failure());
        }
        jobs.push(JobRow {
            id,
            workflow_id: workflow_id.to_string(),
            button_id: button_id.to_string(),
        });
    }
    let job_ids = jobs.iter().map(|row| row.id.clone()).collect::<Vec<_>>();
    let job_id_set = job_ids.iter().cloned().collect::<HashSet<_>>();
    let fixture_job_identity_by_id = jobs
        .iter()
        .map(|row| {
            (
                row.id.as_str(),
                (row.workflow_id.as_str(), row.button_id.as_str()),
            )
        })
        .collect::<HashMap<_, _>>();

    let job_logs = if job_ids.is_empty() {
        Vec::new()
    } else {
        let sql = format!(
            "SELECT id, job_id FROM job_logs WHERE job_id IN ({}) ORDER BY id",
            placeholders(job_ids.len())
        );
        let mut statement = transaction.prepare(&sql).map_err(|_| preflight_failure())?;
        let rows = statement
            .query_map(params_from_iter(&job_ids), |row| {
                Ok(JobLogRow {
                    id: row.get(0)?,
                    job_id: row.get(1)?,
                })
            })
            .map_err(|_| preflight_failure())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| preflight_failure())?;
        rows
    };
    if job_logs.iter().any(|row| !job_id_set.contains(&row.job_id)) {
        return Err(preflight_failure());
    }
    // The job query has already verified every fixture workflow/button pair.
    // Acceptance may create any bounded number of owned attempts, so do not
    // turn a historical residual-count fixture into a deletion precondition.

    if !job_ids.is_empty() {
        let sql = format!(
            "SELECT COUNT(*) FROM agent_runs WHERE job_id IN ({})",
            placeholders(job_ids.len())
        );
        let agent_run_count: i64 = transaction
            .query_row(&sql, params_from_iter(&job_ids), |row| row.get(0))
            .map_err(|_| preflight_failure())?;
        if agent_run_count != 0 {
            return Err(preflight_failure());
        }
    }

    let mut run_statement = transaction
        .prepare("SELECT id, workflow_id, button_id, job_id FROM wb_runs ORDER BY id")
        .map_err(|_| preflight_failure())?;
    let run_rows = run_statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|_| preflight_failure())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| preflight_failure())?;
    let mut runs = Vec::new();
    for (id, workflow_id, button_id, job_id) in run_rows {
        let has_fixture_workflow = workflow_id
            .as_deref()
            .is_some_and(|value| workflow_set.contains(value));
        let has_fixture_button = button_id
            .as_deref()
            .is_some_and(|value| button_set.contains(value));
        let fixture_job_identity = job_id
            .as_deref()
            .and_then(|value| fixture_job_identity_by_id.get(value));

        if !has_fixture_workflow && !has_fixture_button && fixture_job_identity.is_none() {
            continue;
        }

        // These references are independently nullable because their foreign
        // keys use ON DELETE SET NULL. Preserve those supported residual
        // shapes, but fail closed if any remaining identity is unrelated or
        // contradicts the exact fixture workflow/button/job tuple.
        if workflow_id
            .as_deref()
            .is_some_and(|_| !has_fixture_workflow)
            || button_id.as_deref().is_some_and(|_| !has_fixture_button)
            || job_id
                .as_deref()
                .is_some_and(|_| fixture_job_identity.is_none())
        {
            return Err(preflight_failure());
        }
        if let (Some(workflow_id), Some(button_id)) = (workflow_id.as_deref(), button_id.as_deref())
        {
            if expected_button_for_workflow(workflow_id) != Some(button_id) {
                return Err(preflight_failure());
            }
        }
        if let Some((job_workflow_id, job_button_id)) = fixture_job_identity {
            if workflow_id
                .as_deref()
                .is_some_and(|value| value != *job_workflow_id)
                || button_id
                    .as_deref()
                    .is_some_and(|value| value != *job_button_id)
            {
                return Err(preflight_failure());
            }
        }
        runs.push(RunRow { id });
    }
    let run_ids = runs.iter().map(|row| row.id.clone()).collect::<Vec<_>>();
    let run_log_ids = if run_ids.is_empty() {
        Vec::new()
    } else {
        query_ids(
            transaction,
            &format!(
                "SELECT id FROM wb_run_logs WHERE run_id IN ({}) ORDER BY id",
                placeholders(run_ids.len())
            ),
            &run_ids,
        )?
    };

    if !job_logs.is_empty() {
        maybe_fail(
            failure_point,
            FailurePoint::BeforeFirstJobLog,
            "before_first_job_log_deletion",
            "dependent-log-delete",
        )?;
        for (index, row) in job_logs.iter().enumerate() {
            delete_exact_id(
                transaction,
                "DELETE FROM job_logs WHERE id = ?",
                &row.id,
                if index == 0 {
                    "before_first_job_log_deletion"
                } else {
                    "after_some_job_logs"
                },
                "dependent-log-delete",
            )?;
            if index == 0 && job_logs.len() > 1 {
                maybe_fail(
                    failure_point,
                    FailurePoint::AfterSomeJobLogs,
                    "after_some_job_logs",
                    "dependent-log-delete",
                )?;
            }
        }
    }
    if !jobs.is_empty() {
        maybe_fail(
            failure_point,
            FailurePoint::BeforeFirstJob,
            "before_first_job_deletion",
            "parent-job-delete",
        )?;
        for (index, row) in jobs.iter().enumerate() {
            delete_exact_id(
                transaction,
                "DELETE FROM jobs WHERE id = ?",
                &row.id,
                if index == 0 {
                    "before_first_job_deletion"
                } else {
                    "after_some_jobs"
                },
                "parent-job-delete",
            )?;
            if index == 0 && jobs.len() > 1 {
                maybe_fail(
                    failure_point,
                    FailurePoint::AfterSomeJobs,
                    "after_some_jobs",
                    "parent-job-delete",
                )?;
            }
        }
    }

    for id in &run_log_ids {
        delete_exact_id(
            transaction,
            "DELETE FROM wb_run_logs WHERE id = ?",
            id,
            "after_execution_deletion",
            "fixture-record-delete",
        )?;
    }
    for id in &run_ids {
        delete_exact_id(
            transaction,
            "DELETE FROM wb_runs WHERE id = ?",
            id,
            "after_execution_deletion",
            "fixture-record-delete",
        )?;
    }
    if let Some(raw) = &executions.updated_raw {
        update_setting(transaction, EXECUTIONS_SETTING_KEY, raw)?;
    }
    if let Some(raw) = &grants.updated_raw {
        update_setting(transaction, GRANTS_SETTING_KEY, raw)?;
    }

    for row in &buttons {
        delete_exact_id(
            transaction,
            "DELETE FROM wb_buttons WHERE id = ?",
            &row.id,
            "after_button_deletion",
            "fixture-record-delete",
        )?;
    }
    for row in &workflows {
        transaction
            .execute(
                "DELETE FROM wb_workflow_ops WHERE workflow_id = ?",
                [&row.id],
            )
            .map_err(|_| persistence_failure("after_workflow_deletion", "fixture-record-delete"))?;
        delete_exact_id(
            transaction,
            "DELETE FROM wb_workflows WHERE id = ?",
            &row.id,
            "after_workflow_deletion",
            "fixture-record-delete",
        )?;
    }
    if collection_removed {
        delete_exact_id(
            transaction,
            "DELETE FROM wb_collections WHERE id = ?",
            COLLECTION_ID,
            "after_collection_deletion",
            "fixture-record-delete",
        )?;
    }

    let stable_workflow_count: i64 = transaction
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM wb_workflows WHERE id IN ({})",
                placeholders(WORKFLOW_IDS.len())
            ),
            params_from_iter(WORKFLOW_IDS),
            |row| row.get(0),
        )
        .map_err(|_| persistence_failure("before_commit", "fixture-record-delete"))?;
    let stable_button_count: i64 = transaction
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM wb_buttons WHERE id IN ({})",
                placeholders(BUTTON_IDS.len())
            ),
            params_from_iter(BUTTON_IDS),
            |row| row.get(0),
        )
        .map_err(|_| persistence_failure("before_commit", "fixture-record-delete"))?;
    let remaining_jobs = if job_ids.is_empty() {
        0
    } else {
        transaction
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM jobs WHERE id IN ({})",
                    placeholders(job_ids.len())
                ),
                params_from_iter(&job_ids),
                |row| row.get::<_, i64>(0),
            )
            .map_err(|_| persistence_failure("before_commit", "fixture-record-delete"))?
    };
    let final_fk_violation = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|_| persistence_failure("before_commit", "fixture-record-delete"))?;
    if stable_workflow_count != 0
        || stable_button_count != 0
        || remaining_jobs != 0
        || final_fk_violation != 0
    {
        return Err(persistence_failure(
            "before_commit",
            "fixture-record-delete",
        ));
    }

    maybe_fail(
        failure_point,
        FailurePoint::BeforeCommit,
        "before_commit",
        "commit",
    )?;

    Ok(WindowsSmokeResetResult {
        collection_removed,
        workflows_removed: workflows.len(),
        buttons_removed: buttons.len(),
        grants_removed: grants.removed,
        executions_removed: executions.removed,
        jobs_removed: jobs.len(),
        job_logs_removed: job_logs.len(),
        runs_removed: runs.len(),
        run_logs_removed: run_log_ids.len(),
        hotkey_sync_required,
    })
}

fn reset_connection(
    connection: &mut Connection,
    failure_point: Option<FailurePoint>,
) -> std::result::Result<WindowsSmokeResetResult, WindowsSmokeResetCommandError> {
    connection
        .busy_timeout(BUSY_TIMEOUT)
        .map_err(|_| command_error(preflight_failure(), None))?;
    connection
        .pragma_update(None, "foreign_keys", true)
        .map_err(|_| command_error(preflight_failure(), None))?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| command_error(preflight_failure(), None))?;

    match reset_in_transaction(&transaction, failure_point) {
        Ok(result) => match transaction.commit() {
            Ok(()) => Ok(result),
            Err(_) => {
                let rollback_succeeded = if connection.is_autocommit() {
                    true
                } else {
                    connection.execute_batch("ROLLBACK").is_ok()
                };
                Err(command_error(commit_failure(), Some(rollback_succeeded)))
            }
        },
        Err(failure) => {
            let rollback_succeeded = transaction.rollback().is_ok();
            Err(command_error(failure, Some(rollback_succeeded)))
        }
    }
}

#[tauri::command]
pub(crate) async fn reset_windows_smoke_fixtures(
    app: tauri::AppHandle,
) -> std::result::Result<WindowsSmokeResetResult, WindowsSmokeResetCommandError> {
    let path = db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| command_error(preflight_failure(), None))?;
        reset_connection(&mut connection, None)
    })
    .await
    .map_err(|_| command_error(preflight_failure(), None))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    type RunIdentityCase<'a> = (&'a str, Option<&'a str>, Option<&'a str>, Option<&'a str>);

    const TEST_FIXTURE_JOB_COUNT: usize = 4;
    const TEST_FIXTURE_LOGS_PER_JOB: usize = 4;

    fn test_connection() -> Connection {
        let connection = Connection::open_in_memory().expect("in-memory db");
        connection
            .pragma_update(None, "foreign_keys", true)
            .expect("foreign keys");
        connection
            .execute_batch(
                "
                CREATE TABLE settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    integrity_checksum TEXT,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE wb_collections (id TEXT PRIMARY KEY);
                CREATE TABLE wb_workflows (
                    id TEXT PRIMARY KEY,
                    collection_id TEXT
                );
                CREATE TABLE wb_workflow_ops (
                    workflow_id TEXT NOT NULL,
                    op_id TEXT NOT NULL,
                    PRIMARY KEY (workflow_id, op_id),
                    FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE CASCADE
                );
                CREATE TABLE wb_buttons (
                    id TEXT PRIMARY KEY,
                    collection_id TEXT,
                    workflow_id TEXT,
                    hotkey TEXT,
                    FOREIGN KEY (collection_id) REFERENCES wb_collections(id) ON DELETE SET NULL,
                    FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE SET NULL
                );
                CREATE TABLE jobs (
                    id TEXT PRIMARY KEY,
                    type TEXT NOT NULL,
                    metadata_json TEXT
                );
                CREATE TABLE job_logs (
                    id TEXT PRIMARY KEY,
                    job_id TEXT NOT NULL,
                    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
                );
                CREATE TABLE agent_runs (
                    id TEXT PRIMARY KEY,
                    job_id TEXT,
                    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE SET NULL
                );
                CREATE TABLE wb_runs (
                    id TEXT PRIMARY KEY,
                    workflow_id TEXT,
                    button_id TEXT,
                    job_id TEXT,
                    FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE SET NULL,
                    FOREIGN KEY (button_id) REFERENCES wb_buttons(id) ON DELETE SET NULL,
                    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE SET NULL
                );
                CREATE TABLE wb_run_logs (
                    id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL,
                    FOREIGN KEY (run_id) REFERENCES wb_runs(id) ON DELETE CASCADE
                );
                ",
            )
            .expect("schema");
        seed_full_fixture(&connection);
        connection
    }

    fn store_setting(connection: &Connection, key: &str, value: Value) {
        let raw = serde_json::to_string(&value).expect("setting json");
        connection
            .execute(
                "INSERT INTO settings (key, value_json, integrity_checksum) VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET
                   value_json = excluded.value_json,
                   integrity_checksum = excluded.integrity_checksum",
                params![key, raw, sha256_hex(&raw)],
            )
            .expect("setting");
    }

    fn seed_full_fixture(connection: &Connection) {
        connection
            .execute(
                "INSERT INTO wb_collections (id) VALUES (?)",
                [COLLECTION_ID],
            )
            .expect("fixture collection");
        connection
            .execute(
                "INSERT INTO wb_collections (id) VALUES ('unrelated-collection')",
                [],
            )
            .expect("unrelated collection");
        for (index, workflow_id) in WORKFLOW_IDS.iter().enumerate() {
            connection
                .execute(
                    "INSERT INTO wb_workflows (id, collection_id) VALUES (?, ?)",
                    params![workflow_id, COLLECTION_ID],
                )
                .expect("workflow");
            connection
                .execute(
                    "INSERT INTO wb_workflow_ops (workflow_id, op_id) VALUES (?, ?)",
                    params![workflow_id, format!("fixture-op-{index}")],
                )
                .expect("workflow op");
            connection
                .execute(
                    "INSERT INTO wb_buttons (id, collection_id, workflow_id, hotkey)
                     VALUES (?, ?, ?, NULL)",
                    params![BUTTON_IDS[index], COLLECTION_ID, workflow_id],
                )
                .expect("button");
        }
        connection
            .execute(
                "INSERT INTO wb_workflows (id, collection_id)
                 VALUES ('unrelated-workflow', 'unrelated-collection')",
                [],
            )
            .expect("unrelated workflow");
        connection
            .execute(
                "INSERT INTO wb_buttons (id, collection_id, workflow_id, hotkey)
                 VALUES ('unrelated-button', 'unrelated-collection', 'unrelated-workflow', NULL)",
                [],
            )
            .expect("unrelated button");

        let grants = json!({
            "schemaVersion": 1,
            "grants": [
                {"subjectId": WORKFLOW_IDS[0]},
                {"subjectId": "unrelated-workflow"}
            ]
        });
        let executions = json!(serde_json::to_string(&json!([
            {"instanceId": "fixture-execution", "workflowId": WORKFLOW_IDS[0]},
            {"instanceId": "unrelated-execution", "workflowId": "unrelated-workflow"}
        ]))
        .expect("executions"));
        store_setting(connection, GRANTS_SETTING_KEY, grants);
        store_setting(connection, EXECUTIONS_SETTING_KEY, executions);

        for index in 0..TEST_FIXTURE_JOB_COUNT {
            let fixture_index = index.min(WORKFLOW_IDS.len() - 1);
            let job_id = format!("fixture-job-{index}");
            connection
                .execute(
                    "INSERT INTO jobs (id, type, metadata_json) VALUES (?, 'workflow', ?)",
                    params![
                        job_id,
                        json!({
                            "workflowId": WORKFLOW_IDS[fixture_index],
                            "buttonId": BUTTON_IDS[fixture_index]
                        })
                        .to_string()
                    ],
                )
                .expect("fixture job");
            for log_index in 0..TEST_FIXTURE_LOGS_PER_JOB {
                connection
                    .execute(
                        "INSERT INTO job_logs (id, job_id) VALUES (?, ?)",
                        params![format!("fixture-log-{index}-{log_index}"), job_id],
                    )
                    .expect("fixture log");
            }
        }
        connection
            .execute(
                "INSERT INTO jobs (id, type, metadata_json)
                 VALUES ('unrelated-job', 'workflow', ?)",
                [json!({
                    "workflowId": "unrelated-workflow",
                    "buttonId": "unrelated-button"
                })
                .to_string()],
            )
            .expect("unrelated job");
        connection
            .execute(
                "INSERT INTO job_logs (id, job_id)
                 VALUES ('unrelated-log', 'unrelated-job')",
                [],
            )
            .expect("unrelated log");
        connection
            .execute(
                "INSERT INTO wb_runs (id, workflow_id, button_id, job_id)
                 VALUES ('fixture-run', ?, ?, 'fixture-job-0')",
                params![WORKFLOW_IDS[0], BUTTON_IDS[0]],
            )
            .expect("fixture run");
        connection
            .execute(
                "INSERT INTO wb_runs (id, workflow_id, button_id, job_id)
                 VALUES ('unrelated-run', 'unrelated-workflow', 'unrelated-button', 'unrelated-job')",
                [],
            )
            .expect("unrelated run");
        connection
            .execute(
                "INSERT INTO wb_run_logs (id, run_id) VALUES ('fixture-run-log', 'fixture-run')",
                [],
            )
            .expect("fixture run log");
        connection
            .execute(
                "INSERT INTO wb_run_logs (id, run_id)
                 VALUES ('unrelated-run-log', 'unrelated-run')",
                [],
            )
            .expect("unrelated run log");
    }

    fn snapshot(connection: &Connection) -> String {
        let mut output = BTreeMap::<String, Vec<Vec<String>>>::new();
        for table in [
            "settings",
            "wb_collections",
            "wb_workflows",
            "wb_workflow_ops",
            "wb_buttons",
            "jobs",
            "job_logs",
            "agent_runs",
            "wb_runs",
            "wb_run_logs",
        ] {
            let mut statement = connection
                .prepare(&format!("SELECT * FROM {table} ORDER BY 1"))
                .expect("snapshot statement");
            let column_count = statement.column_count();
            let rows = statement
                .query_map([], |row| {
                    Ok((0..column_count)
                        .map(|index| {
                            row.get::<_, Option<String>>(index)
                                .ok()
                                .flatten()
                                .unwrap_or_else(|| "<null>".to_string())
                        })
                        .collect::<Vec<_>>())
                })
                .expect("snapshot rows")
                .collect::<rusqlite::Result<Vec<_>>>()
                .expect("snapshot values");
            output.insert(table.to_string(), rows);
        }
        serde_json::to_string(&output).expect("snapshot json")
    }

    fn update_fixture_run_identity(
        connection: &Connection,
        workflow_id: Option<&str>,
        button_id: Option<&str>,
        job_id: Option<&str>,
    ) {
        connection
            .execute(
                "UPDATE wb_runs
                 SET workflow_id = ?, button_id = ?, job_id = ?
                 WHERE id = 'fixture-run'",
                params![workflow_id, button_id, job_id],
            )
            .expect("fixture run identity");
    }

    fn assert_database_sound(connection: &Connection) {
        let integrity: String = connection
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .expect("integrity check");
        assert_eq!(integrity, "ok");
        let foreign_key_violations: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .expect("foreign key check");
        assert_eq!(foreign_key_violations, 0);

        let mut statement = connection
            .prepare(
                "SELECT value_json, integrity_checksum
                 FROM settings
                 WHERE key IN (?, ?)
                 ORDER BY key",
            )
            .expect("setting checksum statement");
        let rows = statement
            .query_map(params![EXECUTIONS_SETTING_KEY, GRANTS_SETTING_KEY], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .expect("setting checksum rows")
            .collect::<rusqlite::Result<Vec<_>>>()
            .expect("setting checksum values");
        assert_eq!(rows.len(), 2);
        for (raw, checksum) in rows {
            assert_eq!(checksum, Some(sha256_hex(&raw)));
        }
    }

    fn retain_only_residual_jobs_and_logs(connection: &Connection) {
        connection
            .execute(
                "DELETE FROM wb_buttons WHERE collection_id = ?",
                [COLLECTION_ID],
            )
            .expect("remove fixture buttons");
        connection
            .execute(
                "DELETE FROM wb_workflows WHERE collection_id = ?",
                [COLLECTION_ID],
            )
            .expect("remove fixture workflows");
        connection
            .execute("DELETE FROM wb_collections WHERE id = ?", [COLLECTION_ID])
            .expect("remove fixture collection");
        store_setting(
            connection,
            GRANTS_SETTING_KEY,
            json!({
                "schemaVersion": 1,
                "grants": [{"subjectId": "unrelated-workflow"}]
            }),
        );
        store_setting(
            connection,
            EXECUTIONS_SETTING_KEY,
            json!(serde_json::to_string(&json!([
                {"instanceId": "unrelated-execution", "workflowId": "unrelated-workflow"}
            ]))
            .expect("unrelated executions")),
        );
    }

    #[test]
    fn residual_fixture_jobs_and_logs_delete_atomically_and_idempotently() {
        let mut connection = test_connection();
        retain_only_residual_jobs_and_logs(&connection);
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM jobs WHERE id LIKE 'fixture-job-%'",
                    [],
                    |row| { row.get::<_, i64>(0) }
                )
                .expect("fixture job count"),
            4
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM job_logs WHERE id LIKE 'fixture-log-%'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .expect("fixture log count"),
            16
        );
        let result = reset_connection(&mut connection, None).expect("reset");
        assert_eq!(result.jobs_removed, 4);
        assert_eq!(result.job_logs_removed, 16);
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM jobs WHERE id LIKE 'fixture-job-%'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .expect("fixture jobs"),
            0
        );
        let second = reset_connection(&mut connection, None).expect("second reset");
        assert_eq!(second.jobs_removed, 0);
        assert_eq!(second.job_logs_removed, 0);
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM jobs WHERE id = 'unrelated-job'",
                    [],
                    |row| { row.get::<_, i64>(0) }
                )
                .expect("unrelated job"),
            1
        );
    }

    #[test]
    fn full_fixture_state_cleanup_preserves_unrelated_rows() {
        let mut connection = test_connection();
        let result = reset_connection(&mut connection, None).expect("full reset");
        assert!(result.collection_removed);
        assert_eq!(result.workflows_removed, 4);
        assert_eq!(result.buttons_removed, 4);
        assert_eq!(result.jobs_removed, 4);
        assert_eq!(result.job_logs_removed, 16);
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM jobs WHERE id = 'unrelated-job'",
                    [],
                    |row| { row.get::<_, i64>(0) }
                )
                .expect("unrelated job"),
            1
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM job_logs WHERE id = 'unrelated-log'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .expect("unrelated log"),
            1
        );
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get::<_, i64>(0)
                })
                .expect("foreign key check"),
            0
        );
    }

    #[test]
    fn exact_nullable_fixture_run_shapes_are_removed_and_unrelated_runs_survive() {
        let cases: [RunIdentityCase<'_>; 7] = [
            (
                "complete tuple",
                Some(WORKFLOW_IDS[0]),
                Some(BUTTON_IDS[0]),
                Some("fixture-job-0"),
            ),
            (
                "workflow/button with nullable job",
                Some(WORKFLOW_IDS[0]),
                Some(BUTTON_IDS[0]),
                None,
            ),
            (
                "workflow/job with nullable button",
                Some(WORKFLOW_IDS[0]),
                None,
                Some("fixture-job-0"),
            ),
            (
                "button/job with nullable workflow",
                None,
                Some(BUTTON_IDS[0]),
                Some("fixture-job-0"),
            ),
            ("workflow only", Some(WORKFLOW_IDS[0]), None, None),
            ("button only", None, Some(BUTTON_IDS[0]), None),
            ("job only", None, None, Some("fixture-job-0")),
        ];

        for (label, workflow_id, button_id, job_id) in cases {
            let mut connection = test_connection();
            update_fixture_run_identity(&connection, workflow_id, button_id, job_id);
            let result = reset_connection(&mut connection, None)
                .unwrap_or_else(|_| panic!("supported fixture run shape should reset: {label}"));
            assert_eq!(result.runs_removed, 1, "{label}");
            assert_eq!(result.run_logs_removed, 1, "{label}");
            assert_eq!(
                connection
                    .query_row(
                        "SELECT COUNT(*) FROM wb_runs WHERE id = 'fixture-run'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .expect("fixture run count"),
                0,
                "{label}"
            );
            assert_eq!(
                connection
                    .query_row(
                        "SELECT COUNT(*) FROM wb_runs WHERE id = 'unrelated-run'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .expect("unrelated run count"),
                1,
                "{label}"
            );
            assert_eq!(
                connection
                    .query_row(
                        "SELECT COUNT(*) FROM wb_run_logs WHERE id = 'unrelated-run-log'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .expect("unrelated run log count"),
                1,
                "{label}"
            );
            assert_database_sound(&connection);
        }
    }

    #[test]
    fn fully_detached_nullable_run_and_log_are_unrelated_and_untouched() {
        let mut connection = test_connection();
        update_fixture_run_identity(&connection, None, None, None);

        let result = reset_connection(&mut connection, None).expect("reset");
        assert_eq!(result.runs_removed, 0);
        assert_eq!(result.run_logs_removed, 0);
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM wb_runs WHERE id = 'fixture-run'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .expect("detached run count"),
            1
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM wb_run_logs WHERE id = 'fixture-run-log'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .expect("detached run log count"),
            1
        );
        assert_database_sound(&connection);
    }

    #[test]
    fn mixed_or_contradictory_fixture_run_identities_fail_closed_atomically() {
        let cases: [RunIdentityCase<'_>; 9] = [
            (
                "fixture workflow mixed with unrelated button",
                Some(WORKFLOW_IDS[0]),
                Some("unrelated-button"),
                None,
            ),
            (
                "fixture button mixed with unrelated workflow",
                Some("unrelated-workflow"),
                Some(BUTTON_IDS[0]),
                None,
            ),
            (
                "fixture job mixed with unrelated workflow",
                Some("unrelated-workflow"),
                None,
                Some("fixture-job-0"),
            ),
            (
                "fixture workflow mixed with unrelated job",
                Some(WORKFLOW_IDS[0]),
                None,
                Some("unrelated-job"),
            ),
            (
                "fixture button mixed with unrelated job",
                None,
                Some(BUTTON_IDS[0]),
                Some("unrelated-job"),
            ),
            (
                "cross-fixture workflow/button mismatch",
                Some(WORKFLOW_IDS[0]),
                Some(BUTTON_IDS[1]),
                None,
            ),
            (
                "cross-fixture job contradiction",
                Some(WORKFLOW_IDS[0]),
                Some(BUTTON_IDS[0]),
                Some("fixture-job-1"),
            ),
            (
                "fixture tuple mixed with unrelated job",
                Some(WORKFLOW_IDS[0]),
                Some(BUTTON_IDS[0]),
                Some("unrelated-job"),
            ),
            (
                "unrelated tuple mixed with fixture job",
                Some("unrelated-workflow"),
                Some("unrelated-button"),
                Some("fixture-job-0"),
            ),
        ];

        for (label, workflow_id, button_id, job_id) in cases {
            let mut connection = test_connection();
            update_fixture_run_identity(&connection, workflow_id, button_id, job_id);
            let before = snapshot(&connection);

            let error = match reset_connection(&mut connection, None) {
                Ok(_) => panic!("collision should fail closed: {label}"),
                Err(error) => error,
            };
            assert_eq!(error.code, "FIXTURE_RESET_PREFLIGHT_FAILED", "{label}");
            assert_eq!(error.diagnostic.rollback_succeeded, Some(true), "{label}");
            assert_eq!(snapshot(&connection), before, "{label}");
            assert_database_sound(&connection);
        }
    }

    #[test]
    fn fixture_run_referencing_malformed_fixture_job_metadata_fails_closed_atomically() {
        let mut connection = test_connection();
        connection
            .execute(
                "UPDATE jobs SET metadata_json = '{' WHERE id = 'fixture-job-0'",
                [],
            )
            .expect("malformed fixture job metadata");
        let before = snapshot(&connection);

        let error = match reset_connection(&mut connection, None) {
            Ok(_) => panic!("malformed fixture job metadata should fail closed"),
            Err(error) => error,
        };
        assert_eq!(error.code, "FIXTURE_RESET_PREFLIGHT_FAILED");
        assert_eq!(error.diagnostic.rollback_succeeded, Some(true));
        assert_eq!(snapshot(&connection), before);
        assert_database_sound(&connection);
    }

    #[test]
    fn every_persistence_failpoint_restores_the_complete_snapshot() {
        for failure_point in [
            FailurePoint::BeforeFirstJobLog,
            FailurePoint::AfterSomeJobLogs,
            FailurePoint::BeforeFirstJob,
            FailurePoint::AfterSomeJobs,
            FailurePoint::BeforeCommit,
        ] {
            let mut connection = test_connection();
            let before = snapshot(&connection);
            let error =
                reset_connection(&mut connection, Some(failure_point)).expect_err("failure");
            assert_eq!(error.code, "FIXTURE_RESET_TRANSACTION_FAILED");
            assert_eq!(error.diagnostic.rollback_succeeded, Some(true));
            assert_eq!(snapshot(&connection), before);
        }
    }

    #[test]
    fn exact_owned_fixture_job_log_subset_is_removed_without_a_fixed_count_gate() {
        let mut connection = test_connection();
        connection
            .execute("DELETE FROM job_logs WHERE id = 'fixture-log-0-0'", [])
            .expect("remove one log");
        let result = reset_connection(&mut connection, None).expect("subset reset");
        assert_eq!(result.jobs_removed, 4);
        assert_eq!(result.job_logs_removed, 15);
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM jobs WHERE id LIKE 'fixture-job-%'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .expect("fixture jobs removed"),
            0
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM job_logs WHERE id LIKE 'fixture-log-%'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .expect("fixture logs removed"),
            0
        );
    }

    #[test]
    fn foreign_key_dependents_fail_closed_without_partial_cleanup() {
        let mut connection = test_connection();
        connection
            .execute(
                "INSERT INTO agent_runs (id, job_id) VALUES ('agent-run', 'fixture-job-0')",
                [],
            )
            .expect("agent run");
        let before = snapshot(&connection);
        let error = reset_connection(&mut connection, None).expect_err("foreign key dependent");
        assert_eq!(error.code, "FIXTURE_RESET_PREFLIGHT_FAILED");
        assert_eq!(snapshot(&connection), before);
    }
}
