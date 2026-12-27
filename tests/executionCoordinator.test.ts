import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExecutionCoordinator, presentTerminalExecution } from "../src/services/executionCoordinator";
import type { LiveAuthorizationSnapshot } from "../src/lib/security";

const history = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../src/lib/storage/execution-history", () => ({ getStoredExecution: history.read }));
vi.mock("../src/lib/nw-bridge", () => ({ createButtonEngine: vi.fn(), wbLogger: { warn: vi.fn() } }));
const snapshot: LiveAuthorizationSnapshot = { subjectId: "workflow", subjectType: "workflow",
  displayName: "Test", revisionHash: `wb1:${"a".repeat(64)}`, requiredCapabilities: [] };
const currentGrant = { id: "current-grant" };
function harness() {
  const engine = { reload: vi.fn(async () => undefined),
    getLiveAuthorization: vi.fn().mockResolvedValue({ status: "approved", snapshot, grant: currentGrant }),
    approveLiveAuthorization: vi.fn(), executeButton: vi.fn(async () => undefined) };
  let id = 0;
  const coordinator = new ExecutionCoordinator(engine, async (instanceId) => ({ instanceId,
    workflowId: "workflow", status: "completed", variables: new Map(),
    startedAt: "2026-09-01T00:00:00Z", finishedAt: "2026-09-01T00:00:01Z" }), () => `new-${++id}`);
  return { engine, coordinator };
}
describe("shared saved-subject coordinator", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it("coalesces concurrent submissions for the same button", async () => {
    const { engine, coordinator } = harness();
    await Promise.all([coordinator.requestRun("button", 5000), coordinator.requestRun("button", 5000)]);
    expect(engine.executeButton).toHaveBeenCalledOnce();
    expect(coordinator.getSnapshot().busyButtonIds).toEqual([]);
    expect(coordinator.getSnapshot().status).toMatchObject({ tone: "success", executionId: "new-1" });
  });
  it("rejects an editor revision changed after its saved-draft comparison", async () => {
    const { engine, coordinator } = harness();
    await coordinator.requestRun("button", 5000, undefined, `wb1:${"b".repeat(64)}`);
    expect(engine.executeButton).not.toHaveBeenCalled();
    expect(coordinator.getSnapshot().status?.message).toContain("changed");
  });
  it("retry carries only button identity and requests current authorization with a fresh ID", async () => {
    const { engine, coordinator } = harness();
    history.read.mockResolvedValue({ instanceId: "old", buttonId: "button", status: "interrupted",
      revisionHash: "old-revision", grantId: "old-grant", sessionToken: "private-marker" });
    await coordinator.retry("old", 5000);
    await coordinator.retry("old", 5000);
    expect(engine.reload).toHaveBeenCalledTimes(2);
    expect(engine.getLiveAuthorization).toHaveBeenCalledWith("button");
    expect(engine.executeButton.mock.calls.map(call => call[1]?.executionId)).toEqual(["new-1", "new-2"]);
    expect(JSON.stringify(engine.executeButton.mock.calls)).not.toMatch(/old-revision|old-grant|private-marker/);
  });
  it("retry of a revoked grant opens current approval without executing", async () => {
    const { engine, coordinator } = harness();
    history.read.mockResolvedValue({ buttonId: "button", status: "failed" });
    engine.getLiveAuthorization.mockResolvedValue({ status: "approval_required", code: "WORKFLOW_GRANT_REVOKED", snapshot });
    await coordinator.retry("old", 5000);
    expect(coordinator.getSnapshot().pending?.snapshot).toEqual(snapshot);
    expect(engine.executeButton).not.toHaveBeenCalled();
  });
  it.each([{ status: "running", buttonId: "button" }, { status: "failed", needsReview: true, buttonId: "button" }, undefined])(
    "refuses unsafe legacy or active retries", async prior => {
      const { engine, coordinator } = harness();
      history.read.mockResolvedValue(prior);
      await coordinator.retry("old", 5000);
      expect(engine.reload).not.toHaveBeenCalled();
      expect(engine.executeButton).not.toHaveBeenCalled();
    });
  it.each([undefined, {}, { instanceId: "id", workflowId: "workflow", status: "completed", startedAt: 123, finishedAt: 124 },
    { instanceId: "id", workflowId: "workflow", status: "completed", startedAt: "bad", finishedAt: "bad" }])(
    "never presents malformed terminal evidence as successful", terminal => {
      expect(presentTerminalExecution(terminal, "id", snapshot).tone).toBe("error");
    });
});
