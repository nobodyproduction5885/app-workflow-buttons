import { getCoreDb } from "../platform-core";
import { createWorkflowJob, completeWorkflowJob } from "../job-monitor-bridge";
import { getStorageRuntime } from "../runtime/storage-runtime";
import { canonicalJson } from "../security/canonical-json";
import type { WorkflowExecutionContext } from "../../types/workflow";
import {
  boundedIdentifier, EXECUTION_SELECT, ExecutionPersistenceError,
  executionFromRow, executionStatus, HISTORY_EVENT_CODES, parseRecordObject,
  safeExecutionErrorCode, safeHistoryMetadata, VALID_METADATA_SQL,
  type ExecutionRow, type HistoryExecution,
} from "./execution-record";

const LEGACY_KEY = "workflow-buttons:v1:executions";
const MAX_LEGACY_BYTES = 1_048_576;
const MAX_LEGACY_RECORDS = 1000;
const OWNER_SQL = `json_extract(${VALID_METADATA_SQL}, '$.ownerId')`;
let initializePromise: Promise<void> | undefined;
let legacyReviewCount = 0;

export class DuplicateExecutionIdError extends Error {
  readonly code = "DUPLICATE_EXECUTION_ID";
  constructor() { super("This execution identifier is already in use."); }
}

export interface HistoryCursor { time: number; id: string }
export interface TimelineCursor { sequence: number }
export interface HistoryPage {
  executions: HistoryExecution[];
  nextCursor?: HistoryCursor;
  legacyReviewCount: number;
}
export interface TimelineEntry {
  id: string;
  timestamp: string;
  level: string;
  code: string;
  metadata: Record<string, unknown>;
}

function pageSize(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value)
    ? Math.max(1, Math.min(100, Math.floor(value))) : fallback;
}

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function legacyRecords(raw: unknown): unknown[] | undefined {
  try {
    let value = raw;
    for (let depth = 0; typeof value === "string" && depth < 2; depth++) {
      if (value.length > MAX_LEGACY_BYTES) return undefined;
      value = JSON.parse(value) as unknown;
    }
    if (!Array.isArray(value) || value.length > MAX_LEGACY_RECORDS) return undefined;
    if (JSON.stringify(value).length > MAX_LEGACY_BYTES) return undefined;
    return value;
  } catch { return undefined; }
}

async function importLegacyExecutions(): Promise<void> {
  const db = getCoreDb();
  const sources: unknown[] = [];
  // A corrupt setting remains protected in the database, with a safe review
  // count. Failure to query application storage itself still fails startup.
  try { sources.push(await db.getSetting(LEGACY_KEY)); }
  catch { legacyReviewCount++; }
  try { if (typeof localStorage !== "undefined") sources.push(localStorage.getItem(LEGACY_KEY)); }
  catch { legacyReviewCount++; }
  let examined = 0;
  for (const raw of sources) {
    if (raw === undefined || raw === null) continue;
    const records = legacyRecords(raw);
    if (!records) { legacyReviewCount++; continue; }
    for (const rawRecord of records) {
      if (++examined > MAX_LEGACY_RECORDS) { legacyReviewCount++; break; }
      if (!rawRecord || typeof rawRecord !== "object" || Array.isArray(rawRecord)) {
        legacyReviewCount++; continue;
      }
      const record = rawRecord as Record<string, unknown>;
      const id = boundedIdentifier(record.instanceId);
      const workflowId = boundedIdentifier(record.workflowId);
      const status = typeof record.status === "string" ? executionStatus(record.status) : undefined;
      const started = typeof record.startedAt === "string" ? Date.parse(record.startedAt) : NaN;
      const finished = typeof record.finishedAt === "string" ? Date.parse(record.finishedAt) : NaN;
      if (!id || !workflowId || !status || !Number.isFinite(started) ||
          (status !== "running" && (!Number.isFinite(finished) || finished < started))) {
        legacyReviewCount++; continue;
      }
      const legacyDigest = await digest(canonicalJson(record));
      const existing = await db.query<ExecutionRow>(
        `SELECT ${EXECUTION_SELECT} FROM jobs WHERE id = ? LIMIT 1`, [id]);
      if (existing.length) {
        const meta = parseRecordObject(existing[0]!.metadata_json);
        if (meta.legacyDigest !== legacyDigest) legacyReviewCount++;
        continue;
      }
      // Do not copy raw variables, errors, authority, or captured payloads.
      // Approval remains exclusively in the current grant store.
      const metadata = {
        workflowId, legacyDigest, legacy: true,
        ...(boundedIdentifier(record.buttonId) ? { buttonId: boundedIdentifier(record.buttonId) } : {}),
      };
      await db.execute(
        `INSERT OR IGNORE INTO jobs
         (id, type, status, metadata_json, stop_requested, created_at, finished_at)
         VALUES (?, 'workflow', ?, ?, 0, ?, ?)`,
        [id, status, JSON.stringify(metadata), new Date(started).toISOString(),
          status === "running" ? null : new Date(finished).toISOString()],
      );
    }
  }
}

export function initializeExecutionHistory(): Promise<void> {
  initializePromise ??= (async () => {
    const runtime = await getStorageRuntime();
    const db = getCoreDb();
    // The host replaces a document identity only after invalidating the old
    // page's native sessions. A process-local JavaScript registry miss is never
    // evidence of interruption. Unknown legacy document identities stay intact.
    await db.execute(
      `UPDATE jobs SET status = 'interrupted', finished_at = ?,
       metadata_json = json_set(${VALID_METADATA_SQL}, '$.errorCode',
         CASE WHEN ${OWNER_SQL} = ? THEN 'DOCUMENT_INTERRUPTED' ELSE 'OWNER_INTERRUPTED' END)
       WHERE type = 'workflow' AND status IN ('running', 'pending')
         AND json_extract(${VALID_METADATA_SQL}, '$.recordVersion') = 2
         AND json_type(${VALID_METADATA_SQL}, '$.ownerId') = 'text'
         AND ((length(${OWNER_SQL}) = 39 AND substr(${OWNER_SQL}, 1, 7) = 'native:'
               AND substr(${OWNER_SQL}, 8) NOT GLOB '*[^0-9a-f]*')
           OR (${OWNER_SQL} GLOB 'browser:????????-????-????-????-????????????'
               AND length(${OWNER_SQL}) = 44
               AND replace(substr(${OWNER_SQL}, 9), '-', '') NOT GLOB '*[^0-9a-f]*'))
         AND (${OWNER_SQL} <> ? OR (? IS NOT NULL AND ${OWNER_SQL} = ?
           AND json_type(${VALID_METADATA_SQL}, '$.documentId') = 'text'
           AND length(json_extract(${VALID_METADATA_SQL}, '$.documentId')) = 32
           AND json_extract(${VALID_METADATA_SQL}, '$.documentId') NOT GLOB '*[^0-9a-f]*'
           AND json_extract(${VALID_METADATA_SQL}, '$.documentId') <> ?))`,
      [new Date().toISOString(), runtime.ownerId, runtime.ownerId,
        runtime.native ? runtime.documentId ?? null : null, runtime.ownerId,
        runtime.documentId ?? null],
    );
    await importLegacyExecutions();
  })();
  return initializePromise;
}

async function readRow(id: string): Promise<ExecutionRow | undefined> {
  const rows = await getCoreDb().query<ExecutionRow>(
    `SELECT ${EXECUTION_SELECT} FROM jobs WHERE id = ? AND type = 'workflow' LIMIT 1`, [id]);
  return rows[0];
}

export async function getStoredExecution(id: string): Promise<HistoryExecution | undefined> {
  await initializeExecutionHistory();
  const row = await readRow(id);
  return row ? executionFromRow(row) : undefined;
}

export async function startStoredExecution(
  workflowId: string,
  options: {
    instanceId?: string;
    status?: WorkflowExecutionContext["status"];
    revisionHash?: string;
    grantId?: string;
    requiredCapabilities?: WorkflowExecutionContext["requiredCapabilities"];
    timeoutMs?: number;
  } = {},
): Promise<WorkflowExecutionContext> {
  await initializeExecutionHistory();
  if (options.status && options.status !== "running") throw new ExecutionPersistenceError();
  const id = options.instanceId ?? `wf_${crypto.randomUUID()}`;
  const runtime = await getStorageRuntime();
  let row = await readRow(id);
  if (!row) {
    await createWorkflowJob({ jobId: id, buttonId: workflowId, workflowId, ...options });
    row = await readRow(id);
  }
  if (!row) throw new ExecutionPersistenceError();
  const metadata = parseRecordObject(row.metadata_json);
  if (metadata.recordVersion !== 2 || metadata.ownerId !== runtime.ownerId ||
      metadata.documentId !== runtime.documentId ||
      metadata.workflowId !== workflowId || metadata.initialized !== false ||
      row.status !== "running") throw new DuplicateExecutionIdError();
  const result = await getCoreDb().execute(
    `UPDATE jobs SET metadata_json = json_set(metadata_json, '$.initialized', json('true'))
     WHERE id = ? AND type = 'workflow' AND status = 'running' AND metadata_json = ?`,
    [id, row.metadata_json],
  );
  if (result.rowsAffected !== 1) throw new DuplicateExecutionIdError();
  return executionFromRow(row);
}

export async function updateStoredExecution(
  id: string, updates: Partial<WorkflowExecutionContext>,
): Promise<boolean> {
  await initializeExecutionHistory();
  const current = await readRow(id);
  if (!current || !["running", "pending"].includes(current.status)) return false;
  if (updates.status && updates.status !== "running") {
    const status = updates.status === "completed" ? "success" :
      updates.status === "cancelled" ? "cancelled" : updates.status === "timed_out" ? "timeout" : "error";
    const code = safeExecutionErrorCode(updates.errorMessage?.match(/\(([A-Z_]+)\)/)?.[1]);
    await completeWorkflowJob(id, status, code);
    return true;
  }
  const currentOpId = boundedIdentifier(updates.currentOpId);
  const cancelledAt = updates.cancellationRequestedAt ? new Date().toISOString() : undefined;
  if (!currentOpId && !cancelledAt) return false;
  const result = await getCoreDb().execute(
    `UPDATE jobs SET metadata_json = json_patch(${VALID_METADATA_SQL}, ?)
     WHERE id = ? AND type = 'workflow' AND status IN ('running', 'pending')`,
    [JSON.stringify({ ...(currentOpId ? { currentOpId } : {}),
      ...(cancelledAt ? { cancellationRequestedAt: cancelledAt } : {}) }), id],
  );
  return result.rowsAffected === 1;
}

export async function getHistoryPage(input: {
  limit?: number; cursor?: HistoryCursor; workflowId?: string;
} = {}): Promise<HistoryPage> {
  await initializeExecutionHistory();
  const limit = pageSize(input.limit, 25);
  const conditions = ["type = 'workflow'"];
  const values: unknown[] = [];
  if (input.workflowId) {
    conditions.push(`json_extract(${VALID_METADATA_SQL}, '$.workflowId') = ?`);
    values.push(input.workflowId);
  }
  if (input.cursor) {
    if (!Number.isFinite(input.cursor.time) || !boundedIdentifier(input.cursor.id)) throw new ExecutionPersistenceError();
    conditions.push("(COALESCE(unixepoch(created_at), 0) < ? OR (COALESCE(unixepoch(created_at), 0) = ? AND id < ?))");
    values.push(input.cursor.time, input.cursor.time, input.cursor.id);
  }
  values.push(limit + 1);
  const rows = await getCoreDb().query<ExecutionRow & { sort_time: number }>(
    `SELECT ${EXECUTION_SELECT}, COALESCE(unixepoch(created_at), 0) AS sort_time FROM jobs
     WHERE ${conditions.join(" AND ")} ORDER BY sort_time DESC, id DESC LIMIT ?`, values);
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    executions: visible.map(executionFromRow), legacyReviewCount,
    ...(rows.length > limit && last ? { nextCursor: { time: last.sort_time, id: last.id } } : {}),
  };
}

export async function getExecutionDetail(id: string, input: { limit?: number; cursor?: TimelineCursor } = {}) {
  const execution = await getStoredExecution(id);
  if (!execution) return undefined;
  const limit = pageSize(input.limit, 50);
  const values: unknown[] = [id];
  let after = "";
  if (input.cursor) {
    if (!Number.isSafeInteger(input.cursor.sequence) || input.cursor.sequence < 1) throw new ExecutionPersistenceError();
    after = " AND rowid > ?";
    values.push(input.cursor.sequence);
  }
  values.push(limit + 1);
  const rows = await getCoreDb().query<{
    id: string; timestamp: string; level: string; message: string; data_json: string; sequence: number;
  }>(`SELECT id, timestamp, level, message, substr(data_json, 1, 8193) AS data_json,
      rowid AS sequence FROM job_logs WHERE job_id = ?${after}
      ORDER BY rowid ASC LIMIT ?`, values);
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    execution,
    timeline: visible.map((row): TimelineEntry => ({
      id: boundedIdentifier(row.id) ?? "unverified-event",
      timestamp: typeof row.timestamp === "string" && row.timestamp.length <= 40 && Number.isFinite(Date.parse(row.timestamp)) ? row.timestamp : "",
      level: ["info", "warn", "error"].includes(row.level) ? row.level : "info",
      code: HISTORY_EVENT_CODES.has(row.message) ? row.message : "history_metadata_redacted",
      metadata: safeHistoryMetadata(parseRecordObject(row.data_json, 8192)),
    })),
    ...(rows.length > limit && last ? { nextCursor: { sequence: last.sequence } } : {}),
  };
}
