import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cancelWorkflowJob: vi.fn(),
  appendWorkflowLog: vi.fn(),
  updateExecution: vi.fn(),
}));

vi.mock("../src/lib/job-monitor-bridge", () => ({
  cancelWorkflowJob: mocks.cancelWorkflowJob,
  appendWorkflowLog: mocks.appendWorkflowLog,
}));

vi.mock("../src/services/workflowService", () => ({
  WorkflowService: {
    updateExecution: mocks.updateExecution,
  },
}));

import { ActiveExecutionControl } from "../src/components/ActiveExecutionControl";
import {
  getActiveExecutionsSnapshot,
  registerActiveExecution,
  requestExecutionCancellation,
  resetActiveExecutionsForTest,
} from "../src/lib/engine/execution-control";

const executionId = "wf_exact_active_execution";

function register(
  cancelNativeSession = vi.fn(async () => undefined),
  id = executionId,
) {
  return registerActiveExecution({
    kind: "workflow",
    executionId: id,
    buttonId: "button-exact",
    workflowId: "workflow-exact",
    displayName: "Acceptance cancellation control",
    revisionHash: `wb1:${"a".repeat(64)}`,
    grantId: "grant-exact",
    requiredCapabilities: ["window.inspect", "window.control"],
    timeoutMs: 15_000,
    cancelNativeSession,
  });
}

describe("ActiveExecutionControl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetActiveExecutionsForTest();
    mocks.cancelWorkflowJob.mockResolvedValue({
      outcome: "accepted",
      status: "running",
    });
    mocks.appendWorkflowLog.mockResolvedValue(undefined);
    mocks.updateExecution.mockResolvedValue(true);
  });

  afterEach(() => resetActiveExecutionsForTest());

  it("is absent until an exact active execution exists", () => {
    const { unmount } = render(<ActiveExecutionControl />);
    expect(
      screen.queryByRole("heading", { name: "Active executions" }),
    ).not.toBeInTheDocument();
    unmount();
  });

  it("shows only the exact active execution with an accessible cancellation action", () => {
    const unregister = register();
    const { unmount } = render(<ActiveExecutionControl />);

    expect(screen.getByRole("heading", { name: "Active executions" })).toBeVisible();
    expect(screen.getByText(executionId)).toBeVisible();
    expect(screen.getByText("Acceptance cancellation control")).toBeVisible();
    expect(screen.getByText("15 seconds")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: `Cancel execution ${executionId} for Acceptance cancellation control`,
      }),
    ).toBeEnabled();

    act(() => unregister());
    expect(getActiveExecutionsSnapshot()).toEqual([]);
    unmount();
  });

  it("coalesces duplicate requests, persists one request, and cancels only the registered native session", async () => {
    const cancelNativeSession = vi.fn(async () => undefined);
    const unregister = register(cancelNativeSession);
    const { unmount } = render(<ActiveExecutionControl />);

    const cancel = screen.getByRole("button", {
      name: `Cancel execution ${executionId} for Acceptance cancellation control`,
    });
    fireEvent.click(cancel);
    fireEvent.click(cancel);

    await waitFor(() => expect(cancelNativeSession).toHaveBeenCalledOnce());
    expect(mocks.cancelWorkflowJob).toHaveBeenCalledWith(executionId);
    expect(mocks.appendWorkflowLog).toHaveBeenCalledWith(
      executionId,
      "warn",
      "workflow_cancellation_requested",
      { source: "active_execution_control" },
    );
    expect(mocks.updateExecution).toHaveBeenCalledWith(
      executionId,
      expect.objectContaining({ cancellationRequestedAt: expect.any(String) }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Cancellation requested",
    );

    await expect(requestExecutionCancellation("wf_not_active")).resolves.toEqual({
      outcome: "not_found",
    });
    act(() => unregister());
    unmount();
  });

  it("disables the native button while its exact cancellation is pending", async () => {
    let resolveCancellation:
      | ((value: { outcome: "accepted"; status: string }) => void)
      | undefined;
    mocks.cancelWorkflowJob.mockReturnValue(
      new Promise((resolve) => {
        resolveCancellation = resolve;
      }),
    );
    const unregister = register();
    const { unmount } = render(<ActiveExecutionControl />);
    const cancel = screen.getByRole("button", {
      name: `Cancel execution ${executionId} for Acceptance cancellation control`,
    });

    fireEvent.click(cancel);
    expect(cancel).toBeDisabled();
    expect(cancel).toHaveTextContent("Cancelling…");
    resolveCancellation?.({ outcome: "accepted", status: "running" });
    await waitFor(() => expect(cancel).toBeEnabled());

    act(() => unregister());
    unmount();
  });

  it("keeps each active execution disabled until its own cancellation settles", async () => {
    const firstId = "wf_pending_first";
    const secondId = "wf_pending_second";
    let resolveFirst:
      | ((value: { outcome: "accepted"; status: string }) => void)
      | undefined;
    let resolveSecond:
      | ((value: { outcome: "accepted"; status: string }) => void)
      | undefined;
    mocks.cancelWorkflowJob.mockImplementation((jobId: string) =>
      new Promise((resolve) => {
        if (jobId === firstId) resolveFirst = resolve;
        if (jobId === secondId) resolveSecond = resolve;
      }),
    );
    const unregisterFirst = register(vi.fn(async () => undefined), firstId);
    const unregisterSecond = register(vi.fn(async () => undefined), secondId);
    const { unmount } = render(<ActiveExecutionControl />);
    const first = screen.getByRole("button", {
      name: `Cancel execution ${firstId} for Acceptance cancellation control`,
    });
    const second = screen.getByRole("button", {
      name: `Cancel execution ${secondId} for Acceptance cancellation control`,
    });

    fireEvent.click(first);
    fireEvent.click(second);
    await waitFor(() => {
      expect(first).toBeDisabled();
      expect(second).toBeDisabled();
    });

    resolveFirst?.({ outcome: "accepted", status: "running" });
    await waitFor(() => expect(first).toBeEnabled());
    expect(second).toBeDisabled();

    resolveSecond?.({ outcome: "accepted", status: "running" });
    await waitFor(() => expect(second).toBeEnabled());

    act(() => {
      unregisterFirst();
      unregisterSecond();
    });
    unmount();
  });

  it("uses the complete execution ID and never cancels another active execution", async () => {
    const firstCancel = vi.fn(async () => undefined);
    const secondCancel = vi.fn(async () => undefined);
    const first = register(firstCancel);
    const otherId = "wf_other_active_execution";
    const second = register(secondCancel, otherId);
    const { unmount } = render(<ActiveExecutionControl />);

    fireEvent.click(
      screen.getByRole("button", {
        name: `Cancel execution ${executionId} for Acceptance cancellation control`,
      }),
    );
    await waitFor(() => expect(firstCancel).toHaveBeenCalledOnce());
    expect(secondCancel).not.toHaveBeenCalled();
    expect(mocks.cancelWorkflowJob).toHaveBeenCalledWith(executionId);
    expect(mocks.cancelWorkflowJob).not.toHaveBeenCalledWith(otherId);

    act(() => {
      first();
      second();
    });
    unmount();
  });

  it("keeps workflow-scoped cancellation from reaching action-only sessions", async () => {
    const actionId = "wf_action_only_scope";
    const actionCancel = vi.fn(async () => undefined);
    const workflowId = "wf_workflow_scope";
    const workflowCancel = vi.fn(async () => undefined);
    const unregisterAction = registerActiveExecution({
      kind: "button-actions",
      executionId: actionId,
      buttonId: "button-actions",
      displayName: "Action-only execution",
      revisionHash: `wb1:${"b".repeat(64)}`,
      grantId: "grant-actions",
      requiredCapabilities: ["window.inspect"],
      timeoutMs: 5_000,
      cancelNativeSession: actionCancel,
    });
    const unregisterWorkflow = register(workflowCancel, workflowId);

    await expect(
      requestExecutionCancellation(actionId, "workflow"),
    ).resolves.toEqual({ outcome: "not_cancellable" });
    expect(actionCancel).not.toHaveBeenCalled();
    expect(mocks.cancelWorkflowJob).not.toHaveBeenCalled();

    await expect(
      requestExecutionCancellation(workflowId, "workflow"),
    ).resolves.toMatchObject({ outcome: "accepted" });
    expect(workflowCancel).toHaveBeenCalledOnce();
    expect(mocks.cancelWorkflowJob).toHaveBeenCalledWith(workflowId);

    act(() => {
      unregisterAction();
      unregisterWorkflow();
    });
  });

  it.each([
    ["already terminal", { outcome: "already_terminal", status: "success" }, "already reached a terminal result"],
    ["not found", { outcome: "not_found" }, "no longer active"],
    ["not cancellable", { outcome: "not_cancellable", status: "paused" }, "no longer cancellable"],
  ] as const)(
    "renders a typed %s outcome without internal error detail",
    async (_label, outcome, expectedMessage) => {
      mocks.cancelWorkflowJob.mockResolvedValue(outcome);
      const unregister = register();
      const { container, unmount } = render(<ActiveExecutionControl />);

      fireEvent.click(
        screen.getByRole("button", {
          name: `Cancel execution ${executionId} for Acceptance cancellation control`,
        }),
      );
      expect(await screen.findByRole("status")).toHaveTextContent(expectedMessage);
      expect(container.textContent).not.toContain("sessionToken");
      expect(container.textContent).not.toContain("C:\\private");

      act(() => unregister());
      unmount();
    },
  );

  it("retries native invalidation for an existing stop request without duplicate evidence", async () => {
    mocks.cancelWorkflowJob.mockResolvedValue({
      outcome: "already_requested",
      status: "running",
    });
    const cancelNativeSession = vi.fn(async () => undefined);
    const unregister = register(cancelNativeSession);

    await expect(requestExecutionCancellation(executionId)).resolves.toMatchObject({
      outcome: "already_requested",
    });
    expect(cancelNativeSession).toHaveBeenCalledOnce();
    expect(mocks.appendWorkflowLog).not.toHaveBeenCalled();
    expect(mocks.updateExecution).not.toHaveBeenCalled();

    act(() => unregister());
  });

  it("does not dispatch a second native cancel after an accepted request has settled", async () => {
    const cancelNativeSession = vi.fn(async () => undefined);
    const unregister = register(cancelNativeSession);

    await expect(requestExecutionCancellation(executionId)).resolves.toMatchObject({
      outcome: "accepted",
    });
    await expect(requestExecutionCancellation(executionId)).resolves.toEqual({
      outcome: "already_requested",
    });

    expect(cancelNativeSession).toHaveBeenCalledOnce();
    expect(mocks.cancelWorkflowJob).toHaveBeenCalledOnce();
    act(() => unregister());
  });

  it("invalidates the exact native session even when cancellation metadata cannot persist", async () => {
    mocks.appendWorkflowLog.mockRejectedValueOnce(
      new Error("private database write failed"),
    );
    const cancelNativeSession = vi.fn(async () => undefined);
    const unregister = register(cancelNativeSession);

    await expect(requestExecutionCancellation(executionId)).resolves.toMatchObject({
      outcome: "accepted",
      metadataRecorded: false,
    });
    expect(cancelNativeSession).toHaveBeenCalledOnce();

    act(() => unregister());
  });

  it("invalidates the native session before reporting an unavailable workflow cancellation trail", async () => {
    mocks.cancelWorkflowJob.mockRejectedValueOnce(
      new Error("private database write failed"),
    );
    const cancelNativeSession = vi.fn(async () => undefined);
    const unregister = register(cancelNativeSession);

    await expect(requestExecutionCancellation(executionId)).resolves.toEqual({
      outcome: "cancellation_failed",
    });
    expect(cancelNativeSession).toHaveBeenCalledOnce();

    act(() => unregister());
  });

  it("cancels an action-only execution through its exact native session and its existing canonical record", async () => {
    const cancelNativeSession = vi.fn(async () => undefined);
    const unregister = registerActiveExecution({
      kind: "button-actions",
      executionId: "wf_action_only",
      buttonId: "button-actions",
      displayName: "One-off button actions",
      revisionHash: `wb1:${"b".repeat(64)}`,
      grantId: "grant-actions",
      requiredCapabilities: ["window.inspect"],
      timeoutMs: 5_000,
      cancelNativeSession,
    });
    const { unmount } = render(<ActiveExecutionControl />);

    const cancel = screen.getByRole("button", {
      name: "Cancel button actions execution wf_action_only for One-off button actions",
    });
    // Native buttons provide Enter/Space activation without a custom key
    // listener that could double-submit cancellation in a real browser.
    expect(cancel.tagName).toBe("BUTTON");
    fireEvent.click(cancel);

    await waitFor(() => expect(cancelNativeSession).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.cancelWorkflowJob).toHaveBeenCalledWith("wf_action_only"));
    await waitFor(() => expect(mocks.appendWorkflowLog).toHaveBeenCalledWith("wf_action_only", "warn", "workflow_cancellation_requested", expect.any(Object)));
    expect(mocks.updateExecution).toHaveBeenCalledWith("wf_action_only", expect.objectContaining({ cancellationRequestedAt: expect.any(String) }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Cancellation requested",
    );

    act(() => unregister());
    unmount();
  });

  it("reports a native cancellation failure without rendering raw error data", async () => {
    const unregister = register(
      vi.fn(async () => {
        throw new Error("C:\\private\\core.db token=super-secret");
      }),
    );
    const { container, unmount } = render(<ActiveExecutionControl />);

    fireEvent.click(
      screen.getByRole("button", {
        name: `Cancel execution ${executionId} for Acceptance cancellation control`,
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "could not close the native session",
    );
    expect(container.textContent).not.toContain("core.db");
    expect(container.textContent).not.toContain("super-secret");

    act(() => unregister());
    unmount();
  });
});
