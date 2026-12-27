import { getCoreDb } from "./platform-core";
import type {
  WorkflowExecutionContext,
  WorkflowExecutionStatus,
} from "../types/workflow";
import { createAppLogger } from "./logger";
import { getStorageRuntime } from "./runtime/storage-runtime";
import {
  ExecutionPersistenceError,
  executionFromRow,
  HISTORY_EVENT_CODES,
  safeExecutionErrorCode,
  safeHistoryMetadata,
} from "./storage/execution-record";

export interface WorkflowJobStats {
  running: number;
  succeeded: number;
  failed: number;
  averageDurationMs?: number;
}

const jmLogger = createAppLogger({
  app: "workflow-buttons",
  component: "job-monitor-bridge",
});

export function generateWorkflowJobId(): string {
  return `wf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** A caller reused an execution id that must remain globally exact. */
export class WorkflowExecutionIdentityError extends Error {
  readonly name = "WorkflowExecutionIdentityError";
  readonly code = "DUPLICATE_EXECUTION_ID" as const;

  constructor() {
    super("This execution identifier is already in use.");
  }
}

/** A durable cancellation request could not be recorded safely. */
export class WorkflowJobCancellationPersistenceError extends Error {
  readonly name = "WorkflowJobCancellationPersistenceError";
  readonly code = "CANCELLATION_PERSISTENCE_FAILED" as const;

  constructor() {
    super("Unable to record the cancellation request.");
  }
}

function isProductionRuntime(): boolean {
  // Prefer Node-style env when available (tests/desktop).
  if (typeof process !== "undefined" && process.env?.NODE_ENV === "production") {
    return true;
  }
  // Prefer Vite env when bundled for the web.
  const metaEnv = (import.meta as unknown as { env?: { PROD?: boolean } }).env;
  return metaEnv?.PROD === true;
}

function handleCoreDbFailure(
  operation: string,
  error: unknown,
  context?: Record<string, unknown>,
): void {
  // Driver errors can carry machine-local paths or SQL payloads. Keep the
  // diagnostics useful without allowing that material into an application log
  // or a surfaced production error.
  void error;
  if (isProductionRuntime()) {
    throw new Error(`Core DB operation failed in production: ${operation}`);
  }

  jmLogger.debug(`Core DB operation failed (non-prod): ${operation}`, {
    ...context,
    failureCode: "CORE_DB_OPERATION_FAILED",
  });
}

type JobRow = {
  id: string;
  status: string;
  stop_requested?: number | boolean | null;
  created_at?: string | null;
  finished_at?: string | null;
  metadata_json?: string | null;
};

function isUniqueConstraint(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /unique|constraint/i.test(message);
}

function mapJobStatusToExecution(
  status?: string | null,
): WorkflowExecutionStatus {
  switch ((status ?? "").toLowerCase()) {
    case "running":
    case "pending":
      return "running";
    case "success":
    case "completed":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "timeout":
    case "timed_out":
      return "timed_out";
    case "interrupted":
      return "interrupted";
    case "error":
    case "failed":
    default:
      return "failed";
  }
}

function validateLegacyMetadata(meta?: string | null): void {
  if (!meta) return;
  try { JSON.parse(meta); }
  catch {
    jmLogger.debug("Failed to parse workflow job metadata", {
      failureCode: "INVALID_JOB_METADATA",
    });
  }
}

function parseDurationMs(row: JobRow): number | null {
  if (!row?.finished_at || !row?.created_at) return null;
  const start = new Date(row.created_at).getTime();
  const end = new Date(row.finished_at).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return end - start;
}

export async function createWorkflowJob(input: {
  /** Optional explicit job id to use (executionId). */
  jobId?: string;
  buttonId: string;
  workflowId?: string;
  projectTagId?: string | null;
  /** Back-compat alias (treated as projectTagId). */
  projectSlug?: string | null;
  revisionHash?: string;
  grantId?: string;
  requiredCapabilities?: WorkflowExecutionContext["requiredCapabilities"];
  timeoutMs?: number;
}): Promise<string> {
  const db = getCoreDb();
  const jobId = input.jobId ?? generateWorkflowJobId();

  const projectTagId = input.projectTagId ?? input.projectSlug ?? null;
  const runtime = await getStorageRuntime();

  try {
    const inserted = await db.execute(
      `INSERT INTO jobs (id, type, status, project_tag_id, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        jobId,
        "workflow",
        "running",
        projectTagId,
        JSON.stringify({
          recordVersion: 2,
          ownerId: runtime.ownerId,
          ...(runtime.documentId ? { documentId: runtime.documentId } : {}),
          initialized: false,
          buttonId: input.buttonId,
          workflowId: input.workflowId ?? null,
          revisionHash: input.revisionHash ?? null,
          grantId: input.grantId ?? null,
          requiredCapabilities: input.requiredCapabilities ?? [],
          timeoutMs: input.timeoutMs ?? null,
        }),
        new Date().toISOString(),
      ],
    );
    if (inserted.rowsAffected !== 1) throw new ExecutionPersistenceError();
  } catch (error) {
    if (isUniqueConstraint(error)) throw new WorkflowExecutionIdentityError();
    // Continuing with a phantom job could join a later log trail to an
    // unrelated execution, so creation failures are never soft-successes.
    throw new ExecutionPersistenceError();
  }

  // A durable job identity is more important than a best-effort start log.
  // If this log write fails after the INSERT, the caller must still receive
  // the exact persisted ID so normal terminal cleanup can close the job.
  try {
    await appendWorkflowLog(jobId, "info", "workflow_started", {
      buttonId: input.buttonId,
      workflowId: input.workflowId ?? null,
      revisionHash: input.revisionHash ?? null,
      grantId: input.grantId ?? null,
      requiredCapabilities: input.requiredCapabilities ?? [],
      timeoutMs: input.timeoutMs ?? null,
    });
  } catch {
    // Keep diagnostics metadata-only; driver errors can contain local details.
    jmLogger.debug("Workflow start log could not be persisted.", { jobId });
  }

  return jobId;
}

export type WorkflowJobCancellationOutcome =
  | "accepted"
  | "already_requested"
  | "already_terminal"
  | "not_found"
  | "not_cancellable";

export interface WorkflowJobCancellationResult {
  outcome: WorkflowJobCancellationOutcome;
  status?: string;
}

function isTerminalWorkflowJobStatus(status: string): boolean {
  return ["success", "completed", "error", "failed", "cancelled", "timeout", "timed_out", "interrupted"].includes(
    status,
  );
}

export async function cancelWorkflowJob(
  jobId: string,
): Promise<WorkflowJobCancellationResult> {
  try {
    const db = getCoreDb();
    const rows = (await db.query(
      "SELECT status, stop_requested FROM jobs WHERE id = ?",
      [jobId],
    )) as JobRow[];
    const existing = rows[0];
    if (!existing) return { outcome: "not_found" };
    const existingStatus = String(existing.status ?? "").toLowerCase();
    if (isTerminalWorkflowJobStatus(existingStatus)) {
      return { outcome: "already_terminal", status: existingStatus };
    }
    if (existingStatus !== "running" && existingStatus !== "pending") {
      return { outcome: "not_cancellable", status: existingStatus };
    }
    if (existing.stop_requested) {
      return { outcome: "already_requested", status: existingStatus };
    }
    await db.execute(
      `UPDATE jobs
       SET stop_requested = 1
       WHERE id = ?
         AND status IN ('running', 'pending')
         AND COALESCE(stop_requested, 0) = 0`,
      [jobId],
    );
    const finalRows = (await db.query(
      "SELECT status, stop_requested FROM jobs WHERE id = ?",
      [jobId],
    )) as JobRow[];
    const current = finalRows[0];
    if (!current) return { outcome: "not_found" };
    const currentStatus = String(current.status ?? "").toLowerCase();
    if (isTerminalWorkflowJobStatus(currentStatus)) {
      return { outcome: "already_terminal", status: currentStatus };
    }
    return current.stop_requested
      ? { outcome: "accepted", status: currentStatus }
      : { outcome: "not_cancellable", status: currentStatus };
  } catch (error) {
    // The native session has already been invalidated by the active-execution
    // control. Record only an exact, safe identifier here: raw driver errors
    // can contain local paths and must not enter job-monitor diagnostics.
    void error;
    jmLogger.debug("Workflow cancellation persistence failed", {
      jobId,
      failureCode: "CANCELLATION_PERSISTENCE_FAILED",
    });
    // `not_cancellable` is a confirmed persisted state, not a transport or
    // database failure. Propagate the latter so the active-execution control
    // can report its typed cancellation-failure outcome after it has already
    // invalidated the exact native session.
    throw new WorkflowJobCancellationPersistenceError();
  }
}

export async function appendWorkflowLog(
  jobId: string,
  level: string,
  message: string,
  data?: Record<string, unknown>,
): Promise<void> {
  const db = getCoreDb();
  const logId = crypto.randomUUID();
  const safeMessage = HISTORY_EVENT_CODES.has(message) ? message : "history_metadata_redacted";
  const safeLevel = ["info", "warn", "error"].includes(level) ? level : "info";

  try {
    await db.execute(
      `INSERT INTO job_logs (id, job_id, timestamp, level, message, data_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [logId, jobId, new Date().toISOString(), safeLevel, safeMessage, JSON.stringify(safeHistoryMetadata(data))],
    );
  } catch (error) {
    void error;
    // Timeline is a projection. Record a detectable gap when storage permits,
    // but never turn a committed execution into a different terminal result.
    await db.execute(`UPDATE jobs SET metadata_json = json_set(
      CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
      '$.timelineIncomplete', json('true')) WHERE id = ? AND type = 'workflow'`, [jobId])
      .catch(() => undefined);
    jmLogger.debug("Workflow timeline entry could not be persisted.", { jobId });
  }
}

export async function completeWorkflowJob(
  jobId: string,
  status: "success" | "error" | "cancelled" | "timeout",
  errorCode?: string,
): Promise<WorkflowExecutionStatus | undefined> {
  const db = getCoreDb();

  try {
    await db.execute(
      `UPDATE jobs
       SET status = CASE
             WHEN COALESCE(stop_requested, 0) = 1 THEN 'cancelled'
             ELSE ?
           END,
           finished_at = ?,
           metadata_json = json_set(
             CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
             '$.errorCode', ?)
       WHERE id = ? AND status IN ('running', 'pending')`,
      [status, new Date().toISOString(), safeExecutionErrorCode(errorCode) ?? null, jobId],
    );
    const rows = (await db.query(
      "SELECT status FROM jobs WHERE id = ?",
      [jobId],
    )) as JobRow[];
    const finalStatus = String(rows[0]?.status ?? "").toLowerCase();
    if (!isTerminalWorkflowJobStatus(finalStatus)) throw new ExecutionPersistenceError();
    return mapJobStatusToExecution(finalStatus);
  } catch (error) {
    void error;
    throw new ExecutionPersistenceError();
  }
}

export async function getWorkflowJobStatus(
  jobId: string,
): Promise<string | null> {
  try {
    const db = getCoreDb();
    const row = await db.query("SELECT status FROM jobs WHERE id = ?", [jobId]);
    const status = Array.isArray(row) && row[0]?.status;
    return typeof status === "string" ? status : null;
  } catch (error) {
    handleCoreDbFailure("getWorkflowJobStatus", error, { jobId });
    return null;
  }
}

export async function isWorkflowJobCancelled(jobId: string): Promise<boolean> {
  const status = await getWorkflowJobStatus(jobId);
  return status === "cancelled";
}

export async function isWorkflowJobCancellationRequested(
  jobId: string,
): Promise<boolean> {
  try {
    const db = getCoreDb();
    const rows = (await db.query(
      "SELECT status, stop_requested FROM jobs WHERE id = ?",
      [jobId],
    )) as JobRow[];
    const row = rows[0];
    if (!row) throw new ExecutionPersistenceError();
    return Boolean(row.stop_requested) || row.status === "cancelled";
  } catch {
    throw new ExecutionPersistenceError();
  }
}

export async function getWorkflowStats(input?: {
  projectTagId?: string | null;
  projectSlug?: string | null;
  limit?: number;
}): Promise<WorkflowJobStats> {
  const db = getCoreDb();
  const limit = input?.limit ?? 50;
  let rows: JobRow[] = [];

  const projectTagId = input?.projectTagId ?? input?.projectSlug ?? null;

  try {
    rows = (await db.query(
      `SELECT id, status, created_at, finished_at
       FROM jobs
       WHERE type = 'workflow' ${projectTagId ? "AND project_tag_id = ?" : ""}
       ORDER BY created_at DESC
       LIMIT ?`,
      projectTagId ? [projectTagId, limit] : [limit],
    )) as JobRow[];
  } catch (error) {
    handleCoreDbFailure("getWorkflowStats", error);
    return { running: 0, succeeded: 0, failed: 0 };
  }

  let running = 0;
  let succeeded = 0;
  let failed = 0;
  const durations: number[] = [];

  for (const row of rows) {
    if (row.status === "running" || row.status === "pending") running += 1;
    if (row.status === "success") {
      succeeded += 1;
      const dur = parseDurationMs(row);
      if (dur !== null) durations.push(dur);
    }
    if (
      row.status === "error" ||
      row.status === "failed" ||
      row.status === "timeout" ||
      row.status === "timed_out"
    ) {
      failed += 1;
      const dur = parseDurationMs(row);
      if (dur !== null) durations.push(dur);
    }
  }

  const averageDurationMs =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : undefined;

  return { running, succeeded, failed, averageDurationMs };
}

export async function getRecentWorkflowExecutions(input?: {
  projectTagId?: string | null;
  projectSlug?: string | null;
  limit?: number;
}): Promise<WorkflowExecutionContext[]> {
  const db = getCoreDb();
  const limit = input?.limit ?? 25;
  const projectTagId = input?.projectTagId ?? input?.projectSlug ?? null;

  try {
    const rows = (await db.query(
      `SELECT id, status, stop_requested, created_at, finished_at, substr(metadata_json, 1, 32769) AS metadata_json
       FROM jobs
       WHERE type = 'workflow' ${projectTagId ? "AND project_tag_id = ?" : ""}
       ORDER BY created_at DESC
       LIMIT ?`,
      projectTagId ? [projectTagId, limit] : [limit],
    )) as JobRow[];

    return rows.map((row) => {
      validateLegacyMetadata(row.metadata_json);
      return executionFromRow({ ...row, status: row.status ?? "unverified" });
    });
  } catch (error) {
    handleCoreDbFailure("getRecentWorkflowExecutions", error);
    return [];
  }
}
