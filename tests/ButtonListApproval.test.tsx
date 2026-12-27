import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LiveAuthorizationResult,
  LiveAuthorizationSnapshot,
  WorkflowCapabilityGrant,
} from "../src/lib/security";
import { NativeExecutionError } from "../src/lib/security";
import { resetExecutionCoordinatorForTest } from "../src/services/executionCoordinator";
import { ButtonListPage } from "../src/pages/ButtonListPage";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  reload: vi.fn(),
  getLiveAuthorization: vi.fn(),
  approveLiveAuthorization: vi.fn(),
  executeButton: vi.fn(),
  getButtons: vi.fn(),
  getExecution: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("../src/lib/nw-bridge", () => ({
  createButtonEngine: () => ({
    load: mocks.load,
    reload: mocks.reload,
    getLiveAuthorization: mocks.getLiveAuthorization,
    approveLiveAuthorization: mocks.approveLiveAuthorization,
    executeButton: mocks.executeButton,
  }),
  wbLogger: {
    info: mocks.info,
    warn: mocks.warn,
  },
}));

vi.mock("../src/services/workflowService", () => ({
  WorkflowService: {
    getButtons: mocks.getButtons,
    getExecution: mocks.getExecution,
  },
}));

vi.mock("../src/components/PlacementPreview", () => ({
  PlacementPreview: () => null,
}));

vi.mock("../src/widgets/WorkflowBoardWidget", () => ({
  WorkflowBoardWidget: () => <div data-testid="workflow-board" />,
}));

vi.mock("../src/widgets/ButtonGridWidget", () => ({
  ButtonGridWidget: () => <div data-testid="button-grid" />,
}));

vi.mock("../src/widgets/RecentExecutionsWidget", () => ({
  RecentExecutionsWidget: () => null,
}));

const revisionHash = `wb1:${"a".repeat(64)}`;
const changedRevisionHash = `wb1:${"b".repeat(64)}`;

const snapshot: LiveAuthorizationSnapshot = {
  subjectType: "workflow",
  subjectId: "workflow-approval-test",
  displayName: "Approval test workflow",
  revisionHash,
  requiredCapabilities: ["clipboard.read", "http.request"],
};

const changedSnapshot: LiveAuthorizationSnapshot = {
  ...snapshot,
  revisionHash: changedRevisionHash,
};

const grant: WorkflowCapabilityGrant = {
  schemaVersion: 1,
  id: "grant-approval-test",
  subjectType: snapshot.subjectType,
  subjectId: snapshot.subjectId,
  revisionHash: snapshot.revisionHash,
  capabilities: [...snapshot.requiredCapabilities],
  approvedAt: "2026-07-23T12:00:00.000Z",
  source: "local-user",
};

const button = {
  id: "button-approval-test",
  title: snapshot.displayName,
  icon: "default",
  triggers: [],
  context: { type: "global" as const },
  workflow: { id: snapshot.subjectId },
  isEnabled: true,
};

const buttonActionsSnapshot: LiveAuthorizationSnapshot = {
  ...snapshot,
  subjectType: "button-actions",
  subjectId: button.id,
};

function approvalRequired(
  value: LiveAuthorizationSnapshot = snapshot,
): LiveAuthorizationResult {
  return {
    status: "approval_required",
    code: "WORKFLOW_APPROVAL_REQUIRED",
    reason: "missing",
    snapshot: value,
    missingCapabilities: [...value.requiredCapabilities],
  };
}

function approved(
  value: LiveAuthorizationSnapshot = snapshot,
): LiveAuthorizationResult {
  return {
    status: "approved",
    snapshot: value,
    grant: {
      ...grant,
      subjectType: value.subjectType,
      subjectId: value.subjectId,
      revisionHash: value.revisionHash,
      capabilities: [...value.requiredCapabilities],
    },
  };
}

function terminalExecution(instanceId: string, status: string) {
  return {
    workflowId: snapshot.subjectId,
    instanceId,
    variables: new Map(),
    startedAt: "2026-08-08T12:00:00.000Z",
    finishedAt: "2026-08-08T12:00:01.000Z",
    status,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <ButtonListPage />
    </MemoryRouter>,
  );
}

async function openApprovalDialog() {
  const runButton = await screen.findByRole("button", {
    name: `Run ${button.title}`,
  });
  fireEvent.click(runButton);
  const dialog = await screen.findByRole("dialog", {
    name: "Approve this exact revision?",
  });
  return { dialog, runButton };
}

async function runApprovedWorkflow() {
  mocks.getLiveAuthorization.mockResolvedValue(approved());
  renderPage();

  fireEvent.click(
    await screen.findByRole("button", { name: `Run ${button.title}` }),
  );

  await waitFor(() => expect(mocks.executeButton).toHaveBeenCalledTimes(1));
  const executionId = mocks.executeButton.mock.calls[0]?.[1]?.executionId;
  expect(executionId).toMatch(/^wf_/);
  await waitFor(() =>
    expect(mocks.getExecution).toHaveBeenCalledWith(executionId),
  );
}

describe("ButtonListPage capability approval", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetExecutionCoordinatorForTest();
    mocks.load.mockResolvedValue(undefined);
    mocks.reload.mockResolvedValue(undefined);
    mocks.getButtons.mockResolvedValue([button]);
    mocks.getLiveAuthorization.mockResolvedValue(approvalRequired());
    mocks.approveLiveAuthorization.mockResolvedValue(grant);
    mocks.executeButton.mockResolvedValue(undefined);
    mocks.getExecution.mockImplementation((instanceId: string) =>
      Promise.resolve(terminalExecution(instanceId, "completed")),
    );
    vi.stubGlobal(
      "requestAnimationFrame",
      (callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      },
    );
  });

  it("shows an accessible exact-revision dialog and cancel grants or executes nothing", async () => {
    renderPage();

    const { dialog, runButton } = await openApprovalDialog();

    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription(
      /Approval test workflow can run only with an approval matching the revision and capabilities shown here/,
    );
    expect(screen.getByText("workflow")).toBeVisible();
    expect(screen.getByText("Run timeout")).toBeVisible();
    expect(dialog).toHaveTextContent("2 minutes");
    expect(screen.getByText("wb1:aaaaaaaa…aaaaaaaa")).toBeVisible();
    expect(screen.getByText("clipboard.read")).toBeVisible();
    expect(
      screen.getByText("Read text currently stored on the clipboard."),
    ).toBeVisible();
    expect(screen.getByText("http.request")).toBeVisible();
    expect(screen.getByText("Higher risk")).toBeVisible();
    fireEvent.click(
      screen.getByText("Full revision hash", { selector: "summary" }),
    );
    expect(screen.getByText(revisionHash)).toBeVisible();

    const cancel = screen.getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(runButton).toHaveFocus();
    expect(mocks.approveLiveAuthorization).not.toHaveBeenCalled();
    expect(mocks.executeButton).not.toHaveBeenCalled();
  });

  it("traps keyboard focus and Escape cancels without granting or running", async () => {
    renderPage();
    const { dialog, runButton } = await openApprovalDialog();
    const summary = screen.getByText("Full revision hash", {
      selector: "summary",
    });
    const approve = screen.getByRole("button", { name: "Approve and run" });
    const cancel = screen.getByRole("button", { name: "Cancel" });

    await waitFor(() => expect(cancel).toHaveFocus());

    approve.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(summary).toHaveFocus();

    summary.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(approve).toHaveFocus();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(runButton).toHaveFocus();
    expect(mocks.approveLiveAuthorization).not.toHaveBeenCalled();
    expect(mocks.executeButton).not.toHaveBeenCalled();
  });

  it("persists the exact displayed snapshot, recomputes it, and only then runs live", async () => {
    mocks.getLiveAuthorization
      .mockResolvedValueOnce(approvalRequired())
      .mockResolvedValueOnce(approved());
    renderPage();
    await openApprovalDialog();

    fireEvent.click(screen.getByRole("button", { name: "Approve and run" }));

    await waitFor(() =>
      expect(mocks.executeButton).toHaveBeenCalledWith(button.id, {
        mode: "live",
        executionId: expect.stringMatching(/^wf_/),
        projectTagId: null,
        expectedAuthorizationSnapshot: snapshot,
        expectedGrantId: "grant-approval-test",
        triggerSource: "button-list",
        timeoutMs: 120_000,
      }),
    );
    expect(mocks.approveLiveAuthorization).toHaveBeenCalledWith(
      button.id,
      snapshot,
    );
    expect(mocks.reload).toHaveBeenCalledTimes(2);
    expect(mocks.getLiveAuthorization).toHaveBeenCalledTimes(2);
    expect(
      mocks.approveLiveAuthorization.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.executeButton.mock.invocationCallOrder[0]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Workflow completed.");
  });

  it("exposes every timeout as an accessible radio and binds the selected non-default value", async () => {
    mocks.getLiveAuthorization
      .mockResolvedValueOnce(approvalRequired())
      .mockResolvedValueOnce(approved());
    renderPage();

    const timeoutOptions = await screen.findAllByRole("radio");
    expect(timeoutOptions).toHaveLength(6);
    expect(
      screen.getByRole("radio", { name: "2 minutes (default)" }),
    ).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "10 minutes" }));
    expect(screen.getByRole("radio", { name: "10 minutes" })).toBeChecked();
    expect(screen.getByText(/Selected: 10 minutes\./)).toBeVisible();

    const { dialog } = await openApprovalDialog();
    expect(dialog).toHaveTextContent("10 minutes");
    fireEvent.click(screen.getByRole("button", { name: "Approve and run" }));

    await waitFor(() =>
      expect(mocks.executeButton).toHaveBeenCalledWith(button.id, {
        mode: "live",
        executionId: expect.stringMatching(/^wf_/),
        projectTagId: null,
        expectedAuthorizationSnapshot: snapshot,
        expectedGrantId: "grant-approval-test",
        triggerSource: "button-list",
        timeoutMs: 600_000,
      }),
    );
  });

  it("presents only an authoritative completed execution as success", async () => {
    mocks.getExecution.mockImplementation((instanceId: string) =>
      Promise.resolve(terminalExecution(instanceId, "completed")),
    );
    await runApprovedWorkflow();

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Workflow completed.");
    expect(status).toHaveClass("button-status--success");
  });

  it("fails closed for button actions without durable terminal truth", async () => {
    mocks.getLiveAuthorization.mockResolvedValue(
      approved(buttonActionsSnapshot),
    );
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: `Run ${button.title}` }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Workflow completion could not be confirmed.",
    );
    expect(alert).toHaveClass("button-status--error");
    expect(alert).not.toHaveClass("button-status--success");
    expect(mocks.getExecution).toHaveBeenCalledOnce();
  });

  it.each([
    ["cancelled", "Workflow cancelled."],
    ["timed_out", "Workflow timed out."],
    ["failed", "Workflow failed."],
  ] as const)(
    "presents a %s execution as a non-success terminal outcome",
    async (executionStatus, message) => {
      mocks.getExecution.mockImplementation((instanceId: string) =>
        Promise.resolve(terminalExecution(instanceId, executionStatus)),
      );
      await runApprovedWorkflow();

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(message);
      expect(alert).toHaveClass("button-status--error");
      expect(alert).not.toHaveClass("button-status--success");
    },
  );

  it("fails closed when the execution record is missing", async () => {
    mocks.getExecution.mockResolvedValue(undefined);
    await runApprovedWorkflow();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Workflow completion could not be confirmed.",
    );
    expect(alert).toHaveClass("button-status--error");
  });

  it("fails closed when the execution record is malformed", async () => {
    mocks.getExecution.mockResolvedValue({ status: "completed" });
    await runApprovedWorkflow();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Workflow completion could not be confirmed.",
    );
    expect(alert).toHaveClass("button-status--error");
  });

  it.each([
    ["running", false],
    ["unexpected-status", true],
  ])(
    "fails closed for a %s execution status",
    async (executionStatus, terminal) => {
      mocks.getExecution.mockImplementation((instanceId: string) =>
        Promise.resolve(
          terminal
            ? terminalExecution(instanceId, executionStatus)
            : {
                ...terminalExecution(instanceId, executionStatus),
                finishedAt: undefined,
              },
        ),
      );
      await runApprovedWorkflow();

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        "Workflow completion could not be confirmed.",
      );
      expect(alert).toHaveClass("button-status--error");
    },
  );

  it("keeps the dialog open and reports a readable race error when the revision changes", async () => {
    mocks.getLiveAuthorization
      .mockResolvedValueOnce(approvalRequired())
      .mockResolvedValueOnce(approved(changedSnapshot));
    renderPage();
    await openApprovalDialog();

    fireEvent.click(screen.getByRole("button", { name: "Approve and run" }));

    const raceMessages = await screen.findAllByText(
      "The workflow changed while approval was being reviewed. Nothing ran.",
    );
    expect(raceMessages.length).toBeGreaterThan(0);
    expect(
      screen.getByRole("dialog", { name: "Approve this exact revision?" }),
    ).toBeVisible();
    expect(mocks.approveLiveAuthorization).toHaveBeenCalledWith(
      button.id,
      snapshot,
    );
    expect(mocks.executeButton).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledWith("Button approval failed", {
      errorName: "WorkflowAuthorizationError",
      code: "WORKFLOW_REVISION_CHANGED",
    });
  });

  it("reports a typed native approval-run denial without exposing its raw message", async () => {
    mocks.getLiveAuthorization
      .mockResolvedValueOnce(approvalRequired())
      .mockResolvedValueOnce(approved());
    mocks.executeButton.mockRejectedValue(
      new NativeExecutionError(
        "NATIVE_CONSENT_DENIED",
        "private native approval diagnostic",
      ),
    );
    renderPage();
    await openApprovalDialog();

    fireEvent.click(screen.getByRole("button", { name: "Approve and run" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Native execution was denied (NATIVE_CONSENT_DENIED).",
    );
    expect(alert).not.toHaveTextContent("private native approval diagnostic");
    expect(mocks.warn).toHaveBeenCalledWith("Button approval failed", {
      errorName: "Error",
      code: "NATIVE_CONSENT_DENIED",
    });
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(
      "private native approval diagnostic",
    );
  });

  it("redacts an arbitrary approval error from the dialog, status, and logs", async () => {
    const sensitiveDiagnostic =
      "SQL failure at C:\\private\\workflow.db with payload=secret";
    mocks.approveLiveAuthorization.mockRejectedValue(
      new Error(sensitiveDiagnostic),
    );
    renderPage();
    await openApprovalDialog();

    fireEvent.click(screen.getByRole("button", { name: "Approve and run" }));

    const messages = await screen.findAllByText("Approval failed.");
    expect(messages.length).toBeGreaterThan(0);
    expect(screen.queryByText(sensitiveDiagnostic)).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("Approval failed.");
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) {
      expect(alert).toHaveTextContent("Approval failed.");
      expect(alert).not.toHaveTextContent(sensitiveDiagnostic);
    }
    expect(mocks.warn).toHaveBeenCalledWith("Button approval failed", {
      errorName: "Error",
    });
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(
      sensitiveDiagnostic,
    );
    expect(mocks.executeButton).not.toHaveBeenCalled();
  });

  it("maps an unknown non-Error approval rejection to fixed redacted evidence", async () => {
    const sensitiveRejection = {
      name: "private rejection type",
      message: "private non-error payload",
      path: "C:\\private\\workflow.db",
    };
    mocks.approveLiveAuthorization.mockRejectedValue(sensitiveRejection);
    renderPage();
    await openApprovalDialog();

    fireEvent.click(screen.getByRole("button", { name: "Approve and run" }));

    const messages = await screen.findAllByText("Approval failed.");
    expect(messages.length).toBeGreaterThan(0);
    expect(screen.getByRole("dialog")).toHaveTextContent("Approval failed.");
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) {
      expect(alert).toHaveTextContent("Approval failed.");
      expect(alert).not.toHaveTextContent("private non-error payload");
    }
    expect(mocks.warn).toHaveBeenCalledWith("Button approval failed", {
      errorName: "Error",
    });
    const logged = JSON.stringify(mocks.warn.mock.calls);
    expect(logged).not.toContain("private rejection type");
    expect(logged).not.toContain("private non-error payload");
    expect(logged).not.toContain("C:\\\\private");
    expect(mocks.executeButton).not.toHaveBeenCalled();
  });

  it("renders a typed native denial without exposing its raw message", async () => {
    mocks.getLiveAuthorization.mockResolvedValue(approved());
    mocks.executeButton.mockRejectedValue(
      new NativeExecutionError(
        "NATIVE_CONSENT_DENIED",
        "private native consent details",
      ),
    );
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: `Run ${button.title}` }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Native execution was denied (NATIVE_CONSENT_DENIED).",
    );
    expect(alert).not.toHaveTextContent("private native consent details");
    expect(mocks.warn).toHaveBeenCalledWith(
      "Button execution failed",
      expect.objectContaining({ code: "NATIVE_CONSENT_DENIED" }),
    );
  });

  it("renders a generic execution failure without exposing its diagnostic", async () => {
    mocks.getLiveAuthorization.mockResolvedValue(approved());
    mocks.executeButton.mockRejectedValue(
      new Error("sensitive implementation diagnostic"),
    );
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: `Run ${button.title}` }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Button execution failed.");
    expect(alert).not.toHaveTextContent("sensitive implementation diagnostic");
  });
});
