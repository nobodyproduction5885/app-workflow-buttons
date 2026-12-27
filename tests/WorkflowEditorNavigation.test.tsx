import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowEditorPage } from "../src/pages/WorkflowEditorPage";
import { resetExecutionCoordinatorForTest } from "../src/services/executionCoordinator";
import type { Workflow } from "../src/lib/core";

const mocks = vi.hoisted(() => ({
  getWorkflows: vi.fn(), getWorkflow: vi.fn(), getButtons: vi.fn(), getButton: vi.fn(),
  createWorkflow: vi.fn(), updateWorkflow: vi.fn(), createButton: vi.fn(),
  reload: vi.fn(), executeButton: vi.fn(), getLiveAuthorization: vi.fn(),
}));
vi.mock("../src/services/workflowService", () => ({ WorkflowService: mocks }));
vi.mock("../src/lib/nw-bridge", () => ({
  createButtonEngine: () => mocks, wbLogger: { warn: vi.fn() },
}));
vi.mock("../src/components/WorkflowGraphEditor", () => ({
  WorkflowGraphEditor: () => <div>Graph</div>,
}));

const saved: Workflow = {
  id: "saved-workflow", name: "Saved workflow", variables: [],
  entryOpId: "noop", ops: [{ id: "noop", kind: "noop" }],
};
function LocationProbe() {
  return <output data-testid="location-search">{useLocation().search}</output>;
}

describe("editor new-draft route isolation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetExecutionCoordinatorForTest();
    mocks.getWorkflows.mockResolvedValue([saved]);
    mocks.getButtons.mockResolvedValue([]);
  });

  it.each([
    "workflowId=saved-workflow",
    "id=saved-workflow",
    "workflowId=saved-workflow&id=saved-workflow",
  ])("clears the saved subject selected by %s without saving or running", async (selection) => {
    render(<MemoryRouter initialEntries={[`/workflows?${selection}&view=retained`]}>
      <WorkflowEditorPage /><LocationProbe />
    </MemoryRouter>);
    expect(await screen.findByLabelText("Workflow name")).toHaveValue("Saved workflow");
    fireEvent.click(screen.getByRole("button", { name: "New", exact: true }));
    await waitFor(() => expect(screen.getByLabelText("Workflow name")).toHaveValue("New Workflow"));
    const params = new URLSearchParams(screen.getByTestId("location-search").textContent ?? "");
    expect(params.has("workflowId")).toBe(false);
    expect(params.has("id")).toBe(false);
    expect(params.get("view")).toBe("retained");
    fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: "Unsaved new draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Validate", exact: true }));
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Unsaved new draft");
    expect(screen.getByRole("button", { name: "Run live", exact: true })).toBeDisabled();
    for (const spy of [mocks.createWorkflow, mocks.updateWorkflow, mocks.createButton,
      mocks.reload, mocks.executeButton, mocks.getLiveAuthorization]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
