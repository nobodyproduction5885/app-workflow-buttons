const SAFE_ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "WorkflowAuthorizationError",
  "WorkflowApprovalRequiredError",
  "WorkflowGrantStaleError",
  "WorkflowGrantRevokedError",
  "WorkflowRevisionChangedError",
  "WorkflowGrantMalformedError",
  "WorkflowRevisionError",
  "CanonicalJsonError",
  "WorkflowOpError",
  "GlobalHotkeyRateLimitError",
]);

/**
 * Returns only reviewed, stable error class names for logs.
 *
 * Error messages and caller-controlled `Error.name` values can contain
 * workflow inputs or secrets, so unknown names collapse to a fixed label.
 */
export function safeLogErrorName(error: unknown): string {
  return error instanceof Error && SAFE_ERROR_NAMES.has(error.name)
    ? error.name
    : "Error";
}
