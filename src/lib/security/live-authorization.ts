import type { ExecutionValidationIssue } from "../engine/preflight";
import type { Capability } from "../engine/capabilities";
import type { WorkflowCapabilityGrant } from "./capability-grant-schema";
import type { LiveAuthorizationSnapshot } from "./workflow-revision";

export const AUTHORIZATION_ERROR_CODES = [
  "WORKFLOW_APPROVAL_REQUIRED",
  "WORKFLOW_GRANT_STALE",
  "WORKFLOW_GRANT_REVOKED",
  "WORKFLOW_GRANT_MALFORMED",
  "WORKFLOW_REVISION_CHANGED",
] as const;

export type AuthorizationErrorCode =
  (typeof AUTHORIZATION_ERROR_CODES)[number];

export type LiveAuthorizationResult =
  | {
      status: "approved";
      snapshot: LiveAuthorizationSnapshot;
      grant: WorkflowCapabilityGrant;
    }
  | {
      status: "approval_required";
      code: Exclude<AuthorizationErrorCode, "WORKFLOW_REVISION_CHANGED">;
      reason: "missing" | "stale" | "revoked" | "malformed" | "scope_mismatch";
      snapshot: LiveAuthorizationSnapshot;
      missingCapabilities: Capability[];
    }
  | {
      status: "invalid";
      validationIssues: ExecutionValidationIssue[];
    };

export class WorkflowAuthorizationError extends Error {
  constructor(
    readonly code: AuthorizationErrorCode,
    message: string,
    readonly snapshot?: LiveAuthorizationSnapshot,
    readonly missingCapabilities: Capability[] = [],
  ) {
    super(message);
    this.name = "WorkflowAuthorizationError";
  }
}

export class WorkflowApprovalRequiredError extends WorkflowAuthorizationError {
  constructor(
    snapshot: LiveAuthorizationSnapshot,
    missingCapabilities: Capability[],
  ) {
    super(
      "WORKFLOW_APPROVAL_REQUIRED",
      "Approval is required for this exact workflow revision",
      snapshot,
      missingCapabilities,
    );
    this.name = "WorkflowApprovalRequiredError";
  }
}

export class WorkflowGrantStaleError extends WorkflowAuthorizationError {
  constructor(snapshot: LiveAuthorizationSnapshot) {
    super(
      "WORKFLOW_GRANT_STALE",
      "The stored approval does not match this executable revision",
      snapshot,
    );
    this.name = "WorkflowGrantStaleError";
  }
}

export class WorkflowGrantRevokedError extends WorkflowAuthorizationError {
  constructor(snapshot: LiveAuthorizationSnapshot) {
    super(
      "WORKFLOW_GRANT_REVOKED",
      "The approval for this executable revision was revoked",
      snapshot,
    );
    this.name = "WorkflowGrantRevokedError";
  }
}

export class WorkflowRevisionChangedError extends WorkflowAuthorizationError {
  constructor(snapshot: LiveAuthorizationSnapshot) {
    super(
      "WORKFLOW_REVISION_CHANGED",
      "The workflow changed while approval was being reviewed",
      snapshot,
    );
    this.name = "WorkflowRevisionChangedError";
  }
}

export function snapshotsMatch(
  left: LiveAuthorizationSnapshot,
  right: LiveAuthorizationSnapshot,
): boolean {
  return (
    left.subjectType === right.subjectType &&
    left.subjectId === right.subjectId &&
    left.revisionHash === right.revisionHash &&
    left.requiredCapabilities.length === right.requiredCapabilities.length &&
    left.requiredCapabilities.every(
      (capability, index) => capability === right.requiredCapabilities[index],
    )
  );
}

export function authorizationResultError(
  result: Exclude<LiveAuthorizationResult, { status: "approved" }>,
): Error {
  if (result.status === "invalid") {
    return new Error(
      result.validationIssues.map((issue) => issue.message).join("; "),
    );
  }
  switch (result.code) {
    case "WORKFLOW_GRANT_STALE":
      return new WorkflowGrantStaleError(result.snapshot);
    case "WORKFLOW_GRANT_REVOKED":
      return new WorkflowGrantRevokedError(result.snapshot);
    case "WORKFLOW_GRANT_MALFORMED":
      return new WorkflowAuthorizationError(
        result.code,
        "Stored workflow approvals are malformed",
        result.snapshot,
        result.missingCapabilities,
      );
    default:
      return new WorkflowApprovalRequiredError(
        result.snapshot,
        result.missingCapabilities,
      );
  }
}
