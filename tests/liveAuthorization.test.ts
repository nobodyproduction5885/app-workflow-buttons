import { describe, expect, it } from "vitest";
import {
  AUTHORIZATION_ERROR_CODES,
  WorkflowApprovalRequiredError,
  WorkflowAuthorizationError,
  WorkflowGrantRevokedError,
  WorkflowGrantStaleError,
  WorkflowRevisionChangedError,
  authorizationResultError,
  snapshotsMatch,
  type LiveAuthorizationResult,
} from "../src/lib/security/live-authorization";
import type { WorkflowCapabilityGrant } from "../src/lib/security/capability-grant-schema";
import type { LiveAuthorizationSnapshot } from "../src/lib/security/workflow-revision";

const revisionA = `wb1:${"a".repeat(64)}`;

function snapshot(
  overrides: Partial<LiveAuthorizationSnapshot> = {},
): LiveAuthorizationSnapshot {
  return {
    subjectType: "workflow",
    subjectId: "workflow-1",
    displayName: "Daily report",
    revisionHash: revisionA,
    requiredCapabilities: ["keyboard.input", "window.inspect"],
    ...overrides,
  };
}

function grant(
  authorizationSnapshot = snapshot(),
): WorkflowCapabilityGrant {
  return {
    schemaVersion: 1,
    id: "grant-1",
    subjectType: authorizationSnapshot.subjectType,
    subjectId: authorizationSnapshot.subjectId,
    revisionHash: authorizationSnapshot.revisionHash,
    capabilities: authorizationSnapshot.requiredCapabilities,
    approvedAt: "2026-07-23T12:00:00.000Z",
    source: "local-user",
  };
}

describe("authorization errors", () => {
  it("publishes every stable authorization error code", () => {
    expect(AUTHORIZATION_ERROR_CODES).toEqual([
      "WORKFLOW_APPROVAL_REQUIRED",
      "WORKFLOW_GRANT_STALE",
      "WORKFLOW_GRANT_REVOKED",
      "WORKFLOW_GRANT_MALFORMED",
      "WORKFLOW_REVISION_CHANGED",
    ]);
  });

  it("constructs the base typed error with authorization metadata", () => {
    const authorizationSnapshot = snapshot();
    const error = new WorkflowAuthorizationError(
      "WORKFLOW_GRANT_MALFORMED",
      "Stored grants are malformed",
      authorizationSnapshot,
      ["window.inspect"],
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "WorkflowAuthorizationError",
      message: "Stored grants are malformed",
      code: "WORKFLOW_GRANT_MALFORMED",
      snapshot: authorizationSnapshot,
      missingCapabilities: ["window.inspect"],
    });
  });

  it("constructs approval-required errors with the exact missing scope", () => {
    const authorizationSnapshot = snapshot();
    const error = new WorkflowApprovalRequiredError(authorizationSnapshot, [
      "keyboard.input",
    ]);

    expect(error).toBeInstanceOf(WorkflowAuthorizationError);
    expect(error).toMatchObject({
      name: "WorkflowApprovalRequiredError",
      code: "WORKFLOW_APPROVAL_REQUIRED",
      snapshot: authorizationSnapshot,
      missingCapabilities: ["keyboard.input"],
    });
  });

  it.each([
    [
      WorkflowGrantStaleError,
      "WorkflowGrantStaleError",
      "WORKFLOW_GRANT_STALE",
    ],
    [
      WorkflowGrantRevokedError,
      "WorkflowGrantRevokedError",
      "WORKFLOW_GRANT_REVOKED",
    ],
    [
      WorkflowRevisionChangedError,
      "WorkflowRevisionChangedError",
      "WORKFLOW_REVISION_CHANGED",
    ],
  ] as const)(
    "constructs %s with its stable code",
    (ErrorConstructor, name, code) => {
      const authorizationSnapshot = snapshot();
      const error = new ErrorConstructor(authorizationSnapshot);

      expect(error).toBeInstanceOf(WorkflowAuthorizationError);
      expect(error).toMatchObject({
        name,
        code,
        snapshot: authorizationSnapshot,
        missingCapabilities: [],
      });
    },
  );
});

describe("snapshotsMatch", () => {
  it("matches exact executable identity and ignores presentation-only names", () => {
    expect(
      snapshotsMatch(snapshot(), snapshot({ displayName: "Renamed workflow" })),
    ).toBe(true);
  });

  it.each([
    [{ subjectType: "button-actions" as const }, "subject type"],
    [{ subjectId: "workflow-2" }, "subject id"],
    [{ revisionHash: `wb1:${"b".repeat(64)}` }, "revision hash"],
    [{ requiredCapabilities: ["keyboard.input"] }, "capability count"],
    [
      { requiredCapabilities: ["window.inspect", "keyboard.input"] },
      "capability order",
    ],
    [
      { requiredCapabilities: ["keyboard.input", "window.control"] },
      "capability value",
    ],
  ] as const)("rejects a different %s", (overrides) => {
    expect(
      snapshotsMatch(
        snapshot(),
        snapshot(
          overrides as Partial<LiveAuthorizationSnapshot>,
        ),
      ),
    ).toBe(false);
  });
});

describe("authorizationResultError", () => {
  it("keeps approved results outside the error-conversion input boundary", () => {
    type ApprovedResult = Extract<
      LiveAuthorizationResult,
      { status: "approved" }
    >;
    type ConverterInput = Parameters<typeof authorizationResultError>[0];
    const approvedIsExcluded: ApprovedResult extends ConverterInput
      ? false
      : true = true;
    const authorizationSnapshot = snapshot();
    const approved: ApprovedResult = {
      status: "approved",
      snapshot: authorizationSnapshot,
      grant: grant(authorizationSnapshot),
    };

    expect(approved.status).toBe("approved");
    expect(approvedIsExcluded).toBe(true);
  });

  it("converts invalid validation output to a readable error", () => {
    const error = authorizationResultError({
      status: "invalid",
      validationIssues: [
        { code: "workflow.invalid", message: "Entry is missing" },
        {
          code: "workflow.missing_target",
          message: "Operation target is missing",
          opId: "op-1",
        },
      ],
    });

    expect(error).toEqual(
      new Error("Entry is missing; Operation target is missing"),
    );
  });

  it("converts approval-required output with the exact missing scope", () => {
    const authorizationSnapshot = snapshot();
    const error = authorizationResultError({
      status: "approval_required",
      code: "WORKFLOW_APPROVAL_REQUIRED",
      reason: "scope_mismatch",
      snapshot: authorizationSnapshot,
      missingCapabilities: ["window.inspect"],
    });

    expect(error).toBeInstanceOf(WorkflowApprovalRequiredError);
    expect(error).toMatchObject({
      code: "WORKFLOW_APPROVAL_REQUIRED",
      snapshot: authorizationSnapshot,
      missingCapabilities: ["window.inspect"],
    });
  });

  it("converts stale output to its typed error", () => {
    const error = authorizationResultError({
      status: "approval_required",
      code: "WORKFLOW_GRANT_STALE",
      reason: "stale",
      snapshot: snapshot(),
      missingCapabilities: [],
    });

    expect(error).toBeInstanceOf(WorkflowGrantStaleError);
    expect(error).toMatchObject({ code: "WORKFLOW_GRANT_STALE" });
  });

  it("converts revoked output to its typed error", () => {
    const error = authorizationResultError({
      status: "approval_required",
      code: "WORKFLOW_GRANT_REVOKED",
      reason: "revoked",
      snapshot: snapshot(),
      missingCapabilities: [],
    });

    expect(error).toBeInstanceOf(WorkflowGrantRevokedError);
    expect(error).toMatchObject({ code: "WORKFLOW_GRANT_REVOKED" });
  });

  it("converts malformed storage output without losing metadata", () => {
    const authorizationSnapshot = snapshot();
    const error = authorizationResultError({
      status: "approval_required",
      code: "WORKFLOW_GRANT_MALFORMED",
      reason: "malformed",
      snapshot: authorizationSnapshot,
      missingCapabilities: ["keyboard.input"],
    });

    expect(error).toBeInstanceOf(WorkflowAuthorizationError);
    expect(error).toMatchObject({
      name: "WorkflowAuthorizationError",
      code: "WORKFLOW_GRANT_MALFORMED",
      message: "Stored workflow approvals are malformed",
      snapshot: authorizationSnapshot,
      missingCapabilities: ["keyboard.input"],
    });
  });
});
