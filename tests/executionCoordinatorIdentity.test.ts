import { describe, expect, it, vi } from "vitest";
import { ExecutionCoordinator } from "../src/services/executionCoordinator";
import type { LiveAuthorizationSnapshot } from "../src/lib/security";

vi.mock("../src/lib/storage/execution-history", () => ({ getStoredExecution: vi.fn() }));
vi.mock("../src/lib/nw-bridge", () => ({
  createButtonEngine: vi.fn(), wbLogger: { warn: vi.fn() },
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const snapshot: LiveAuthorizationSnapshot = {
  subjectId: "workflow", subjectType: "workflow", displayName: "Synthetic workflow",
  revisionHash: `wb1:${"a".repeat(64)}`, requiredCapabilities: [],
};
const approved = { status: "approved", snapshot, grant: { id: "current-grant" } };

function harness() {
  const first = deferred<void>();
  const second = deferred<void>();
  const firstStarted = deferred<void>();
  const secondStarted = deferred<void>();
  const engine = {
    reload: vi.fn().mockResolvedValue(undefined),
    getLiveAuthorization: vi.fn().mockResolvedValue(approved),
    approveLiveAuthorization: vi.fn().mockResolvedValue(approved.grant),
    executeButton: vi.fn().mockImplementation((buttonId: string) => {
      if (buttonId === "first") {
        firstStarted.resolve(undefined);
        return first.promise;
      }
      secondStarted.resolve(undefined);
      return second.promise;
    }),
  };
  let sequence = 0;
  const coordinator = new ExecutionCoordinator(engine, async (id) => ({
    instanceId: id, workflowId: "workflow", status: "completed", variables: new Map(),
    startedAt: "2026-09-01T00:00:00Z", finishedAt: "2026-09-01T00:00:01Z",
  }), () => `execution-${++sequence}`);
  return { coordinator, engine, first, second, firstStarted, secondStarted };
}

describe("request-owned failure identity", () => {
  it.each(["direct", "approval"])("does not borrow another run's ID after %s execution fails", async (entry) => {
    const h = harness();
    let firstRun: Promise<void>;
    if (entry === "approval") {
      h.engine.getLiveAuthorization.mockResolvedValueOnce({
        status: "approval_required", code: "WORKFLOW_GRANT_REQUIRED", snapshot,
      });
      await h.coordinator.requestRun("first", 5000);
      firstRun = h.coordinator.approveAndRun();
    } else {
      firstRun = h.coordinator.requestRun("first", 5000);
    }
    await h.firstStarted.promise;
    const secondRun = h.coordinator.requestRun("second", 5000);
    await h.secondStarted.promise;
    expect(h.coordinator.getSnapshot().status?.executionId).toBe("execution-2");
    try {
      h.first.reject(new Error("synthetic execution failure"));
      await firstRun;
      expect(h.coordinator.getSnapshot().status).toMatchObject({
        tone: "error", executionId: "execution-1",
      });
    } finally {
      h.second.resolve(undefined);
      await secondRun;
    }
  });

  it("does not attach an existing run to a request that fails before creating an ID", async () => {
    const h = harness();
    const firstRun = h.coordinator.requestRun("first", 5000);
    await h.firstStarted.promise;
    const authorization = deferred<unknown>();
    const authorizationStarted = deferred<void>();
    h.engine.getLiveAuthorization.mockImplementationOnce(() => {
      authorizationStarted.resolve(undefined);
      return authorization.promise;
    });
    const secondRun = h.coordinator.requestRun("second", 5000);
    await authorizationStarted.promise;
    h.first.resolve(undefined);
    await firstRun;
    expect(h.coordinator.getSnapshot().status?.executionId).toBe("execution-1");
    authorization.reject(new Error("synthetic authorization failure"));
    await secondRun;
    expect(h.coordinator.getSnapshot().status?.tone).toBe("error");
    expect(h.coordinator.getSnapshot().status?.executionId).toBeUndefined();
    expect(h.engine.executeButton).toHaveBeenCalledOnce();
  });
});
