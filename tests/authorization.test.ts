import { beforeEach, describe, expect, it, vi } from "vitest";
import { ButtonEngine } from "../src/lib/engine/engine";
import { DEFAULT_EXECUTION_TIMEOUT_MS } from "../src/lib/engine/execution-timeout";
import {
  beginAuthorizationInputsMutation,
  notifyAuthorizationInputsChanged,
  NativeExecutionError,
  WorkflowApprovalRequiredError,
  type WorkflowCapabilityGrant,
} from "../src/lib/security";
import type {
  IButtonStore,
  IEventLogger,
  IPatternMiner,
  PlatformAPI,
} from "../src/lib/engine/interfaces";
import type { ButtonCollection } from "../src/lib/core";
import type { ICapabilityGrantService } from "../src/services/capabilityGrantService";
import { addNativeSessionFixture } from "./helpers/nativeSessionFixture";
import {
  requestExecutionCancellation,
  resetActiveExecutionsForTest,
} from "../src/lib/engine/execution-control";

vi.mock("../src/lib/job-monitor-bridge", () => ({
  generateWorkflowJobId: vi.fn(() => "job-authorization"),
  createWorkflowJob: vi.fn(
    async (input?: { jobId?: string }) => input?.jobId ?? "job-authorization",
  ),
  appendWorkflowLog: vi.fn(async () => undefined),
  completeWorkflowJob: vi.fn(async (_id: string, status: string) => ({ success: "completed", error: "failed", cancelled: "cancelled", timeout: "timed_out" })[status]),
  cancelWorkflowJob: vi.fn(async () => ({
    outcome: "accepted",
    status: "running",
  })),
  isWorkflowJobCancellationRequested: vi.fn(async () => false),
}));

vi.mock("../src/services/workflowService", () => ({
  WorkflowService: {
    getExecution: vi.fn(async () => undefined),
    startExecution: vi.fn(
      async (_workflowId: string, input?: { instanceId?: string }) => ({
        workflowId: "workflow",
        instanceId: input?.instanceId ?? "job-authorization",
        variables: new Map(),
        startedAt: "2026-07-23T00:00:00.000Z",
        status: "running",
      }),
    ),
    updateExecution: vi.fn(async () => true),
  },
}));

import {
  appendWorkflowLog,
  completeWorkflowJob,
  createWorkflowJob,
} from "../src/lib/job-monitor-bridge";
import { WorkflowService } from "../src/services/workflowService";

function createPlatform(): PlatformAPI {
  return addNativeSessionFixture({
    keyboard: { sendKeystrokes: vi.fn(async () => undefined) },
    mouse: {
      move: vi.fn(async () => undefined),
      click: vi.fn(async () => undefined),
    },
    window: {
      focusWindow: vi.fn(async () => undefined),
      snapWindow: vi.fn(async () => undefined),
      resizeWindow: vi.fn(async () => undefined),
      getActiveWindowContext: vi.fn(async () => ({ processName: "test.exe" })),
    },
    process: {
      launchApp: vi.fn(async () => undefined),
      runCommand: vi.fn(async () => undefined),
    },
    clipboard: {
      setText: vi.fn(async () => undefined),
      getText: vi.fn(async () => ""),
    },
    http: {
      request: vi.fn(async () => ({ status: 200, body: null, headers: {} })),
    },
  });
}

const actionCollection: ButtonCollection = {
  id: "collection",
  name: "Authorization",
  isSystem: false,
  buttons: [
    {
      id: "button",
      title: "Type",
      icon: "keyboard",
      triggers: [],
      context: { type: "global" },
      isEnabled: true,
      actions: [{ type: "keystrokes", sequence: "hello" }],
    },
  ],
};

const workflowCollection: ButtonCollection = {
  id: "workflow-collection",
  name: "Workflow Authorization",
  isSystem: false,
  buttons: [
    {
      id: "workflow-button",
      title: "Data workflow",
      icon: "automation",
      triggers: [],
      context: { type: "global" },
      isEnabled: true,
      workflow: { id: "workflow" },
    },
  ],
  workflows: [
    {
      id: "workflow",
      name: "Data workflow",
      variables: [],
      entryOpId: "assign",
      ops: [
        {
          id: "assign",
          kind: "assign",
          inputs: { value: { type: "literal", value: "safe" } },
          next: null,
        },
      ],
    },
  ],
};

function createHarness(collection: ButtonCollection = actionCollection) {
  let currentCollection = structuredClone(collection);
  const grants: WorkflowCapabilityGrant[] = [];
  const audit = vi.fn();
  const store: IButtonStore = {
    getCollections: vi.fn(async () => [structuredClone(currentCollection)]),
    getCollection: vi.fn(async () => undefined),
    saveCollection: vi.fn(async () => undefined),
    deleteCollection: vi.fn(async () => undefined),
  };
  const eventLogger: IEventLogger = {
    log: vi.fn(async () => undefined),
    getRecentEvents: vi.fn(async () => []),
  };
  const patternMiner: IPatternMiner = {
    analyzeRecentEvents: vi.fn(async () => []),
  };
  const grantService: ICapabilityGrantService = {
    listGrants: vi.fn(async () => structuredClone(grants)),
    findActiveGrant: vi.fn(async () => null),
    approveGrant: vi.fn(async (input) => {
      const grant: WorkflowCapabilityGrant = {
        schemaVersion: 1,
        id: `grant-${grants.length + 1}`,
        ...input,
        approvedAt: "2026-07-23T00:00:00.000Z",
        source: "local-user",
      };
      grants.push(grant);
      return grant;
    }),
    revokeGrant: vi.fn(async () => false),
    pruneInvalidGrants: vi.fn(async () => 0),
    recordAuditEvent: audit,
  };
  const platform = createPlatform();
  const engine = new ButtonEngine(
    platform,
    store,
    eventLogger,
    patternMiner,
    grantService,
  );
  return {
    engine,
    platform,
    store,
    eventLogger,
    grantService,
    grants,
    audit,
    setCollection(next: ButtonCollection) {
      currentCollection = structuredClone(next);
    },
  };
}

function grantFor(
  snapshot: Exclude<
    Awaited<ReturnType<ButtonEngine["getLiveAuthorization"]>>,
    { status: "invalid" }
  >["snapshot"],
  capabilities = snapshot.requiredCapabilities,
): WorkflowCapabilityGrant {
  return {
    schemaVersion: 1,
    id: "grant",
    subjectType: snapshot.subjectType,
    subjectId: snapshot.subjectId,
    revisionHash: snapshot.revisionHash,
    capabilities,
    approvedAt: "2026-07-23T00:00:00.000Z",
    source: "local-user",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetActiveExecutionsForTest();
});

describe("live authorization ordering", () => {
  it("denies legacy/default live execution before every side effect", async () => {
    const harness = createHarness();
    await harness.engine.load();

    await expect(harness.engine.executeButton("button")).rejects.toBeInstanceOf(
      WorkflowApprovalRequiredError,
    );

    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).not.toHaveBeenCalled();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("denies a workflow-backed button before window, event, job, run, or platform effects", async () => {
    const harness = createHarness(workflowCollection);
    await harness.engine.load();

    await expect(
      harness.engine.executeButton("workflow-button", { mode: "live" }),
    ).rejects.toBeInstanceOf(WorkflowApprovalRequiredError);

    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).not.toHaveBeenCalled();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    for (const api of [
      harness.platform.keyboard.sendKeystrokes,
      harness.platform.mouse.move,
      harness.platform.mouse.click,
      harness.platform.window.focusWindow,
      harness.platform.window.snapWindow,
      harness.platform.window.resizeWindow,
      harness.platform.process.launchApp,
      harness.platform.process.runCommand,
      harness.platform.clipboard.setText,
      harness.platform.clipboard.getText,
      harness.platform.http.request,
    ]) {
      expect(api).not.toHaveBeenCalled();
    }
  });

  it.each(["validate", "simulate"] as const)(
    "%s neither reads nor writes grants",
    async (mode) => {
      const harness = createHarness();
      await harness.engine.load();
      const result = await harness.engine.executeButton("button", { mode });
      expect(result.valid).toBe(true);
      expect(harness.grantService.listGrants).not.toHaveBeenCalled();
      expect(harness.grantService.approveGrant).not.toHaveBeenCalled();
      expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
      expect(harness.eventLogger.log).not.toHaveBeenCalled();
      expect(createWorkflowJob).not.toHaveBeenCalled();
      expect(WorkflowService.startExecution).not.toHaveBeenCalled();
      expect(harness.platform.nativeSessions?.begin).not.toHaveBeenCalled();
    },
  );

  it("executes only after an exact active grant and records metadata", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    expect(pending.status).toBe("approval_required");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));

    await harness.engine.executeButton("button", { mode: "live" });

    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          buttonId: "button",
          revisionHash: pending.snapshot.revisionHash,
          grantId: "grant",
          requiredCapabilities: ["keyboard.input"],
          nativeExecutionId: "job-authorization",
        },
      }),
    );
    expect(harness.platform.keyboard.sendKeystrokes).toHaveBeenCalledWith(
      "hello",
    );
    expect(harness.platform.nativeSessions?.begin).toHaveBeenCalledOnce();
    expect(harness.platform.nativeSessions?.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedButtonId: "button",
        requestedTtlMs: DEFAULT_EXECUTION_TIMEOUT_MS,
      }),
    );
    expect(harness.platform.nativeSessions?.revalidate).toHaveBeenCalled();
    expect(harness.platform.nativeSessions?.close).toHaveBeenCalledOnce();
    expect(harness.platform.nativeSessions?.cancel).not.toHaveBeenCalled();
    expect(
      vi.mocked(harness.platform.nativeSessions!.begin).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(harness.eventLogger.log).mock.invocationCallOrder[0]!,
    );
  });

  it("does not let the startup callback mutate bound audit authority", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));

    await harness.engine.executeButton("button", {
      mode: "live",
      onLiveAuthorized: (snapshot, grant) => {
        snapshot.revisionHash = `wb1:${"f".repeat(64)}`;
        snapshot.requiredCapabilities.splice(0);
        grant.id = "forged-callback-grant";
      },
    });

    expect(harness.eventLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          revisionHash: pending.snapshot.revisionHash,
          grantId: "grant",
          requiredCapabilities: ["keyboard.input"],
        }),
      }),
    );
  });

  it("records a denied native context attempt before any startup callback or effects", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    vi.mocked(harness.platform.nativeSessions!.begin).mockRejectedValueOnce(
      new NativeExecutionError("CONTEXT_MISMATCH"),
    );
    const onLiveAuthorized = vi.fn();

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        onLiveAuthorized,
      }),
    ).rejects.toMatchObject({ code: "CONTEXT_MISMATCH" });
    expect(onLiveAuthorized).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).toHaveBeenCalledOnce();
    expect(completeWorkflowJob).toHaveBeenCalledOnce();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("rejects an explicit null timeout before authorization or side effects", async () => {
    const harness = createHarness();
    await harness.engine.load();

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        timeoutMs: null as unknown as number,
      }),
    ).rejects.toMatchObject({ code: "INVALID_EXECUTION_TIMEOUT" });

    expect(harness.grantService.listGrants).not.toHaveBeenCalled();
    expect(harness.platform.nativeSessions?.begin).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).not.toHaveBeenCalled();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("cancels an action-only execution through its exact session before a later action can run", async () => {
    const harness = createHarness({
      ...actionCollection,
      buttons: [
        {
          ...actionCollection.buttons![0]!,
          actions: [
            { type: "delay", ms: 10_000 },
            { type: "keystrokes", sequence: "must-not-run" },
          ],
        },
      ],
    });
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    let cancellation: Promise<unknown> | undefined;

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        executionId: "action-cancel-exact",
        timeoutMs: 5_000,
        onLiveAuthorized: () => {
          cancellation = requestExecutionCancellation("action-cancel-exact");
        },
      }),
    ).rejects.toMatchObject({ code: "SESSION_CANCELLED" });

    await expect(cancellation).resolves.toMatchObject({ outcome: "accepted" });
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalledOnce();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(createWorkflowJob).toHaveBeenCalledOnce();
    expect(completeWorkflowJob).toHaveBeenCalledOnce();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
  });

  it("records an exact workflow cancellation before the first operation as cancelled", async () => {
    const harness = createHarness(workflowCollection);
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("workflow-button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    let cancellation: Promise<unknown> | undefined;

    await expect(
      harness.engine.executeButton("workflow-button", {
        mode: "live",
        executionId: "workflow-pre-op-cancel",
        onLiveAuthorized: () => {
          cancellation = requestExecutionCancellation("workflow-pre-op-cancel");
        },
      }),
    ).rejects.toMatchObject({ code: "SESSION_CANCELLED" });

    await expect(cancellation).resolves.toMatchObject({ outcome: "accepted" });
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalledOnce();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
    expect(completeWorkflowJob).toHaveBeenCalledWith(
      "workflow-pre-op-cancel",
      "cancelled",
      "SESSION_CANCELLED",
    );
    expect(appendWorkflowLog).toHaveBeenCalledWith(
      "workflow-pre-op-cancel",
      "warn",
      "workflow_cancelled",
      { errorType: "cancelled", errorCode: "SESSION_CANCELLED" },
    );
    expect(WorkflowService.updateExecution).toHaveBeenCalledWith(
      "workflow-pre-op-cancel",
      expect.objectContaining({
        status: "cancelled",
        errorMessage: "Workflow cancelled",
      }),
    );
  });

  it("times out an action-only wait before a later native effect can run", async () => {
    const harness = createHarness({
      ...actionCollection,
      buttons: [
        {
          ...actionCollection.buttons![0]!,
          actions: [
            { type: "delay", ms: 10_000 },
            { type: "keystrokes", sequence: "must-not-run" },
          ],
        },
      ],
    });
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        executionId: "action-timeout-exact",
        timeoutMs: 1_000,
        cancelPollMs: 25,
      }),
    ).rejects.toMatchObject({ code: "TIMEOUT" });

    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalledOnce();
    expect(harness.platform.nativeSessions?.close).toHaveBeenCalledOnce();
    expect(createWorkflowJob).toHaveBeenCalledOnce();
    expect(completeWorkflowJob).toHaveBeenCalledOnce();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
  });

  it("records a metadata-only terminal attempt when native consent is denied", async () => {
    const harness = createHarness(workflowCollection);
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("workflow-button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    vi.mocked(harness.platform.nativeSessions!.begin).mockRejectedValueOnce(
      new NativeExecutionError("NATIVE_CONSENT_DENIED"),
    );
    const onLiveAuthorized = vi.fn();

    await expect(
      harness.engine.executeButton("workflow-button", {
        mode: "live",
        onLiveAuthorized,
      }),
    ).rejects.toMatchObject({ code: "NATIVE_CONSENT_DENIED" });

    expect(onLiveAuthorized).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: "job-authorization",
        buttonId: "workflow-button",
        workflowId: "workflow",
        revisionHash: pending.snapshot.revisionHash,
        grantId: "grant",
      }),
    );
    expect(WorkflowService.startExecution).toHaveBeenCalledWith(
      "workflow",
      expect.objectContaining({ instanceId: "job-authorization" }),
    );
    expect(appendWorkflowLog).toHaveBeenCalledWith(
      "job-authorization",
      "warn",
      "native_consent_denied",
      {
        errorType: "native_consent_denied",
        errorCode: "NATIVE_CONSENT_DENIED",
      },
    );
    expect(completeWorkflowJob).toHaveBeenCalledWith(
      "job-authorization",
      "error",
      "NATIVE_CONSENT_DENIED",
    );
    expect(WorkflowService.updateExecution).toHaveBeenCalledWith(
      "job-authorization",
      {
        status: "failed",
        errorMessage: "Native authorization failed (NATIVE_CONSENT_DENIED)",
      },
    );
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(harness.platform.process.launchApp).not.toHaveBeenCalled();
  });

  it("rejects a different native button before callback or side effects", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const begin = vi.mocked(harness.platform.nativeSessions!.begin);
    const original = begin.getMockImplementation()!;
    begin.mockImplementationOnce(async (request) => ({
      ...(await original(request)),
      buttonId: "sibling-button",
    }));
    const onLiveAuthorized = vi.fn();

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        onLiveAuthorized,
      }),
    ).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalledOnce();
    expect(onLiveAuthorized).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("cleans up the native response execution id when the host mismatches it", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const begin = vi.mocked(harness.platform.nativeSessions!.begin);
    const original = begin.getMockImplementation()!;
    begin.mockImplementationOnce(async (request) => ({
      ...(await original(request)),
      executionId: "native-mismatch-execution",
    }));

    await expect(
      harness.engine.executeButton("button", { mode: "live" }),
    ).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalledWith({
      executionId: "native-mismatch-execution",
      sessionToken: "t".repeat(43),
    });
    expect(harness.platform.nativeSessions?.close).toHaveBeenCalledWith({
      executionId: "native-mismatch-execution",
      sessionToken: "t".repeat(43),
    });
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
  });

  it("cancels and closes when binding the native facade fails", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    vi.mocked(harness.platform.withNativeAuthorization!).mockImplementationOnce(
      () => {
        throw new Error("facade failed");
      },
    );

    await expect(
      harness.engine.executeButton("button", { mode: "live" }),
    ).rejects.toThrow("facade failed");
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalledOnce();
    expect(harness.platform.nativeSessions?.close).toHaveBeenCalledOnce();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
  });

  it("rejects mismatched native revalidation before startup or records", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const revalidate = vi.mocked(harness.platform.nativeSessions!.revalidate);
    const original = revalidate.getMockImplementation()!;
    revalidate.mockImplementationOnce(async (authorization) => ({
      ...(await original(authorization)),
      buttonId: "different-button",
    }));
    const onLiveAuthorized = vi.fn();

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        onLiveAuthorized,
      }),
    ).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    expect(onLiveAuthorized).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalled();
    expect(harness.platform.nativeSessions?.close).toHaveBeenCalled();
  });

  it("revalidates callback mutations before effect logging and terminalizes the attempt", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const revalidate = vi.mocked(harness.platform.nativeSessions!.revalidate);
    const original = revalidate.getMockImplementation()!;
    let calls = 0;
    revalidate.mockImplementation(async (authorization) => {
      calls += 1;
      if (calls >= 2) throw new NativeExecutionError("REVISION_MISMATCH");
      return original(authorization);
    });

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        onLiveAuthorized: () => notifyAuthorizationInputsChanged(),
      }),
    ).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).toHaveBeenCalledOnce();
    expect(completeWorkflowJob).toHaveBeenCalledOnce();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("polls native authority during an action wait without a mutation event", async () => {
    const delayedCollection = structuredClone(actionCollection);
    delayedCollection.buttons![0]!.actions = [
      { type: "delay", ms: 600 },
      { type: "keystrokes", sequence: "must-not-run" },
    ];
    const harness = createHarness(delayedCollection);
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const revalidate = vi.mocked(harness.platform.nativeSessions!.revalidate);
    const original = revalidate.getMockImplementation()!;
    let calls = 0;
    revalidate.mockImplementation(async (authorization) => {
      calls += 1;
      if (calls >= 5) throw new NativeExecutionError("SESSION_CANCELLED");
      return original(authorization);
    });

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        cancelPollMs: 20,
      }),
    ).rejects.toMatchObject({ code: "SESSION_CANCELLED" });
    expect(calls).toBeGreaterThanOrEqual(5);
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalled();
  });

  it("aborts a workflow wait and rejects with the typed authority failure", async () => {
    const waitingWorkflow = structuredClone(workflowCollection);
    waitingWorkflow.workflows![0]!.ops = [
      {
        id: "wait",
        kind: "wait",
        inputs: { ms: { type: "literal", value: 600 } },
        next: null,
      },
    ];
    waitingWorkflow.workflows![0]!.entryOpId = "wait";
    const harness = createHarness(waitingWorkflow);
    await harness.engine.load();
    const pending =
      await harness.engine.getLiveAuthorization("workflow-button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const revalidate = vi.mocked(harness.platform.nativeSessions!.revalidate);
    const original = revalidate.getMockImplementation()!;
    let invalidate = false;
    revalidate.mockImplementation(async (authorization) => {
      if (invalidate) throw new NativeExecutionError("GRANT_REVOKED");
      return original(authorization);
    });

    await expect(
      harness.engine.executeButton("workflow-button", {
        mode: "live",
        cancelPollMs: 20,
        onLiveAuthorized: () => {
          setTimeout(() => {
            invalidate = true;
            notifyAuthorizationInputsChanged();
          }, 40);
        },
      }),
    ).rejects.toMatchObject({ code: "GRANT_REVOKED" });
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalled();
    expect(WorkflowService.updateExecution).toHaveBeenCalledWith(
      "job-authorization",
      expect.objectContaining({ status: "cancelled" }),
    );
  });

  it("records native session expiry during a workflow wait as timed out", async () => {
    const waitingWorkflow = structuredClone(workflowCollection);
    waitingWorkflow.workflows![0]!.ops = [
      {
        id: "wait",
        kind: "wait",
        inputs: { ms: { type: "literal", value: 600 } },
        next: "after-wait",
      },
      {
        id: "after-wait",
        kind: "assign",
        inputs: { value: { type: "literal", value: "must-not-run" } },
        next: null,
      },
    ];
    waitingWorkflow.workflows![0]!.entryOpId = "wait";
    const harness = createHarness(waitingWorkflow);
    await harness.engine.load();
    const pending =
      await harness.engine.getLiveAuthorization("workflow-button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const revalidate = vi.mocked(harness.platform.nativeSessions!.revalidate);
    const original = revalidate.getMockImplementation()!;
    let expired = false;
    revalidate.mockImplementation(async (authorization) => {
      if (expired) throw new NativeExecutionError("SESSION_EXPIRED");
      return original(authorization);
    });

    await expect(
      harness.engine.executeButton("workflow-button", {
        mode: "live",
        cancelPollMs: 20,
        onLiveAuthorized: () => {
          setTimeout(() => {
            expired = true;
            notifyAuthorizationInputsChanged();
          }, 40);
        },
      }),
    ).rejects.toMatchObject({ code: "SESSION_EXPIRED" });

    expect(completeWorkflowJob).toHaveBeenCalledWith(
      "job-authorization",
      "timeout",
      "SESSION_EXPIRED",
    );
    expect(WorkflowService.updateExecution).toHaveBeenCalledWith(
      "job-authorization",
      expect.objectContaining({ status: "timed_out" }),
    );
    expect(appendWorkflowLog).not.toHaveBeenCalledWith(
      "job-authorization",
      "info",
      "op_start",
      expect.objectContaining({ op: "assign" }),
    );
  });

  it("cancels and aborts actions when persisted authority changes", async () => {
    const delayedCollection = structuredClone(actionCollection);
    delayedCollection.buttons![0]!.actions = [
      { type: "delay", ms: 80 },
      { type: "keystrokes", sequence: "must-not-run" },
    ];
    const harness = createHarness(delayedCollection);
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const revalidate = vi.mocked(harness.platform.nativeSessions!.revalidate);
    const original = revalidate.getMockImplementation()!;
    let invalidate = false;
    revalidate.mockImplementation(async (authorization) => {
      if (invalidate) throw new NativeExecutionError("GRANT_REVOKED");
      return original(authorization);
    });

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        cancelPollMs: 10,
        onLiveAuthorized: () => {
          setTimeout(() => {
            invalidate = true;
            notifyAuthorizationInputsChanged();
          }, 5);
        },
      }),
    ).rejects.toMatchObject({ code: "GRANT_REVOKED" });
    expect(harness.platform.nativeSessions?.cancel).toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("continues after a layout-only mutation revalidates unchanged authority", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));

    await harness.engine.executeButton("button", {
      mode: "live",
      onLiveAuthorized: () => notifyAuthorizationInputsChanged(),
    });

    expect(
      vi.mocked(harness.platform.nativeSessions!.revalidate).mock.calls.length,
    ).toBeGreaterThanOrEqual(2);
    expect(harness.platform.nativeSessions?.cancel).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).toHaveBeenCalledWith(
      "hello",
    );
  });

  it("reports the exact missing capabilities for an under-scoped grant", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot, []));

    const result = await harness.engine.getLiveAuthorization("button");

    expect(result).toMatchObject({
      status: "approval_required",
      code: "WORKFLOW_APPROVAL_REQUIRED",
      reason: "scope_mismatch",
      missingCapabilities: ["keyboard.input"],
    });
  });

  it("denies revoked grants with a stable code", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push({
      ...grantFor(pending.snapshot),
      revokedAt: "2026-07-23T01:00:00.000Z",
    });

    expect(await harness.engine.getLiveAuthorization("button")).toMatchObject({
      status: "approval_required",
      code: "WORKFLOW_GRANT_REVOKED",
      reason: "revoked",
    });
  });

  it("denies a stale executable revision and requires reapproval", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    harness.setCollection({
      ...actionCollection,
      buttons: [
        {
          ...actionCollection.buttons[0]!,
          actions: [{ type: "keystrokes", sequence: "changed" }],
        },
      ],
    });

    expect(await harness.engine.getLiveAuthorization("button")).toMatchObject({
      status: "approval_required",
      code: "WORKFLOW_GRANT_STALE",
      reason: "stale",
    });
  });

  it("keeps an exact grant active after a layout-only workflow edit", async () => {
    const harness = createHarness(workflowCollection);
    const pending = await harness.engine.getLiveAuthorization("workflow-button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    harness.setCollection({
      ...workflowCollection,
      workflows: [
        {
          ...workflowCollection.workflows![0]!,
          layout: { assign: { x: 900, y: -125, layer: "visual-only" } },
        },
      ],
    });

    const authorization =
      await harness.engine.getLiveAuthorization("workflow-button");

    expect(authorization).toMatchObject({
      status: "approved",
      snapshot: { revisionHash: pending.snapshot.revisionHash },
    });
  });

  it("detects an approval race after persistence", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    vi.mocked(harness.grantService.approveGrant).mockImplementationOnce(
      async (input) => {
        const grant = grantFor(pending.snapshot);
        harness.grants.push({ ...grant, ...input });
        harness.setCollection({
          ...actionCollection,
          buttons: [
            {
              ...actionCollection.buttons[0]!,
              actions: [{ type: "keystrokes", sequence: "edited-during-review" }],
            },
          ],
        });
        return { ...grant, ...input };
      },
    );
    harness.audit.mockClear();

    await expect(
      harness.engine.approveLiveAuthorization("button", pending.snapshot),
    ).rejects.toMatchObject({ code: "WORKFLOW_REVISION_CHANGED" });
    expect(harness.audit).toHaveBeenLastCalledWith({
      event: "stale",
      code: "WORKFLOW_REVISION_CHANGED",
      subjectId: pending.snapshot.subjectId,
      revisionHash: expect.stringMatching(/^wb1:[0-9a-f]{64}$/),
    });
    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
  });

  it("rejects when the stored subject changes during final authorization", async () => {
    const harness = createHarness();
    await harness.engine.load();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));

    let releaseFinalAuthorization: (() => void) | undefined;
    let markFinalAuthorizationStarted: (() => void) | undefined;
    const finalAuthorizationStarted = new Promise<void>((resolve) => {
      markFinalAuthorizationStarted = resolve;
    });
    const finalAuthorizationRelease = new Promise<void>((resolve) => {
      releaseFinalAuthorization = resolve;
    });
    vi.mocked(harness.grantService.listGrants)
      .mockImplementationOnce(async () => structuredClone(harness.grants))
      .mockImplementationOnce(async () => {
        markFinalAuthorizationStarted?.();
        await finalAuthorizationRelease;
        return structuredClone(harness.grants);
      });

    const execution = harness.engine.executeButton("button", { mode: "live" });
    await finalAuthorizationStarted;
    harness.setCollection({
      ...actionCollection,
      buttons: [
        {
          ...actionCollection.buttons[0]!,
          actions: [{ type: "keystrokes", sequence: "changed-concurrently" }],
        },
      ],
    });
    await harness.engine.reload();
    releaseFinalAuthorization?.();
    await expect(execution).rejects.toMatchObject({
      code: "WORKFLOW_REVISION_CHANGED",
    });

    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).not.toHaveBeenCalled();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("rejects when authorization inputs mutate during final authorization", async () => {
    const harness = createHarness();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));

    let releaseFinalAuthorization: (() => void) | undefined;
    let markFinalAuthorizationStarted: (() => void) | undefined;
    const finalAuthorizationStarted = new Promise<void>((resolve) => {
      markFinalAuthorizationStarted = resolve;
    });
    const finalAuthorizationRelease = new Promise<void>((resolve) => {
      releaseFinalAuthorization = resolve;
    });
    vi.mocked(harness.grantService.listGrants)
      .mockImplementationOnce(async () => structuredClone(harness.grants))
      .mockImplementationOnce(async () => {
        markFinalAuthorizationStarted?.();
        await finalAuthorizationRelease;
        return structuredClone(harness.grants);
      });

    const execution = harness.engine.executeButton("button", { mode: "live" });
    await finalAuthorizationStarted;
    notifyAuthorizationInputsChanged();
    releaseFinalAuthorization?.();

    await expect(execution).rejects.toMatchObject({
      code: "WORKFLOW_REVISION_CHANGED",
    });
    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).not.toHaveBeenCalled();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("rejects while persisted authorization inputs are mid-mutation", async () => {
    const harness = createHarness();
    const pending = await harness.engine.getLiveAuthorization("button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));
    const finishMutation = beginAuthorizationInputsMutation();

    try {
      await expect(
        harness.engine.executeButton("button", { mode: "live" }),
      ).rejects.toMatchObject({
        code: "WORKFLOW_REVISION_CHANGED",
      });
    } finally {
      finishMutation();
    }

    expect(harness.platform.window.getActiveWindowContext).not.toHaveBeenCalled();
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(createWorkflowJob).not.toHaveBeenCalled();
    expect(WorkflowService.startExecution).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("rejects a caller-reviewed revision when a different historically approved revision becomes current", async () => {
    const harness = createHarness();
    const reviewed = await harness.engine.getLiveAuthorization("button");
    if (reviewed.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(reviewed.snapshot));

    harness.setCollection({
      ...actionCollection,
      buttons: [
        {
          ...actionCollection.buttons[0]!,
          actions: [{ type: "keystrokes", sequence: "historically-approved" }],
        },
      ],
    });
    const historical = await harness.engine.getLiveAuthorization("button");
    if (historical.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push({
      ...grantFor(historical.snapshot),
      id: "historical-grant",
    });
    harness.audit.mockClear();

    await expect(
      harness.engine.executeButton("button", {
        mode: "live",
        expectedAuthorizationSnapshot: reviewed.snapshot,
      }),
    ).rejects.toMatchObject({ code: "WORKFLOW_REVISION_CHANGED" });

    expect(harness.audit).toHaveBeenCalledWith({
      event: "stale",
      code: "WORKFLOW_REVISION_CHANGED",
      subjectId: historical.snapshot.subjectId,
      revisionHash: historical.snapshot.revisionHash,
    });
    expect(harness.eventLogger.log).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("never falls through to dormant actions when a workflow reference is executed before load", async () => {
    const harness = createHarness({
      ...workflowCollection,
      buttons: [
        {
          ...workflowCollection.buttons[0]!,
          actions: [{ type: "keystrokes", sequence: "dormant-action" }],
        },
      ],
    });
    const pending = await harness.engine.getLiveAuthorization("workflow-button");
    if (pending.status !== "approval_required") throw new Error("unreachable");
    harness.grants.push(grantFor(pending.snapshot));

    await harness.engine.executeButton("workflow-button", { mode: "live" });

    expect(createWorkflowJob).toHaveBeenCalledOnce();
    expect(WorkflowService.startExecution).toHaveBeenCalledOnce();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("rejects disabled buttons before authorization or side effects", async () => {
    const harness = createHarness({
      ...actionCollection,
      buttons: [{ ...actionCollection.buttons[0]!, isEnabled: false }],
    });
    await harness.engine.load();

    expect(await harness.engine.getLiveAuthorization("button")).toMatchObject({
      status: "invalid",
      validationIssues: [{ code: "button.disabled" }],
    });
    await expect(
      harness.engine.executeButton("button", { mode: "live" }),
    ).rejects.toThrow("disabled");
    expect(harness.grantService.listGrants).not.toHaveBeenCalled();
    expect(harness.platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });
});
