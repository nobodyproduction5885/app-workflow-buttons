import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workflow } from "../src/lib/core";
import { WorkflowEditorPage } from "../src/pages/WorkflowEditorPage";
import { resetExecutionCoordinatorForTest } from "../src/services/executionCoordinator";

const mocks = vi.hoisted(() => ({
  getWorkflows: vi.fn(), getWorkflow: vi.fn(), updateWorkflow: vi.fn(), createWorkflow: vi.fn(),
  getButtons: vi.fn(), getButton: vi.fn(), updateButton: vi.fn(), createButton: vi.fn(),
  executeButton: vi.fn(), reload: vi.fn(), getLiveAuthorization: vi.fn(),
}));
vi.mock("../src/services/workflowService", () => ({ WorkflowService: mocks }));
vi.mock("../src/lib/nw-bridge", () => ({ createButtonEngine: () => mocks,
  wbLogger: { warn: vi.fn() } }));
vi.mock("../src/components/WorkflowGraphEditor", () => ({ WorkflowGraphEditor: () => <div>Graph</div> }));

const workflow: Workflow = { id: "workflow", name: "Draft inspection", variables: [],
  entryOpId: "op", ops: [{ id: "op", kind: "clipboard_get" }] };
const button = { id: "button", title: "First subject", icon: "bolt", triggers: [],
  context: { type: "global" }, workflow: { id: workflow.id }, isEnabled: true };
const secondButton = { ...button, id: "button-two", title: "Second subject" };
function renderEditor() { render(<MemoryRouter><WorkflowEditorPage /></MemoryRouter>); }
function expectNoSaveOrRun() {
  for (const spy of [mocks.updateWorkflow, mocks.createWorkflow, mocks.updateButton,
    mocks.createButton, mocks.executeButton, mocks.reload, mocks.getLiveAuthorization]) {
    expect(spy).not.toHaveBeenCalled();
  }
}

describe("WorkflowEditorPage draft and saved subject boundaries", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetExecutionCoordinatorForTest();
    mocks.getWorkflows.mockResolvedValue([workflow]);
    mocks.getWorkflow.mockResolvedValue(workflow);
    mocks.updateWorkflow.mockImplementation(async (_id, value) => value);
    mocks.createWorkflow.mockImplementation(async value => value);
    mocks.getButtons.mockResolvedValue([button, secondButton]);
    mocks.getButton.mockResolvedValue(secondButton);
    mocks.createButton.mockResolvedValue(button);
    mocks.reload.mockResolvedValue(undefined);
    mocks.getLiveAuthorization.mockResolvedValue({ status: "invalid", validationIssues: [] });
  });

  it("validates and simulates edits in memory without save, authority, or engine calls", async () => {
    renderEditor();
    fireEvent.change(await screen.findByLabelText("Workflow name"), { target: { value: "Unsaved changed draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Validate" }));
    expect(screen.getByText(/Validation valid/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Simulate" }));
    expect(screen.getByText(/Simulation valid/)).toBeVisible();
    expect(screen.getByText(/1 planned operations/)).toBeVisible();
    expect(screen.getByText(/existence are unverified/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Run live" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Step through unavailable" })).toBeDisabled();
    expectNoSaveOrRun();
  });

  it("keeps the initial sample unsaved during simulation", async () => {
    mocks.getWorkflows.mockResolvedValue([]);
    renderEditor();
    expect(await screen.findByText("Sample workflow is an unsaved draft.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Simulate" }));
    expect(screen.getByText(/Simulation valid/)).toBeVisible();
    expectNoSaveOrRun();
  });

  it("requires an explicitly selected button and rechecks the saved workflow before live run", async () => {
    renderEditor();
    const selector = await screen.findByLabelText("Saved button");
    expect(selector).toHaveValue("");
    fireEvent.change(selector, { target: { value: secondButton.id } });
    fireEvent.click(screen.getByRole("button", { name: "Run live" }));
    await waitFor(() => expect(mocks.getLiveAuthorization).toHaveBeenCalledWith(secondButton.id));
    expect(mocks.getLiveAuthorization).not.toHaveBeenCalledWith(button.id);
    expect(mocks.executeButton).not.toHaveBeenCalled();
    expect(mocks.updateButton).not.toHaveBeenCalled();
  });

  it("allows stale draft simulation but refuses a live run against a changed saved revision", async () => {
    mocks.getWorkflow.mockResolvedValue({ ...workflow, name: "Changed elsewhere" });
    renderEditor();
    fireEvent.change(await screen.findByLabelText("Saved button"), { target: { value: secondButton.id } });
    fireEvent.click(screen.getByRole("button", { name: "Simulate" }));
    expect(screen.getByText(/Simulation valid/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Run live" }));
    expect(await screen.findByText("Save changes before running live.")).toBeVisible();
    expectNoSaveOrRun();
  });

  it("coalesces Save and preserves all existing linked button names and contexts", async () => {
    let finish!: (value: Workflow) => void;
    mocks.updateWorkflow.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    renderEditor();
    const save = await screen.findByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(mocks.updateWorkflow).toHaveBeenCalledOnce();
    finish(workflow);
    expect(await screen.findByText("Workflow saved.")).toBeVisible();
    expect(mocks.createWorkflow).not.toHaveBeenCalled();
    expect(mocks.createButton).not.toHaveBeenCalled();
    expect(mocks.updateButton).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Saved button")).toHaveValue("");
  });

  it("preserves newer local edits when an earlier save resolves", async () => {
    let finish!: () => void;
    let submitted!: Workflow;
    mocks.updateWorkflow.mockImplementationOnce(async (_id, value) => {
      submitted = value;
      await new Promise<void>((resolve) => { finish = resolve; });
      return value;
    });
    renderEditor();
    const name = await screen.findByLabelText("Workflow name");
    fireEvent.change(name, { target: { value: "Submitted draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateWorkflow).toHaveBeenCalledOnce());
    fireEvent.change(name, { target: { value: "Newer unsaved draft" } });
    finish();
    expect(await screen.findByText("Workflow saved.")).toBeVisible();
    expect(name).toHaveValue("Newer unsaved draft");
    expect(submitted.name).toBe("Submitted draft");
  });

  it("does not replace a new draft when a prior save resolves", async () => {
    let finish!: () => void;
    mocks.updateWorkflow.mockImplementationOnce(async (_id, value) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return value;
    });
    renderEditor();
    await screen.findByLabelText("Workflow name");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateWorkflow).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "New", exact: true }));
    expect(screen.getByLabelText("Workflow name")).toHaveValue("New Workflow");
    finish();
    expect(await screen.findByText("Workflow saved.")).toBeVisible();
    expect(screen.getByLabelText("Workflow name")).toHaveValue("New Workflow");
  });

  it("presents a fixed load failure without rendering driver details", async () => {
    mocks.getWorkflows.mockRejectedValue(new Error("private database diagnostic"));
    renderEditor();
    expect(await screen.findByRole("alert")).toHaveTextContent("Saved workflows could not be loaded.");
    expect(screen.queryByText(/private database/)).not.toBeInTheDocument();
  });
});
