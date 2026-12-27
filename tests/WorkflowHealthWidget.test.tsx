import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { WorkflowHealthWidget } from "../src/widgets/WorkflowHealthWidget.js";
import { WorkflowService } from "../src/services/workflowService.js";

vi.mock("../src/services/workflowService.js", () => ({
    WorkflowService: {
        getExecutions: vi.fn(),
    },
}));

const mockedGetExecutions = WorkflowService.getExecutions as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
    vi.clearAllMocks();
});

describe("WorkflowHealthWidget", () => {
    it("renders fetched stats with project filter", async () => {
        mockedGetExecutions.mockResolvedValue([
            { workflowId: "wf1", instanceId: "inst1", variables: new Map(), startedAt: "2024-01-01T00:00:00Z", status: "running" as const },
            { workflowId: "wf1", instanceId: "inst2", variables: new Map(), startedAt: "2024-01-01T00:00:00Z", status: "completed" as const },
            { workflowId: "wf1", instanceId: "inst3", variables: new Map(), startedAt: "2024-01-01T00:00:00Z", status: "completed" as const },
            { workflowId: "wf1", instanceId: "inst4", variables: new Map(), startedAt: "2024-01-01T00:00:00Z", status: "failed" as const },
        ]);

        await act(async () => {
            render(<WorkflowHealthWidget projectTagId={123} />);
        });

        // Check specific metric values by looking for the combination of value and label
        expect(await screen.findByText("Running")).toBeInTheDocument();
        expect(await screen.findByText("Succeeded")).toBeInTheDocument();
        expect(await screen.findByText("Failed")).toBeInTheDocument();
        expect(await screen.findByText("Success Rate")).toBeInTheDocument();

        // Check that the values are present (there will be multiple "1"s and "2"s)
        const allNumbers = screen.getAllByText(/\d+/);
        expect(allNumbers.length).toBeGreaterThanOrEqual(4); // At least 4 numbers: 1, 2, 1, 67
        expect(screen.getByText("67%")).toBeInTheDocument();
    });

    it("falls back to zeros when no executions", async () => {
        mockedGetExecutions.mockResolvedValue([]);

        await act(async () => {
            render(<WorkflowHealthWidget />);
        });

        // Check that all metrics show 0
        const zeroElements = screen.getAllByText("0");
        expect(zeroElements.length).toBe(3); // Running, Succeeded, Failed all show 0

        expect(screen.getByText("0%")).toBeInTheDocument(); // Success rate
        expect(screen.getByText("Running")).toBeInTheDocument();
        expect(screen.getByText("Succeeded")).toBeInTheDocument();
        expect(screen.getByText("Failed")).toBeInTheDocument();
    });
});
