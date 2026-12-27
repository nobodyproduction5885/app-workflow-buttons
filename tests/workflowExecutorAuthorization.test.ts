import { describe, expect, it, vi } from "vitest";
import { executeWorkflow } from "../src/services/workflowExecutor";

const mocks = vi.hoisted(() => ({
  getWorkflow: vi.fn(),
}));

vi.mock("../src/services/workflowService", () => ({
  WorkflowService: {
    getWorkflow: mocks.getWorkflow,
  },
}));

describe("legacy direct workflow execution", () => {
  it("denies with a typed code before reading or mutating workflow storage", async () => {
    await expect(executeWorkflow("workflow")).rejects.toMatchObject({
      code: "WORKFLOW_APPROVAL_REQUIRED",
    });
    expect(mocks.getWorkflow).not.toHaveBeenCalled();
  });
});
