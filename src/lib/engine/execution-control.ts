import {
  appendWorkflowLog,
  cancelWorkflowJob,
  type WorkflowJobCancellationResult,
} from "../job-monitor-bridge";
import { WorkflowService } from "../../services/workflowService";
import type { Capability } from "./capabilities";

export interface ActiveExecutionSnapshot {
  kind: "workflow" | "button-actions";
  executionId: string;
  buttonId: string;
  workflowId?: string;
  displayName: string;
  revisionHash: string;
  grantId: string;
  requiredCapabilities: Capability[];
  timeoutMs: number;
}

interface ActiveExecutionRegistration extends ActiveExecutionSnapshot {
  /** Retains the opaque native token only in the engine process. */
  cancelNativeSession: () => Promise<void>;
  /** Set only after the exact session has been invalidated. */
  cancellationRequested?: boolean;
}

export type ExecutionCancellationResult =
  | {
      outcome: "accepted" | "already_requested";
      /** The stop request is durable even when nonessential audit metadata failed. */
      metadataRecorded?: boolean;
      terminalStatus?: undefined;
    }
  | {
      outcome: "already_terminal";
      terminalStatus: string;
    }
  | {
      outcome:
        | "not_found"
        | "not_cancellable"
        | "native_cancel_failed"
        | "cancellation_failed";
      terminalStatus?: string;
    };

const activeExecutions = new Map<string, ActiveExecutionRegistration>();
const listeners = new Set<() => void>();
const cancellationRequests = new Map<
  string,
  Promise<ExecutionCancellationResult>
>();
let activeSnapshot: readonly ActiveExecutionSnapshot[] = [];

function publish(): void {
  activeSnapshot = Object.freeze(
    [...activeExecutions.values()]
      .map((execution) => ({
        kind: execution.kind,
        executionId: execution.executionId,
        buttonId: execution.buttonId,
        workflowId: execution.workflowId,
        displayName: execution.displayName,
        revisionHash: execution.revisionHash,
        grantId: execution.grantId,
        requiredCapabilities: [...execution.requiredCapabilities],
        timeoutMs: execution.timeoutMs,
      }))
      .sort((left, right) => left.executionId.localeCompare(right.executionId)),
  );
  listeners.forEach((listener) => listener());
}

export function subscribeToActiveExecutions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getActiveExecutionsSnapshot(): readonly ActiveExecutionSnapshot[] {
  return activeSnapshot;
}

/**
 * Registers only the exact live execution that has passed native consent.
 * Callers retain the return value and must invoke it once terminal cleanup is
 * under way, so a stale UI can never cancel a later session with the same id.
 */
export function registerActiveExecution(
  registration: ActiveExecutionRegistration,
): () => void {
  if (activeExecutions.has(registration.executionId)) {
    throw new Error("An execution with this identifier is already active.");
  }
  activeExecutions.set(registration.executionId, registration);
  publish();
  return () => {
    if (activeExecutions.get(registration.executionId) !== registration) return;
    activeExecutions.delete(registration.executionId);
    publish();
  };
}

function mapJobCancellation(
  result: WorkflowJobCancellationResult,
): ExecutionCancellationResult {
  switch (result.outcome) {
    case "accepted":
    case "already_requested":
      return { outcome: result.outcome };
    case "already_terminal":
      return {
        outcome: "already_terminal",
        terminalStatus: result.status ?? "unknown",
      };
    case "not_found":
      return { outcome: "not_found" };
    case "not_cancellable":
      return {
        outcome: "not_cancellable",
        ...(result.status ? { terminalStatus: result.status } : {}),
      };
  }
}

async function cancelExactActiveExecution(
  executionId: string,
  requiredKind?: ActiveExecutionSnapshot["kind"],
): Promise<ExecutionCancellationResult> {
  const active = activeExecutions.get(executionId);
  if (!active) return { outcome: "not_found" };
  if (requiredKind && active.kind !== requiredKind) {
    return { outcome: "not_cancellable" };
  }
  // A prior accepted request already invalidated this exact session. Do not
  // dispatch a second native cancel after the coalesced promise settles.
  if (active.cancellationRequested) return { outcome: "already_requested" };

  // Invalidate the exact live session first. Persistence must never be able to
  // leave a user-cancelled session usable when the database is unavailable.
  try {
    await active.cancelNativeSession();
    active.cancellationRequested = true;
  } catch {
    return { outcome: "native_cancel_failed" };
  }

  let cancellation: WorkflowJobCancellationResult;
  try {
    cancellation = await cancelWorkflowJob(executionId);
  } catch {
    // The engine-side cancellation flag is already set, so this exact run
    // cannot start another operation even though its durable trail could not
    // be confirmed. Keep the failure typed and do not manufacture a record.
    return { outcome: "cancellation_failed" };
  }
  const mapped = mapJobCancellation(cancellation);
  if (mapped.outcome !== "accepted" && mapped.outcome !== "already_requested") {
    return mapped;
  }

  if (mapped.outcome === "already_requested") return mapped;

  // The runner owns the one terminal transition, which prevents a React click
  // from fabricating a completed/cancelled run record. These writes are audit
  // evidence only after the durable stop flag and native invalidation above.
  const metadata = await Promise.allSettled([
    appendWorkflowLog(executionId, "warn", "workflow_cancellation_requested", {
      source: "active_execution_control",
    }),
    WorkflowService.updateExecution(executionId, {
      cancellationRequestedAt: new Date().toISOString(),
    }),
  ]);
  return {
    outcome: "accepted",
    metadataRecorded: metadata.every((result) => result.status === "fulfilled"),
  };
}

/**
 * Cancellation is keyed by the complete execution id and coalesced per id.
 * A duplicate click cannot create a duplicate native cancel, log, or state
 * transition.
 */
export function requestExecutionCancellation(
  executionId: string,
  requiredKind?: ActiveExecutionSnapshot["kind"],
): Promise<ExecutionCancellationResult> {
  const active = activeExecutions.get(executionId);
  if (!active) return Promise.resolve({ outcome: "not_found" });
  if (requiredKind && active.kind !== requiredKind) {
    return Promise.resolve({ outcome: "not_cancellable" });
  }
  const existing = cancellationRequests.get(executionId);
  if (existing) return existing;
  const request = cancelExactActiveExecution(executionId, requiredKind)
    .catch(() => ({ outcome: "cancellation_failed" }) satisfies ExecutionCancellationResult)
    .finally(() => {
      cancellationRequests.delete(executionId);
    });
  cancellationRequests.set(executionId, request);
  return request;
}

/** Test-only process reset; no production caller should clear active sessions. */
export function resetActiveExecutionsForTest(): void {
  activeExecutions.clear();
  cancellationRequests.clear();
  publish();
}
