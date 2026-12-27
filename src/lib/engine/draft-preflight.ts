import type { Workflow } from "../core";
import { buildExecutionPreflight, type ExecutionPreflightMode } from "./preflight";

/** Pure draft adapter: never calls storage, a runner, approval, or a platform. */
export function inspectWorkflowDraft(workflow: Workflow, mode: ExecutionPreflightMode) {
  const result = buildExecutionPreflight({
    id: "draft", title: workflow.name, icon: "bolt", triggers: [], isEnabled: true,
    context: { type: "global" }, workflow: { id: workflow.id },
  }, workflow, mode);
  return {
    mode: result.mode, workflowId: workflow.id, valid: result.valid,
    requiredCapabilities: result.requiredCapabilities,
    validationIssues: result.validationIssues,
    plannedOperations: result.plannedOperations,
    subject: "unsaved-draft" as const,
    hostVerification: "Filesystem, executable, and window existence are unverified. No host inspection or effects occurred.",
  };
}
