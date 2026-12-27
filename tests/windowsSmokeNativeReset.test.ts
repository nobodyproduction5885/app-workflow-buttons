import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
}));

import { WindowsSmokeFixtureService } from "../src/lib/acceptance/windows-smoke-fixtures";

describe("Windows smoke native reset bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the production Settings service path and refreshes only after native commit", async () => {
    const events: string[] = [];
    mocks.invoke.mockImplementation(async (command: string) => {
      expect(command).toBe("reset_windows_smoke_fixtures");
      events.push("commit");
      return {
        collectionRemoved: false,
        workflowsRemoved: 0,
        buttonsRemoved: 0,
        grantsRemoved: 0,
        executionsRemoved: 0,
        jobsRemoved: 4,
        jobLogsRemoved: 16,
        runsRemoved: 0,
        runLogsRemoved: 0,
        hotkeySyncRequired: false,
      };
    });
    const service = new WindowsSmokeFixtureService({
      refreshExecutionCache: async () => {
        events.push("refresh");
      },
      syncHotkeys: async () => {
        events.push("hotkeys");
      },
    });

    await expect(service.reset()).resolves.toMatchObject({
      jobsRemoved: 4,
      jobLogsRemoved: 16,
    });
    expect(events).toEqual(["commit", "refresh"]);
    expect(mocks.invoke).toHaveBeenCalledOnce();
  });

  it("maps native persistence details to stable metadata without leaking raw diagnostics", async () => {
    const diagnostic = vi.fn();
    mocks.invoke.mockRejectedValue({
      errorClass: "WindowsSmokeFixtureResetError",
      code: "FIXTURE_RESET_TRANSACTION_FAILED",
      stage: "before_first_job_log_deletion",
      committed: false,
      diagnostic: {
        rootCauseClass: "NATIVE_TRANSACTION_PERSISTENCE_FAILURE",
        operation: "dependent-log-delete",
        rollbackSucceeded: true,
      },
    });
    const service = new WindowsSmokeFixtureService({
      refreshExecutionCache: async () => undefined,
      syncHotkeys: async () => undefined,
      onDevelopmentDiagnostic: diagnostic,
    });

    await expect(service.reset()).rejects.toMatchObject({
      name: "WindowsSmokeFixtureResetError",
      message: "The Windows smoke fixture reset did not complete normally.",
      code: "FIXTURE_RESET_TRANSACTION_FAILED",
      committed: false,
      diagnostic: {
        rootCauseClass: "NATIVE_TRANSACTION_PERSISTENCE_FAILURE",
        operation: "dependent-log-delete",
        rollbackSucceeded: true,
      },
    });
    expect(diagnostic).toHaveBeenCalledWith({
      rootCauseClass: "NATIVE_TRANSACTION_PERSISTENCE_FAILURE",
      operation: "dependent-log-delete",
      rollbackSucceeded: true,
    });
    expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(
      /sqlite|core\.db|select |delete from|job_logs/i,
    );
  });
});
