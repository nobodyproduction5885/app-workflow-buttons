import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRecentWorkflowExecutions } from "../src/lib/job-monitor-bridge";

const { queryMock, logger } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../src/lib/platform-core", () => ({
  getCoreDb: () => ({ query: queryMock }),
  createAppLoggerFactory: () => () => logger,
}));

describe("getRecentWorkflowExecutions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps job rows to workflow executions", async () => {
    queryMock.mockResolvedValueOnce([
      {
        id: "job-1",
        status: "success",
        created_at: "2024-01-01T00:00:00Z",
        finished_at: "2024-01-01T00:01:30Z",
        metadata_json: JSON.stringify({ workflowId: "wf-123", buttonId: "btn-9" }),
      },
    ]);

    const executions = await getRecentWorkflowExecutions({ limit: 5 });

    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({
      instanceId: "job-1",
      workflowId: "wf-123",
      status: "completed",
      startedAt: "2024-01-01T00:00:00Z",
      finishedAt: "2024-01-01T00:01:30Z",
    });
  });

  it("keeps timeout distinct from failure and cancellation", async () => {
    queryMock.mockResolvedValueOnce([
      {
        id: "job-timeout",
        status: "timeout",
        created_at: "2026-07-27T00:00:00Z",
        finished_at: "2026-07-27T00:00:01Z",
        metadata_json: JSON.stringify({ workflowId: "fixture-timeout" }),
      },
    ]);

    await expect(getRecentWorkflowExecutions()).resolves.toMatchObject([
      { instanceId: "job-timeout", status: "timed_out" },
    ]);
  });

  it("redacts malformed persisted metadata from job-monitor diagnostics", async () => {
    const privateSentinel = "private-metadata-sentinel";
    queryMock.mockResolvedValueOnce([
      {
        id: "job-malformed",
        status: "error",
        created_at: "2026-08-01T00:00:00Z",
        finished_at: "2026-08-01T00:00:01Z",
        metadata_json: `{\"private\":\"${privateSentinel}\"`,
      },
    ]);

    await expect(getRecentWorkflowExecutions()).resolves.toMatchObject([
      { instanceId: "job-malformed", status: "failed" },
    ]);
    expect(logger.debug).toHaveBeenCalledWith(
      "Failed to parse workflow job metadata",
      { failureCode: "INVALID_JOB_METADATA" },
    );
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(privateSentinel);
  });

  it("returns an empty list when the jobs table is unavailable", async () => {
    queryMock.mockRejectedValueOnce(new Error("missing table"));

    const executions = await getRecentWorkflowExecutions();

    expect(executions).toEqual([]);
  });

  it("fails fast in production mode when Core DB access fails", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";

    try {
      queryMock.mockRejectedValueOnce(new Error("missing table"));

      await expect(getRecentWorkflowExecutions()).rejects.toThrow(
        /Core DB operation failed in production: getRecentWorkflowExecutions/,
      );
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });
});
