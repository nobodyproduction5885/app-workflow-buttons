import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHistoryDatabase } from "./helpers/historyDatabase";

const context = vi.hoisted(() => ({ owner: "browser:aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", documentId: undefined as string | undefined, native: false, db: undefined as unknown }));
vi.mock("../src/lib/runtime/storage-runtime", () => ({ getStorageRuntime: async () => ({ ownerId: context.owner, documentId: context.documentId, native: context.native }) }));
vi.mock("../src/lib/platform-core", () => ({
  getCoreDb: () => context.db,
  createAppLoggerFactory: () => () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

describe("canonical execution history on real SQLite", () => {
  let fixture: ReturnType<typeof createHistoryDatabase>;
  beforeEach(() => {
    vi.resetModules();
    fixture = createHistoryDatabase();
    context.db = fixture.database;
    context.owner = "browser:aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    context.documentId = undefined;
    context.native = false;
    localStorage.clear();
  });
  afterEach(() => { fixture.sqlite.close(); });
  const history = () => import("../src/lib/storage/execution-history");
  const bridge = () => import("../src/lib/job-monitor-bridge");

  async function start(id = "execution-1") {
    const h = await history();
    await h.initializeExecutionHistory();
    await (await bridge()).createWorkflowJob({ jobId: id, buttonId: "saved-button", workflowId: "workflow",
      revisionHash: `wb1:${"a".repeat(64)}`, grantId: "current-grant", timeoutMs: 5000 });
    return h.startStoredExecution("workflow", { instanceId: id });
  }

  it("has one durable identity before the runner and rejects duplicates without overwriting it", async () => {
    const execution = await start();
    expect(execution.instanceId).toBe("execution-1");
    await expect((await history()).startStoredExecution("workflow", { instanceId: "execution-1" })).rejects.toMatchObject({ code: "DUPLICATE_EXECUTION_ID" });
    await expect((await bridge()).createWorkflowJob({ jobId: "execution-1", buttonId: "other" })).rejects.toMatchObject({ code: "DUPLICATE_EXECUTION_ID" });
    expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM jobs").get()).toEqual({ n: 1 });
  });

  it("rejects an unconfirmed insert and never leaks driver payloads", async () => {
    await (await history()).initializeExecutionHistory();
    const execute = vi.spyOn(fixture.database, "execute").mockRejectedValueOnce(new Error("private-synthetic-token private-path"));
    await expect((await bridge()).createWorkflowJob({ jobId: "failed-insert", buttonId: "saved" })).rejects.toMatchObject({ code: "EXECUTION_PERSISTENCE_FAILED", message: "Execution persistence could not be confirmed." });
    execute.mockRestore();
    expect(await (await history()).getStoredExecution("failed-insert")).toBeUndefined();
  });

  it("preserves the identity when its optional start-log projection fails", async () => {
    await (await history()).initializeExecutionHistory();
    fixture.sqlite.exec("CREATE TRIGGER fail_log BEFORE INSERT ON job_logs BEGIN SELECT RAISE(ABORT, 'synthetic log failure'); END");
    await expect((await bridge()).createWorkflowJob({ jobId: "partial", buttonId: "saved" })).resolves.toBe("partial");
    expect(await (await history()).getStoredExecution("partial")).toMatchObject({ status: "running", timelineIncomplete: true });
  });

  it("keeps variables and captured payloads out of history while preserving progress", async () => {
    await start();
    await (await history()).updateStoredExecution("execution-1", { currentOpId: "step-2", variables: new Map([["memoryFolder", "private-synthetic-marker"]]) });
    const record = await (await history()).getStoredExecution("execution-1");
    expect(record?.currentOpId).toBe("step-2");
    expect(record?.variables.size).toBe(0);
    expect(JSON.stringify(fixture.sqlite.prepare("SELECT * FROM jobs").all())).not.toContain("private-synthetic-marker");
  });

  it("lets durable cancellation win a later success and keeps terminal state immutable", async () => {
    await start();
    const b = await bridge();
    await b.cancelWorkflowJob("execution-1");
    expect(await b.completeWorkflowJob("execution-1", "success")).toBe("cancelled");
    expect(await b.completeWorkflowJob("execution-1", "error")).toBe("cancelled");
    expect(await (await history()).updateStoredExecution("execution-1", { status: "completed" })).toBe(false);
    expect((await (await history()).getStoredExecution("execution-1"))?.status).toBe("cancelled");
  });

  it("does not let a later cancel rewrite an already committed success", async () => {
    await start();
    const b = await bridge();
    await b.completeWorkflowJob("execution-1", "success");
    expect(await b.cancelWorkflowJob("execution-1")).toMatchObject({ outcome: "already_terminal" });
    expect((await (await history()).getStoredExecution("execution-1"))?.status).toBe("completed");
  });

  it("never manufactures success after terminal persistence fails or the row disappears", async () => {
    await start();
    fixture.sqlite.exec("CREATE TRIGGER fail_terminal BEFORE UPDATE OF status ON jobs BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
    await expect((await bridge()).completeWorkflowJob("execution-1", "success")).rejects.toMatchObject({ code: "EXECUTION_PERSISTENCE_FAILED" });
    expect((await (await history()).getStoredExecution("execution-1"))?.status).toBe("running");
    await expect((await bridge()).completeWorkflowJob("missing", "success")).rejects.toMatchObject({ code: "EXECUTION_PERSISTENCE_FAILED" });
  });

  it("recovers only a known prior owner after a fresh exclusive runtime, preserving current and legacy owners", async () => {
    await start("prior-run");
    fixture.sqlite.prepare("INSERT INTO jobs(id,type,status,metadata_json,created_at) VALUES(?, 'workflow','running',?,?)")
      .run("legacy-running", JSON.stringify({ workflowId: "workflow" }), new Date().toISOString());
    vi.resetModules();
    // A module-local registry reset does not prove an owner ended.
    await (await history()).initializeExecutionHistory();
    expect((await (await history()).getStoredExecution("prior-run"))?.status).toBe("running");
    context.owner = "browser:bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    vi.resetModules();
    await (await history()).initializeExecutionHistory();
    expect((await (await history()).getStoredExecution("prior-run"))?.status).toBe("interrupted");
    expect((await (await history()).getStoredExecution("legacy-running"))).toMatchObject({ status: "running", needsReview: true });
  });

  it("interrupts an old native document only after the host replaces its document identity", async () => {
    context.native = true;
    context.owner = `native:${"a".repeat(32)}`;
    context.documentId = "b".repeat(32);
    await start("reloaded-run");
    vi.resetModules();
    expect((await (await history()).getStoredExecution("reloaded-run"))?.status).toBe("running");
    // The host changes this identity only after revoking the old page's native
    // sessions. A missing JavaScript registration never changes it.
    context.documentId = "c".repeat(32);
    vi.resetModules();
    expect((await (await history()).getStoredExecution("reloaded-run"))).toMatchObject({
      status: "interrupted", errorMessage: "Execution stopped (DOCUMENT_INTERRUPTED).",
    });
    await start("current-document-run");
    expect((await (await history()).getStoredExecution("current-document-run"))?.status).toBe("running");
  });

  it("imports bounded legacy envelopes idempotently and preserves conflicting or malformed originals", async () => {
    const record = { instanceId: "legacy-1", workflowId: "workflow", status: "completed",
      startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z",
      variables: { token: "private-legacy-marker" } };
    const raw = JSON.stringify([record, record, { ...record, status: "failed" }, { instanceId: "malformed" }]);
    await fixture.database.setSetting("workflow-buttons:v1:executions", raw);
    localStorage.setItem("workflow-buttons:v1:executions", JSON.stringify([record]));
    let page = await (await history()).getHistoryPage();
    expect(page.executions).toHaveLength(1);
    expect(page.legacyReviewCount).toBe(2);
    expect(JSON.stringify(fixture.sqlite.prepare("SELECT * FROM jobs").all())).not.toContain("private-legacy-marker");
    expect(await fixture.database.getSetting("workflow-buttons:v1:executions")).toBe(raw);
    vi.resetModules();
    page = await (await history()).getHistoryPage();
    expect(page.executions).toHaveLength(1);
    expect(page.legacyReviewCount).toBe(2);
    expect(page.executions[0]?.grantId).toBeUndefined();
  });

  it("does not invent success for a legacy record without terminal evidence", async () => {
    localStorage.setItem("workflow-buttons:v1:executions", JSON.stringify([{ instanceId: "missing-terminal", workflowId: "workflow", status: "completed", startedAt: "2026-01-01T00:00:00Z" }]));
    const page = await (await history()).getHistoryPage();
    expect(page.executions).toHaveLength(0);
    expect(page.legacyReviewCount).toBe(1);
  });

  it("leaves over-limit and corrupt-checksum legacy sources untouched", async () => {
    const oversized = "x".repeat(1_048_577);
    localStorage.setItem("workflow-buttons:v1:executions", oversized);
    await fixture.database.setSetting("workflow-buttons:v1:executions", "[]");
    fixture.sqlite.exec("UPDATE settings SET integrity_checksum='invalid'");
    expect((await (await history()).getHistoryPage()).legacyReviewCount).toBe(2);
    expect(localStorage.getItem("workflow-buttons:v1:executions")).toBe(oversized);
  });

  it("paginates stable exact identities without duplicates at tied timestamps", async () => {
    for (let index = 0; index < 6; index++) await start(`run-${index}`);
    fixture.sqlite.exec("UPDATE jobs SET created_at='2026-01-01T00:00:00.000Z'");
    const h = await history();
    const first = await h.getHistoryPage({ limit: 2 });
    const next = await h.getHistoryPage({ limit: 2, cursor: first.nextCursor });
    const last = await h.getHistoryPage({ limit: 2, cursor: next.nextCursor });
    expect([...first.executions, ...next.executions, ...last.executions].map((run) => run.instanceId))
      .toEqual(["run-5", "run-4", "run-3", "run-2", "run-1", "run-0"]);
    expect(last.nextCursor).toBeUndefined();
    expect((await h.getHistoryPage({ workflowId: "missing", limit: Infinity })).executions).toEqual([]);
  });

  it("bounds detail and sanitizes legacy log payloads on read and new writes", async () => {
    await start();
    const b = await bridge();
    await b.appendWorkflowLog("execution-1", "info", "op_success", { op: "assign", outputCount: 1, sessionToken: "private-new-marker", payload: "private-new-marker" });
    fixture.sqlite.prepare("INSERT INTO job_logs VALUES(?,?,?,?,?,?)").run("legacy-log", "execution-1", "2026-01-01T00:00:00Z", "unknown", "private-legacy-marker", JSON.stringify({ payload: "private-legacy-marker" }));
    const detail = await (await history()).getExecutionDetail("execution-1", { limit: 1 });
    expect(detail?.timeline).toHaveLength(1);
    expect(detail?.nextCursor).toBeDefined();
    expect(JSON.stringify(detail)).not.toContain("private-");
    const next = await (await history()).getExecutionDetail("execution-1", { cursor: detail?.nextCursor });
    expect(JSON.stringify(next)).not.toContain("private-");
    expect(fixture.sqlite.prepare("SELECT data_json FROM job_logs WHERE message='op_success'").get()).toEqual({ data_json: JSON.stringify({ outputCount: 1, op: "assign" }) });
  });

  it("keeps recorded event order when timestamps tie and UUID order differs", async () => {
    await start();
    const add = fixture.sqlite.prepare("INSERT INTO job_logs VALUES(?,?,?,?,?,?)");
    add.run("z-first", "execution-1", "2026-01-01T00:00:00Z", "info", "op_start", "{}");
    add.run("a-second", "execution-1", "2026-01-01T00:00:00Z", "info", "op_success", "{}");
    const detail = await (await history()).getExecutionDetail("execution-1");
    expect(detail?.timeline.slice(-2).map(event => event.id)).toEqual(["z-first", "a-second"]);
  });
});
