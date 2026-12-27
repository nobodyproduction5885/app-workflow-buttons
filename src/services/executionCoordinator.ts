import { createButtonEngine, wbLogger } from "../lib/nw-bridge";
import type { ButtonEngine } from "../lib/engine/engine";
import { generateWorkflowJobId } from "../lib/job-monitor-bridge";
import { resolveExecutionTimeoutMs } from "../lib/engine/execution-timeout";
import { WorkflowService } from "./workflowService";
import { getStoredExecution } from "../lib/storage/execution-history";
import {
  NativeExecutionError, WorkflowAuthorizationError, snapshotsMatch, safeLogErrorName,
  type LiveAuthorizationSnapshot,
} from "../lib/security";
import type { WorkflowExecutionContext } from "../types/workflow";

export interface ExecutionPresentation {
  tone: "success" | "error" | "info";
  message: string;
  executionId?: string;
}
interface PendingApproval {
  buttonId: string;
  snapshot: LiveAuthorizationSnapshot;
  timeoutMs: number;
}
export interface CoordinatorSnapshot {
  pending?: PendingApproval;
  approvalBusy: boolean;
  approvalError?: string;
  busyButtonIds: readonly string[];
  status?: ExecutionPresentation;
}

export function presentExecutionFailure(error: unknown, approval = false): string {
  if (error instanceof WorkflowAuthorizationError && error.code === "WORKFLOW_REVISION_CHANGED") {
    return "The workflow changed while approval was being reviewed. Nothing ran.";
  }
  if (error instanceof NativeExecutionError) {
    if (error.code === "SESSION_CANCELLED") return "Execution cancelled.";
    if (error.code === "TIMEOUT" || error.code === "SESSION_EXPIRED") return "Execution timed out.";
    return `Native execution was denied (${error.code}).`;
  }
  return approval ? "Approval failed." : "Button execution failed.";
}

export function presentTerminalExecution(
  terminal: unknown,
  id: string,
  subject: LiveAuthorizationSnapshot,
): ExecutionPresentation {
  const record = terminal && typeof terminal === "object" && !Array.isArray(terminal)
    ? terminal as Record<string, unknown> : undefined;
  if (!record || record.instanceId !== id || record.workflowId !== subject.subjectId ||
      typeof record.startedAt !== "string" || typeof record.finishedAt !== "string" ||
      !Number.isFinite(Date.parse(record.startedAt)) || !Number.isFinite(Date.parse(record.finishedAt)) ||
      Date.parse(record.finishedAt) < Date.parse(record.startedAt) || typeof record.status !== "string") {
    return { tone: "error", message: "Workflow completion could not be confirmed.", executionId: id };
  }
  const messages: Partial<Record<WorkflowExecutionContext["status"], string>> = {
    completed: "Workflow completed.", cancelled: "Workflow cancelled.",
    timed_out: "Workflow timed out.", failed: "Workflow failed.", interrupted: "Workflow interrupted.",
  };
  return {
    tone: record.status === "completed" ? "success" : "error",
    message: messages[record.status as WorkflowExecutionContext["status"]] ?? "Workflow completion could not be confirmed.", executionId: id,
  };
}

/** Shared sequencing, using the existing engine's revision/grant/native checks. */
export class ExecutionCoordinator {
  private state: CoordinatorSnapshot = { approvalBusy: false, busyButtonIds: [] };
  private listeners = new Set<() => void>();
  private busy = new Set<string>();
  private focusReturn?: HTMLElement;
  private reviewSequence = 0;

  constructor(private readonly engine: Pick<ButtonEngine,
    "reload" | "getLiveAuthorization" | "approveLiveAuthorization" | "executeButton">,
    private readonly readExecution = WorkflowService.getExecution,
    private readonly nextId = generateWorkflowJobId,
  ) {}

  getSnapshot = (): CoordinatorSnapshot => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(updates: Partial<CoordinatorSnapshot>): void {
    this.state = { ...this.state, ...updates, busyButtonIds: [...this.busy] };
    this.listeners.forEach((listener) => listener());
  }

  async requestRun(buttonId: string, timeoutMs: number, trigger?: HTMLElement, expectedRevisionHash?: string): Promise<void> {
    if (this.busy.has(buttonId) || this.state.pending) return;
    this.busy.add(buttonId);
    this.publish({ status: { tone: "info", message: "Checking the saved revision…" } });
    // Failure attribution belongs to this request, not another concurrent run's UI status.
    let executionId: string | undefined;
    try {
      const timeout = resolveExecutionTimeoutMs(timeoutMs);
      await this.engine.reload();
      const authorization = await this.engine.getLiveAuthorization(buttonId);
      if (authorization.status !== "invalid" && expectedRevisionHash &&
          authorization.snapshot.revisionHash !== expectedRevisionHash) {
        throw new WorkflowAuthorizationError("WORKFLOW_REVISION_CHANGED", "Review the current revision.");
      }
      if (authorization.status === "invalid") {
        this.publish({ status: { tone: "error", message: "The saved workflow is invalid. Validate it before running." } });
      } else if (authorization.status === "approval_required") {
        if (authorization.code === "WORKFLOW_GRANT_MALFORMED") {
          this.publish({ status: { tone: "error", message: "Stored approvals are malformed. Repair them in Settings before approving." } });
        } else if (!this.state.pending) {
          this.focusReturn = trigger;
          this.reviewSequence++;
          this.publish({ pending: { buttonId, snapshot: structuredClone(authorization.snapshot), timeoutMs: timeout },
            approvalError: undefined, status: undefined });
        }
      } else {
        await this.execute(buttonId, authorization.snapshot, authorization.grant.id, timeout,
          (id) => { executionId = id; });
      }
    } catch (error) {
      wbLogger.warn("Button execution failed", {
        errorName: safeLogErrorName(error),
        ...(error instanceof NativeExecutionError || error instanceof WorkflowAuthorizationError ? { code: error.code } : {}),
      });
      this.publish({ status: { tone: "error", message: presentExecutionFailure(error), executionId } });
    } finally {
      this.busy.delete(buttonId);
      this.publish({});
    }
  }

  cancelApproval = (): void => {
    if (this.state.approvalBusy) return;
    this.reviewSequence++;
    this.closeReview();
  };

  private closeReview(): void {
    const trigger = this.focusReturn;
    this.focusReturn = undefined;
    this.publish({ pending: undefined, approvalError: undefined });
    requestAnimationFrame(() => { if (trigger?.isConnected) trigger.focus(); });
  }

  approveAndRun = async (): Promise<void> => {
    const pending = this.state.pending;
    if (!pending || this.state.approvalBusy || this.busy.has(pending.buttonId)) return;
    const sequence = this.reviewSequence;
    let executionId: string | undefined;
    this.busy.add(pending.buttonId);
    this.publish({ approvalBusy: true, approvalError: undefined });
    try {
      await this.engine.approveLiveAuthorization(pending.buttonId, pending.snapshot);
      await this.engine.reload();
      const current = await this.engine.getLiveAuthorization(pending.buttonId);
      if (sequence !== this.reviewSequence || current.status !== "approved" ||
          !snapshotsMatch(pending.snapshot, current.snapshot)) {
        throw new WorkflowAuthorizationError("WORKFLOW_REVISION_CHANGED", "Review the current revision.");
      }
      this.closeReview();
      await this.execute(pending.buttonId, current.snapshot, current.grant.id, pending.timeoutMs,
        (id) => { executionId = id; });
    } catch (error) {
      wbLogger.warn("Button approval failed", {
        errorName: safeLogErrorName(error),
        ...(error instanceof NativeExecutionError || error instanceof WorkflowAuthorizationError ? { code: error.code } : {}),
      });
      const message = presentExecutionFailure(error, true);
      this.publish({ approvalError: message, status: { tone: "error", message, executionId } });
    } finally {
      this.busy.delete(pending.buttonId);
      this.publish({ approvalBusy: false });
    }
  };

  private async execute(buttonId: string, snapshot: LiveAuthorizationSnapshot, grantId: string, timeoutMs: number,
    recordIdentity: (id: string) => void) {
    const id = this.nextId();
    recordIdentity(id);
    this.publish({ status: { tone: "info", message: "Live execution is in progress.", executionId: id } });
    await this.engine.executeButton(buttonId, {
      mode: "live", executionId: id, projectTagId: null,
      expectedAuthorizationSnapshot: snapshot, expectedGrantId: grantId,
      triggerSource: "button-list", timeoutMs,
    });
    this.publish({ status: presentTerminalExecution(await this.readExecution(id), id, snapshot) });
  }

  async retry(executionId: string, timeoutMs: number, trigger?: HTMLElement): Promise<void> {
    try {
      const prior = await getStoredExecution(executionId);
      if (!prior || prior.status === "running" || prior.needsReview || !prior.buttonId) {
        this.publish({ status: { tone: "error", message: "Retry is unavailable for this record. Select a current saved button in the editor." } });
        return;
      }
      // Only its saved button identity is carried forward. Never old authority,
      // inputs, a native token, an old revision, or an interrupted cursor.
      await this.requestRun(prior.buttonId, timeoutMs, trigger);
    } catch { this.publish({ status: { tone: "error", message: "History could not be loaded for retry." } }); }
  }
}

let coordinator: ExecutionCoordinator | undefined;
export function getExecutionCoordinator(): ExecutionCoordinator {
  coordinator ??= new ExecutionCoordinator(createButtonEngine());
  return coordinator;
}

/** Isolated tests only; never discards a production session. */
export function resetExecutionCoordinatorForTest(): void { coordinator = undefined; }
