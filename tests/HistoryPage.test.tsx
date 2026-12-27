import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryPage } from "../src/pages/HistoryPage";

const mocks = vi.hoisted(() => ({ page: vi.fn(), detail: vi.fn(), cancel: vi.fn(), retry: vi.fn(), active: [] as Array<{ executionId: string }> }));
vi.mock("../src/lib/storage/execution-history", () => ({ getHistoryPage: mocks.page, getExecutionDetail: mocks.detail }));
vi.mock("../src/lib/engine/execution-control", () => ({ getActiveExecutionsSnapshot: () => mocks.active,
  subscribeToActiveExecutions: () => () => undefined, requestExecutionCancellation: mocks.cancel }));
vi.mock("../src/components/SavedExecutionFeedback", () => ({ SavedExecutionFeedback: () => null,
  useSavedExecution: () => ({ coordinator: { retry: mocks.retry }, snapshot: { busyButtonIds: [] } }) }));
const run = { instanceId: "exact-run", workflowId: "workflow", buttonId: "saved-button", status: "failed",
  startedAt: "2026-09-01T00:00:00Z", finishedAt: "2026-09-01T00:00:01Z", variables: new Map(), needsReview: false };
function show() { render(<MemoryRouter initialEntries={["/history?executionId=exact-run"]}><HistoryPage /></MemoryRouter>); }
describe("bounded history controls", () => {
  beforeEach(() => {
    vi.resetAllMocks(); mocks.active = [];
    mocks.page.mockResolvedValue({ executions: [run], legacyReviewCount: 0, nextCursor: { time: 1, id: "exact-run" } });
    mocks.detail.mockResolvedValue({ execution: run, timeline: [{ id: "log", timestamp: run.startedAt, code: "workflow_failed", metadata: {} }] });
  });
  it("loads exact detail and retries through current approval", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Retry with current approval" }));
    expect(mocks.retry).toHaveBeenCalledWith("exact-run", 120000, expect.any(HTMLButtonElement));
    expect(screen.getByRole("button", { name: "Cancel this run" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Older runs" }));
    await waitFor(() => expect(mocks.page).toHaveBeenCalledWith({ cursor: { time: 1, id: "exact-run" } }));
  });
  it("cancels only the selected active ID and reports persistence failure safely", async () => {
    mocks.active = [{ executionId: "exact-run" }, { executionId: "other-run" }];
    mocks.detail.mockResolvedValue({ execution: { ...run, status: "running" }, timeline: [] });
    mocks.cancel.mockRejectedValue(new Error("private transport details"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel this run" }));
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith("exact-run"));
    expect(await screen.findByText(/Cancellation could not be confirmed/)).toBeVisible();
    expect(screen.queryByText(/private transport/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry with current approval" })).toBeDisabled();
  });
  it("reports a missing record without inventing completion", async () => {
    mocks.detail.mockResolvedValue(undefined);
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("This execution was not found.");
    expect(screen.queryByRole("button", { name: "Retry with current approval" })).not.toBeInTheDocument();
  });
});
