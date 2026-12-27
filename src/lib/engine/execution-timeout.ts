/**
 * One bounded wall-clock budget for a live workflow execution.  The value is
 * deliberately shared by the UI, Job Monitor record, native session, and
 * runner; callers must never silently clamp a value the user reviewed.
 */
export const MIN_EXECUTION_TIMEOUT_MS = 1_000;
export const MAX_EXECUTION_TIMEOUT_MS = 600_000;
export const MIN_CANCEL_POLL_MS = 25;
export const MAX_CANCEL_POLL_MS = 1_000;

// Preserve the established native-session ceiling for omitted live requests.
// Per-execution callers may choose any strict value in the documented range.
export const DEFAULT_EXECUTION_TIMEOUT_MS = 120_000;

export class ExecutionTimeoutError extends Error {
  readonly name = "ExecutionTimeoutError";
  readonly code = "INVALID_EXECUTION_TIMEOUT" as const;

  constructor(message: string) {
    super(message);
  }
}

export function resolveExecutionTimeoutMs(value?: number): number {
  // Only an omitted field receives the normal application default. Runtime
  // callers can bypass TypeScript, so null and every other malformed value
  // must fail closed rather than being silently treated as an omission.
  const resolved = value === undefined ? DEFAULT_EXECUTION_TIMEOUT_MS : value;
  if (
    !Number.isInteger(resolved) ||
    resolved < MIN_EXECUTION_TIMEOUT_MS ||
    resolved > MAX_EXECUTION_TIMEOUT_MS
  ) {
    throw new ExecutionTimeoutError(
      `Execution timeout must be a whole number from ${MIN_EXECUTION_TIMEOUT_MS} to ${MAX_EXECUTION_TIMEOUT_MS} milliseconds.`,
    );
  }
  return resolved;
}

/**
 * Cancellation polling is internal execution control, not a user-selected
 * delay. Keep it short and bounded so a caller cannot turn a cancellation
 * request into an unbounded wait.
 */
export function resolveExecutionCancelPollMs(value?: number): number {
  const resolved = value === undefined ? 200 : value;
  if (
    !Number.isInteger(resolved) ||
    resolved < 1 ||
    resolved > MAX_CANCEL_POLL_MS
  ) {
    throw new ExecutionTimeoutError(
      `Cancellation polling must be a whole number from 1 to ${MAX_CANCEL_POLL_MS} milliseconds.`,
    );
  }
  return Math.max(MIN_CANCEL_POLL_MS, resolved);
}

export function formatExecutionTimeout(timeoutMs: number): string {
  const seconds = timeoutMs / 1_000;
  return seconds % 60 === 0
    ? `${seconds / 60} minute${seconds === 60 ? "" : "s"}`
    : `${seconds} seconds`;
}
