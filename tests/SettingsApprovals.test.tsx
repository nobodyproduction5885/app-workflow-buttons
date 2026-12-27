import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  WorkflowGrantMalformedError,
  type WorkflowCapabilityGrant,
} from "../src/lib/security";
import { SettingsPage } from "../src/pages/SettingsPage";

const mocks = vi.hoisted(() => ({
  listGrants: vi.fn(),
  revokeGrant: vi.fn(),
  pruneInvalidGrants: vi.fn(),
  getButtons: vi.fn(),
  getWorkflows: vi.fn(),
  inspectFixtures: vi.fn(),
  installFixtures: vi.fn(),
  resetFixtures: vi.fn(),
  loadFixtureDefinition: vi.fn(),
  loadFixtureEngine: vi.fn(),
  executeFixtureButton: vi.fn(),
}));

vi.mock("../src/services/capabilityGrantService", () => ({
  getCapabilityGrantService: () => ({
    listGrants: mocks.listGrants,
    revokeGrant: mocks.revokeGrant,
    pruneInvalidGrants: mocks.pruneInvalidGrants,
  }),
}));

vi.mock("../src/services/workflowService", () => ({
  WorkflowService: {
    getButtons: mocks.getButtons,
    getWorkflows: mocks.getWorkflows,
  },
}));

vi.mock("../src/lib/acceptance/windows-smoke-fixtures", () => ({
  WindowsSmokeFixtureService: class {
    inspect = mocks.inspectFixtures;
    install = mocks.installFixtures;
    reset = mocks.resetFixtures;
  },
  loadWindowsSmokeFixtureDefinition: mocks.loadFixtureDefinition,
}));

vi.mock("../src/lib/nw-bridge", () => ({
  createButtonEngine: () => ({
    load: mocks.loadFixtureEngine,
    executeButton: mocks.executeFixtureButton,
  }),
}));

const fixtureDefinition = {
  records: [
    {
      workflow: { id: "fixture-notepad", ops: [{ id: "launch" }] },
      button: { id: "fixture-notepad-button" },
      expectedCapabilities: ["clipboard.read", "clipboard.write"],
      expectedRevisionHash: `wb1:${"a".repeat(64)}`,
    },
    {
      workflow: { id: "fixture-image-success", ops: [{ id: "match" }] },
      button: { id: "fixture-image-success-button" },
      expectedCapabilities: ["image.match"],
      expectedRevisionHash: `wb1:${"b".repeat(64)}`,
    },
    {
      workflow: { id: "fixture-image-not-found", ops: [{ id: "match" }] },
      button: { id: "fixture-image-not-found-button" },
      expectedCapabilities: ["image.match"],
      expectedRevisionHash: `wb1:${"c".repeat(64)}`,
    },
    {
      workflow: {
        id: "fixture-notepad-control",
        ops: [{ id: "launch" }, { id: "wait" }, { id: "noop" }],
      },
      button: { id: "fixture-notepad-control-button" },
      expectedCapabilities: [
        "process.launch",
        "window.inspect",
        "window.control",
      ],
      expectedRevisionHash: `wb1:${"d".repeat(64)}`,
    },
  ],
};

const activeGrant: WorkflowCapabilityGrant = {
  schemaVersion: 1,
  id: "grant-active",
  subjectType: "workflow",
  subjectId: "workflow-one",
  revisionHash: `wb1:${"c".repeat(64)}`,
  capabilities: ["clipboard.read", "http.request"],
  approvedAt: "2026-07-23T12:00:00.000Z",
  source: "local-user",
};

const revokedGrant: WorkflowCapabilityGrant = {
  schemaVersion: 1,
  id: "grant-revoked",
  subjectType: "button-actions",
  subjectId: "button-two",
  revisionHash: `wb1:${"d".repeat(64)}`,
  capabilities: [],
  approvedAt: "2026-07-22T12:00:00.000Z",
  source: "local-user",
  revokedAt: "2026-07-23T13:00:00.000Z",
};

const activeGrantAfterRevocation: WorkflowCapabilityGrant = {
  ...activeGrant,
  revokedAt: "2026-07-23T14:00:00.000Z",
};

describe("SettingsPage workflow approvals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listGrants.mockResolvedValue([activeGrant, revokedGrant]);
    mocks.revokeGrant.mockResolvedValue(true);
    mocks.pruneInvalidGrants.mockResolvedValue(0);
    mocks.getButtons.mockResolvedValue([
      { id: "button-two", title: "Fallback button" },
    ]);
    mocks.getWorkflows.mockResolvedValue([
      { id: "workflow-one", name: "Safe workflow" },
    ]);
    mocks.inspectFixtures.mockResolvedValue({
      status: "absent",
      installed: false,
      detailCode: "FIXTURE_ABSENT",
    });
    mocks.installFixtures.mockResolvedValue({
      created: true,
      collectionId: "wb-acceptance-windows-smoke-v1",
      workflowCount: 4,
      buttonCount: 4,
    });
    mocks.resetFixtures.mockResolvedValue({
      collectionRemoved: true,
      workflowsRemoved: 4,
      buttonsRemoved: 4,
      grantsRemoved: 1,
      executionsRemoved: 2,
      jobsRemoved: 0,
      jobLogsRemoved: 0,
      runsRemoved: 0,
      runLogsRemoved: 0,
      hotkeySyncRequired: false,
    });
    mocks.loadFixtureDefinition.mockResolvedValue(fixtureDefinition);
    mocks.loadFixtureEngine.mockResolvedValue(undefined);
    mocks.executeFixtureButton.mockImplementation(async (buttonId: string) => {
      const record = fixtureDefinition.records.find(
        (candidate) => candidate.button.id === buttonId,
      )!;
      return {
        mode: "simulate",
        valid: true,
        requiredCapabilities: record.expectedCapabilities,
        plannedOperations: record.workflow.ops,
      };
    });
  });

  it("lists active and revoked grants without exposing executable payloads, then revokes one grant", async () => {
    mocks.listGrants
      .mockResolvedValueOnce([activeGrant, revokedGrant])
      .mockResolvedValueOnce([activeGrantAfterRevocation, revokedGrant]);

    render(<SettingsPage />);

    const list = await screen.findByRole("list", {
      name: "Workflow approvals",
    });
    expect(list).toBeVisible();
    expect(screen.getByRole("heading", { name: "Safe workflow" })).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Fallback button" }),
    ).toBeVisible();
    expect(screen.getAllByText("Active")).toHaveLength(1);
    expect(screen.getAllByText("Revoked")).toHaveLength(1);
    expect(screen.getByText("clipboard.read, http.request")).toBeVisible();
    expect(screen.getByText("None (data-only)")).toBeVisible();
    expect(screen.getByText("wb1:cccccccc…cccccccc")).toBeVisible();
    expect(
      document.querySelector(
        'time[datetime="2026-07-23T12:00:00.000Z"]',
      ),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Revoke approval" }),
    );

    await waitFor(() =>
      expect(mocks.revokeGrant).toHaveBeenCalledWith(activeGrant.id),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Approval revoked.",
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Revoke approval" }),
      ).not.toBeInTheDocument(),
    );
    expect(mocks.listGrants).toHaveBeenCalledTimes(2);
  });

  it("refreshes the approval list only after the explicit refresh action", async () => {
    mocks.listGrants
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([activeGrant]);

    render(<SettingsPage />);

    expect(
      await screen.findByRole("heading", { name: "No workflow approvals" }),
    ).toBeVisible();
    expect(mocks.listGrants).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(
      await screen.findByRole("heading", { name: "Safe workflow" }),
    ).toBeVisible();
    expect(mocks.listGrants).toHaveBeenCalledTimes(2);
  });

  it("prunes only after the explicit maintenance action and refreshes the list", async () => {
    mocks.pruneInvalidGrants.mockResolvedValue(2);
    render(<SettingsPage />);

    await screen.findByRole("list", { name: "Workflow approvals" });
    fireEvent.click(
      screen.getByRole("button", { name: "Prune invalid records" }),
    );

    await waitFor(() =>
      expect(mocks.pruneInvalidGrants).toHaveBeenCalledTimes(1),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Removed 2 invalid approval records.",
    );
    expect(mocks.listGrants).toHaveBeenCalledTimes(2);
  });

  it("shows only a recoverable diagnostic for malformed storage and prunes on request", async () => {
    mocks.listGrants
      .mockRejectedValueOnce(
        new WorkflowGrantMalformedError(
          "raw-secret-json:{token=do-not-render}",
          "Stored approvals are unavailable until repaired.",
        ),
      )
      .mockResolvedValueOnce([]);
    mocks.pruneInvalidGrants.mockResolvedValue(1);

    render(<SettingsPage />);

    const diagnostic = await screen.findByRole("alert");
    expect(diagnostic).toHaveTextContent("Stored approvals need repair");
    expect(diagnostic).toHaveTextContent(
      "Stored approvals are unavailable until repaired.",
    );
    expect(screen.queryByText(/raw-secret-json/)).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Prune invalid records" }),
    );

    await waitFor(() =>
      expect(mocks.pruneInvalidGrants).toHaveBeenCalledTimes(1),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Removed one invalid approval record.",
    );
    expect(
      await screen.findByRole("heading", { name: "No workflow approvals" }),
    ).toBeVisible();
  });

  it("installs and resets acceptance fixtures only after explicit actions", async () => {
    mocks.inspectFixtures
      .mockResolvedValueOnce({
        status: "absent",
        installed: false,
        detailCode: "FIXTURE_ABSENT",
      })
      .mockResolvedValueOnce({
        status: "installed",
        installed: true,
        detailCode: "FIXTURE_INSTALLED",
      })
      .mockResolvedValueOnce({
        status: "absent",
        installed: false,
        detailCode: "FIXTURE_ABSENT",
      })
      .mockResolvedValue({
        status: "absent",
        installed: false,
        detailCode: "FIXTURE_ABSENT",
      });

    render(<SettingsPage />);
    expect(
      await screen.findByText("Status:", { exact: false }),
    ).toHaveTextContent("Not installed");
    expect(mocks.installFixtures).not.toHaveBeenCalled();
    expect(mocks.resetFixtures).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Install acceptance fixtures" }),
    );
    await waitFor(() => expect(mocks.installFixtures).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Installed one acceptance fixture collection",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Reset acceptance fixtures" }),
    );
    await waitFor(() => expect(mocks.resetFixtures).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "4 workflows, 4 buttons, 1 approvals, 2 fixture runs, and 0 fixture jobs removed",
    );
  });

  it("simulates only an exact installed fixture set without requesting live execution", async () => {
    mocks.inspectFixtures.mockResolvedValue({
      status: "installed",
      installed: true,
      detailCode: "FIXTURE_INSTALLED",
    });
    render(<SettingsPage />);

    const simulate = await screen.findByRole("button", {
      name: "Simulate acceptance fixtures",
    });
    expect(simulate).toBeEnabled();
    fireEvent.click(simulate);

    await waitFor(() =>
      expect(mocks.executeFixtureButton).toHaveBeenCalledTimes(4),
    );
    expect(mocks.loadFixtureEngine).toHaveBeenCalledOnce();
    expect(mocks.executeFixtureButton).toHaveBeenNthCalledWith(
      1,
      "fixture-notepad-button",
      { mode: "simulate" },
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Simulation mode did not request native execution.",
    );
    const results = screen.getByRole("list", {
      name: "Acceptance fixture simulation results",
    });
    expect(results).toHaveTextContent("fixture-notepad");
    expect(results).toHaveTextContent(`wb1:${"a".repeat(64)}`);
  });

  it("reports a typed committed error when UI refresh fails after reset", async () => {
    mocks.listGrants
      .mockResolvedValueOnce([activeGrant, revokedGrant])
      .mockRejectedValueOnce(new Error("injected refresh failure"))
      .mockResolvedValue([activeGrant, revokedGrant]);

    render(<SettingsPage />);
    await screen.findByRole("list", { name: "Workflow approvals" });

    fireEvent.click(
      screen.getByRole("button", { name: "Reset acceptance fixtures" }),
    );

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Fixture deletion committed, but follow-up cleanup failed: WindowsSmokeFixtureResetError (FIXTURE_RESET_REFRESH_FAILED).",
    );
    expect(mocks.resetFixtures).toHaveBeenCalledOnce();
    expect(mocks.listGrants).toHaveBeenCalledTimes(3);
  });

  it("ignores a second reset activation while the first reset is still running", async () => {
    let resolveReset:
      | ((value: {
          collectionRemoved: boolean;
          workflowsRemoved: number;
          buttonsRemoved: number;
          grantsRemoved: number;
          executionsRemoved: number;
          jobsRemoved: number;
          jobLogsRemoved: number;
          runsRemoved: number;
          runLogsRemoved: number;
          hotkeySyncRequired: boolean;
        }) => void)
      | undefined;
    mocks.resetFixtures.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReset = resolve;
        }),
    );
    render(<SettingsPage />);
    await screen.findByRole("list", { name: "Workflow approvals" });
    const reset = screen.getByRole("button", {
      name: "Reset acceptance fixtures",
    });

    fireEvent.click(reset);
    fireEvent.click(reset);
    expect(mocks.resetFixtures).toHaveBeenCalledOnce();
    expect(reset).toBeDisabled();

    resolveReset?.({
      collectionRemoved: true,
      workflowsRemoved: 4,
      buttonsRemoved: 4,
      grantsRemoved: 1,
      executionsRemoved: 2,
      jobsRemoved: 4,
      jobLogsRemoved: 16,
      runsRemoved: 0,
      runLogsRemoved: 0,
      hotkeySyncRequired: false,
    });
    await waitFor(() => expect(reset).not.toBeDisabled());
    expect(mocks.resetFixtures).toHaveBeenCalledOnce();
  });
});
