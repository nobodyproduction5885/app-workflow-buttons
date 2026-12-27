import { useState, useSyncExternalStore } from "react";
import {
  formatExecutionTimeout,
  getActiveExecutionsSnapshot,
  requestExecutionCancellation,
  subscribeToActiveExecutions,
} from "../lib/engine";
import { abbreviateRevision } from "../lib/security";

function cancellationMessage(outcome: string): string {
  switch (outcome) {
    case "accepted":
    case "already_requested":
      return "Cancellation requested. Waiting for the runner to finish cleanup.";
    case "already_terminal":
      return "This execution already reached a terminal result.";
    case "not_found":
      return "This execution is no longer active.";
    case "not_cancellable":
      return "This execution is no longer cancellable because it reached a terminal result.";
    case "native_cancel_failed":
      return "Cancellation could not close the native session. The execution remains visible while it is active.";
    case "cancellation_failed":
      return "Cancellation could not be confirmed. The execution remains visible while it is active.";
    default:
      return "Cancellation could not be confirmed. The execution remains visible while it is active.";
  }
}

/**
 * Shared control for every engine-originated live execution. The registry
 * exposes no native token, and this component never guesses an execution id.
 */
export function ActiveExecutionControl(): React.JSX.Element | null {
  const executions = useSyncExternalStore(
    subscribeToActiveExecutions,
    getActiveExecutionsSnapshot,
    getActiveExecutionsSnapshot,
  );
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [feedback, setFeedback] = useState<Record<string, string>>({});

  if (!executions.length) return null;

  return (
    <section className="active-executions" aria-labelledby="active-executions-heading">
      <h2 id="active-executions-heading">Active executions</h2>
      {executions.map((execution) => (
        <article key={execution.executionId} className="active-execution">
          <dl>
            <div>
              <dt>{execution.kind === "workflow" ? "Workflow" : "Button actions"}</dt>
              <dd>{execution.displayName}</dd>
            </div>
            <div>
              <dt>Execution ID</dt>
              <dd>
                <code>{execution.executionId}</code>
              </dd>
            </div>
            <div>
              <dt>Revision</dt>
              <dd>
                <code>{abbreviateRevision(execution.revisionHash)}</code>
              </dd>
            </div>
            <div>
              <dt>Timeout</dt>
              <dd>{formatExecutionTimeout(execution.timeoutMs)}</dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd>Running</dd>
            </div>
          </dl>
          <button
            type="button"
            className="active-execution__cancel"
            disabled={pendingIds.has(execution.executionId)}
            onClick={() => {
              setPendingIds((current) => {
                const next = new Set(current);
                next.add(execution.executionId);
                return next;
              });
              void requestExecutionCancellation(execution.executionId)
                .then((result) => {
                  setFeedback((current) => ({
                    ...current,
                    [execution.executionId]: cancellationMessage(result.outcome),
                  }));
                })
                .catch(() => {
                  setFeedback((current) => ({
                    ...current,
                    [execution.executionId]: cancellationMessage("cancellation_failed"),
                  }));
                })
                .finally(() => {
                  setPendingIds((current) => {
                    const next = new Set(current);
                    next.delete(execution.executionId);
                    return next;
                  });
                });
            }}
          >
            {pendingIds.has(execution.executionId)
              ? "Cancelling…"
              : execution.kind === "workflow"
                ? `Cancel execution ${execution.executionId} for ${execution.displayName}`
                : `Cancel button actions execution ${execution.executionId} for ${execution.displayName}`}
          </button>
          {feedback[execution.executionId] ? (
            <p role="status" aria-live="polite" className="active-execution__status">
              {feedback[execution.executionId]}
            </p>
          ) : null}
        </article>
      ))}
    </section>
  );
}
