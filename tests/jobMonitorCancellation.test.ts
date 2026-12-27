import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

type Job = { status: string; stop_requested: number };

const jobs = new Map<string, Job>();

const db = {
  query: vi.fn(async (sql: string, [jobId]: [string]) => {
    const job = jobs.get(jobId);
    if (!job) return [];
    if (/SELECT status, stop_requested/i.test(sql)) {
      return [{ status: job.status, stop_requested: job.stop_requested }];
    }
    if (/SELECT status FROM jobs/i.test(sql)) return [{ status: job.status }];
    return [];
  }),
  execute: vi.fn(async (sql: string, params: unknown[]) => {
    const jobId = String(params.at(-1));
    const job = jobs.get(jobId);
    if (!job) return;
    if (/SET stop_requested = 1/i.test(sql)) {
      if (["running", "pending"].includes(job.status) && !job.stop_requested) {
        job.stop_requested = 1;
      }
      return;
    }
    if (/SET status = CASE/i.test(sql)) {
      if (["running", "pending"].includes(job.status)) {
        job.status = job.stop_requested ? "cancelled" : String(params[0]);
      }
    }
  }),
};

vi.mock("../src/lib/platform-core", () => ({
  getCoreDb: () => db,
  createAppLoggerFactory: () => () => mocks.logger,
}));

import {
  cancelWorkflowJob,
  completeWorkflowJob,
  isWorkflowJobCancellationRequested,
  WorkflowJobCancellationPersistenceError,
} from "../src/lib/job-monitor-bridge";

describe("workflow job cancellation persistence", () => {
  beforeEach(() => {
    jobs.clear();
    vi.clearAllMocks();
  });

  it("uses exact job identity and exposes every cancellable outcome", async () => {
    jobs.set("running", { status: "running", stop_requested: 0 });
    jobs.set("requested", { status: "running", stop_requested: 1 });
    jobs.set("terminal", { status: "success", stop_requested: 0 });
    jobs.set("blocked", { status: "paused", stop_requested: 0 });

    await expect(cancelWorkflowJob("missing")).resolves.toEqual({
      outcome: "not_found",
    });
    await expect(cancelWorkflowJob("terminal")).resolves.toEqual({
      outcome: "already_terminal",
      status: "success",
    });
    await expect(cancelWorkflowJob("blocked")).resolves.toEqual({
      outcome: "not_cancellable",
      status: "paused",
    });
    await expect(cancelWorkflowJob("requested")).resolves.toEqual({
      outcome: "already_requested",
      status: "running",
    });
    await expect(cancelWorkflowJob("running")).resolves.toEqual({
      outcome: "accepted",
      status: "running",
    });
    await expect(isWorkflowJobCancellationRequested("running")).resolves.toBe(
      true,
    );
  });

  it("makes a durable stop request win a natural completion race", async () => {
    jobs.set("race", { status: "running", stop_requested: 0 });

    await expect(cancelWorkflowJob("race")).resolves.toMatchObject({
      outcome: "accepted",
    });
    await expect(completeWorkflowJob("race", "success")).resolves.toBe(
      "cancelled",
    );
    expect(jobs.get("race")).toEqual({
      status: "cancelled",
      stop_requested: 1,
    });
  });

  it("surfaces a persistence failure instead of misreporting it as non-cancellable", async () => {
    const rawError = new Error("C:\\private\\workflow.sqlite unavailable");
    db.query.mockRejectedValueOnce(rawError);
    const cancellation = cancelWorkflowJob("running");

    await expect(cancellation).rejects.toBeInstanceOf(
      WorkflowJobCancellationPersistenceError,
    );
    await expect(cancellation).rejects.toMatchObject({
      code: "CANCELLATION_PERSISTENCE_FAILED",
    });
    expect(mocks.logger.debug).toHaveBeenCalledWith(
      "Workflow cancellation persistence failed",
      {
        jobId: "running",
        failureCode: "CANCELLATION_PERSISTENCE_FAILED",
      },
    );
    expect(JSON.stringify(mocks.logger.debug.mock.calls)).not.toContain(
      rawError.message,
    );
  });
});
