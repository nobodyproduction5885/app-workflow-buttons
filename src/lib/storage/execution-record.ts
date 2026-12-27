import type { WorkflowExecutionContext, WorkflowExecutionStatus } from "../../types/workflow";
import { CAPABILITIES, type Capability } from "../engine/capabilities";
import { NATIVE_EXECUTION_ERROR_CODES } from "../security/native-execution-session";
import { OP_METADATA } from "../core/op-metadata";

export class ExecutionPersistenceError extends Error {
  readonly code = "EXECUTION_PERSISTENCE_FAILED";
  constructor() { super("Execution persistence could not be confirmed."); }
}

export interface ExecutionRow {
  id: string;
  status: string;
  created_at?: string | null;
  finished_at?: string | null;
  stop_requested?: number | boolean | null;
  metadata_json?: string | null;
}

export interface HistoryExecution extends WorkflowExecutionContext {
  buttonId?: string;
  legacy: boolean;
  needsReview: boolean;
  timelineIncomplete: boolean;
}

export const EXECUTION_SELECT =
  "id, status, stop_requested, created_at, finished_at, substr(metadata_json, 1, 32769) AS metadata_json";
export const VALID_METADATA_SQL = "CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END";

export function isKnownExecutionOwner(value: unknown): boolean {
  return typeof value === "string" && /^(native:[0-9a-f]{32}|browser:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(value);
}

export function boundedIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value)
    ? value : undefined;
}

export function parseRecordObject(value: unknown, maxBytes = 32768): Record<string, unknown> {
  if (typeof value !== "string" || value.length > maxBytes) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

export function executionStatus(status: string): WorkflowExecutionStatus | undefined {
  switch (status) {
    case "running": case "pending": return "running";
    case "success": case "completed": return "completed";
    case "error": case "failed": return "failed";
    case "timeout": case "timed_out": return "timed_out";
    case "cancelled": return "cancelled";
    case "interrupted": return "interrupted";
    default: return undefined;
  }
}

const ERROR_CODES = new Set<string>([
  ...NATIVE_EXECUTION_ERROR_CODES, "OPERATION_FAILED", "CANCELLED", "ASSERTION_FAILED",
  "IMAGE_NOT_FOUND", "MAX_STEPS_EXCEEDED", "EXECUTION_PERSISTENCE_FAILED", "OWNER_INTERRUPTED", "DOCUMENT_INTERRUPTED",
]);

export function safeExecutionErrorCode(value: unknown): string | undefined {
  return typeof value === "string" && ERROR_CODES.has(value) ? value : undefined;
}

function timestamp(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  // SQLite CURRENT_TIMESTAMP is UTC even without an explicit suffix.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? value.replace(" ", "T") + "Z" : value;
  return Number.isFinite(Date.parse(normalized)) ? normalized : undefined;
}

export function executionFromRow(row: ExecutionRow): HistoryExecution {
  const meta = parseRecordObject(row.metadata_json);
  const status = executionStatus(row.status);
  const startedAt = timestamp(row.created_at);
  const finishedAt = timestamp(row.finished_at);
  const code = safeExecutionErrorCode(meta.errorCode);
  const validTerminal = status === "running" || Boolean(startedAt && finishedAt &&
    Date.parse(finishedAt) >= Date.parse(startedAt));
  return {
    instanceId: boundedIdentifier(row.id) ?? "unverified-identity",
    workflowId: boundedIdentifier(meta.workflowId) ?? boundedIdentifier(meta.buttonId) ?? boundedIdentifier(row.id) ?? "unverified-identity",
    buttonId: boundedIdentifier(meta.buttonId),
    variables: new Map(),
    status: validTerminal && status ? status : "unverified",
    startedAt: startedAt ?? "",
    finishedAt,
    currentOpId: boundedIdentifier(meta.currentOpId),
    revisionHash: typeof meta.revisionHash === "string" && /^wb1:[a-f0-9]{64}$/.test(meta.revisionHash)
      ? meta.revisionHash : undefined,
    grantId: boundedIdentifier(meta.grantId),
    requiredCapabilities: Array.isArray(meta.requiredCapabilities)
      ? CAPABILITIES.filter((value) => (meta.requiredCapabilities as unknown[]).includes(value)) : [],
    timeoutMs: typeof meta.timeoutMs === "number" && Number.isInteger(meta.timeoutMs) &&
      meta.timeoutMs >= 1000 && meta.timeoutMs <= 600_000 ? meta.timeoutMs : undefined,
    cancellationRequestedAt: row.stop_requested ? timestamp(meta.cancellationRequestedAt) : undefined,
    errorMessage: code ? `Execution stopped (${code}).` : undefined,
    legacy: meta.recordVersion !== 2,
    timelineIncomplete: meta.timelineIncomplete === true,
    needsReview: !status || !startedAt || !validTerminal || !boundedIdentifier(row.id) ||
      (status === "running" && (meta.recordVersion !== 2 || !isKnownExecutionOwner(meta.ownerId))),
  };
}

export const HISTORY_EVENT_CODES = new Set([
  "workflow_started", "workflow_start_failed", "workflow_completed", "workflow_failed",
  "workflow_cancelled", "workflow_timed_out", "workflow_cancellation_requested",
  "native_consent_denied", "native_authorization_failed",
  "op_start", "op_success", "op_error", "history_metadata_redacted",
]);
const OP_KINDS = new Set<string>([...OP_METADATA.map((op) => op.kind),
  "assign", "wait", "noop", "move_mouse_to_icon", "capture_snip", "find_image",
  "continue", "break", "reduce", "map", "filter", "table", "list", "sort", "by",
  "column", "loop", "last", "letter"]);
const ERROR_TYPES = new Set(["execution_identity", "operation_failed", "cancelled",
  "timed_out", "authorization_invalidated", "execution_failed", "native_denied",
  "native_consent_denied", "native_authorization_failed"]);

/** Allowlist at both write and read boundaries; never copy arbitrary values. */
export function safeHistoryMetadata(input: Record<string, unknown> = {}): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const key of ["buttonId", "workflowId", "grantId"] as const) {
    const id = boundedIdentifier(input[key]);
    if (id) output[key] = id;
  }
  if (typeof input.revisionHash === "string" && /^wb1:[a-f0-9]{64}$/.test(input.revisionHash)) {
    output.revisionHash = input.revisionHash;
  }
  if (Array.isArray(input.requiredCapabilities)) {
    output.requiredCapabilities = CAPABILITIES.filter((capability: Capability) =>
      (input.requiredCapabilities as unknown[]).includes(capability));
  }
  for (const key of ["timeoutMs", "inputCount", "outputCount"] as const) {
    const value = input[key];
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 600_000) {
      output[key] = value;
    }
  }
  for (const key of ["errorCode", "nativeErrorCode"] as const) {
    const code = safeExecutionErrorCode(input[key]);
    if (code) output[key] = code;
  }
  if (typeof input.op === "string" && OP_KINDS.has(input.op)) output.op = input.op;
  if (typeof input.errorType === "string" && ERROR_TYPES.has(input.errorType)) output.errorType = input.errorType;
  if (input.source === "active_execution_control") output.source = input.source;
  if (input.imageMatch && typeof input.imageMatch === "object" && !Array.isArray(input.imageMatch)) {
    const match = input.imageMatch as Record<string, unknown>;
    const keys = ["x", "y", "confidence", "targetWidth", "targetHeight", "sceneWidth", "sceneHeight"];
    if (keys.every((key) => typeof match[key] === "number" && Number.isFinite(match[key]) &&
        (match[key] as number) >= 0 && (match[key] as number) <= 100_000)) {
      output.imageMatch = Object.fromEntries(keys.map((key) => [key, match[key]]));
    }
  }
  return output;
}
