import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { WorkflowHealthWidget } from "../../src/widgets/WorkflowHealthWidget";

vi.mock("../../src/services/workflowService", () => ({
  WorkflowService: {
    getExecutions: vi.fn().mockResolvedValue([]),
  },
}));

describe("WorkflowHealthWidget accessibility", () => {
  it("renders key labels for screen readers", async () => {
    render(<WorkflowHealthWidget />);

    expect(await screen.findByText("Running")).toBeInTheDocument();
    expect(await screen.findByText("Succeeded")).toBeInTheDocument();
    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(await screen.findByText("Success Rate")).toBeInTheDocument();
  });
});
