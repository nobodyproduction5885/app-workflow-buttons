import type { WorkflowExecutionContext } from "../types/workflow";
import { WorkflowAuthorizationError } from "../lib/security";

/**
 * Legacy compatibility boundary. A workflow does not carry button context, so
 * it cannot establish the exact executable subject required by the project.
 * Callers must execute an authorized button through ButtonEngine instead.
 */
export async function executeWorkflow(
  workflowId: string,
): Promise<WorkflowExecutionContext> {
  void workflowId;
  throw new WorkflowAuthorizationError(
    "WORKFLOW_APPROVAL_REQUIRED",
    "Direct workflow execution is unavailable; execute an approved button instead",
  );
}
