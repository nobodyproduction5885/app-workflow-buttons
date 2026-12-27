import type { Button, Workflow, WorkflowOp } from "../core";
import { validateWorkflow } from "../core/workflow-schema";
import {
  CAPABILITIES,
  deriveCapabilitiesForAction,
  deriveCapabilitiesForWorkflowOp,
  type Capability,
} from "./capabilities";

export type ExecutionPreflightMode = "validate" | "simulate";

export interface ExecutionValidationIssue {
  code: string;
  message: string;
  opId?: string;
}

export type PlannedPathKind = "definite" | "conditional" | "loop";

export interface PlannedOperation {
  opId: string;
  kind: string;
  path: PlannedPathKind;
}

export interface ExecutionPreflightResult {
  mode: ExecutionPreflightMode;
  buttonId: string;
  workflowId?: string;
  valid: boolean;
  requiredCapabilities: Capability[];
  validationIssues: ExecutionValidationIssue[];
  plannedOperations: PlannedOperation[];
}

const CAPABILITY_ORDER = new Map<Capability, number>(
  CAPABILITIES.map((capability, index) => [capability, index]),
);

const PATH_RANK: Record<PlannedPathKind, number> = {
  definite: 0,
  conditional: 1,
  loop: 2,
};

function canonicalize(capabilities: Iterable<Capability>): Capability[] {
  return [...new Set(capabilities)].sort(
    (left, right) =>
      (CAPABILITY_ORDER.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (CAPABILITY_ORDER.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
}

function combinePath(
  current: PlannedPathKind,
  edge: PlannedPathKind,
): PlannedPathKind {
  return PATH_RANK[current] >= PATH_RANK[edge] ? current : edge;
}

function enqueueEdge(
  queue: Array<{ opId: string; path: PlannedPathKind }>,
  opId: string | null | undefined,
  path: PlannedPathKind,
): void {
  if (opId) queue.push({ opId, path });
}

export function planButtonActions(button: Button): PlannedOperation[] {
  return (button.actions ?? []).map((action, index) => ({
    opId: `action:${index}`,
    kind: action.type,
    path: "definite",
  }));
}

export function planWorkflowOperations(workflow: Workflow): PlannedOperation[] {
  const opsById = new Map(workflow.ops.map((op) => [op.id, op]));
  const paths = new Map<string, PlannedPathKind>();
  const order: string[] = [];
  const queue: Array<{ opId: string; path: PlannedPathKind }> = [
    { opId: workflow.entryOpId, path: "definite" },
  ];

  while (queue.length > 0) {
    const candidate = queue.shift();
    if (!candidate) break;
    const op = opsById.get(candidate.opId);
    if (!op) continue;

    const existingPath = paths.get(op.id);
    if (
      existingPath !== undefined &&
      PATH_RANK[existingPath] <= PATH_RANK[candidate.path]
    ) {
      continue;
    }
    if (existingPath === undefined) order.push(op.id);
    paths.set(op.id, candidate.path);

    enqueueOperationEdges(queue, op, candidate.path);
  }

  return order.map((opId) => {
    const op = opsById.get(opId) as WorkflowOp;
    return { opId, kind: op.kind, path: paths.get(opId) ?? "conditional" };
  });
}

function enqueueOperationEdges(
  queue: Array<{ opId: string; path: PlannedPathKind }>,
  op: WorkflowOp,
  currentPath: PlannedPathKind,
): void {
  if (op.kind === "if") {
    enqueueEdge(
      queue,
      op.nextTrue ?? op.next,
      combinePath(currentPath, "conditional"),
    );
    enqueueEdge(
      queue,
      op.nextFalse,
      combinePath(currentPath, "conditional"),
    );
    return;
  }

  if (op.nextLoop) {
    enqueueEdge(queue, op.next, combinePath(currentPath, "conditional"));
    enqueueEdge(queue, op.nextLoop, combinePath(currentPath, "loop"));
    return;
  }

  enqueueEdge(queue, op.next, currentPath);
}

function issueCode(message: string): string {
  if (message.startsWith("Unsupported op kind:")) {
    return "workflow.unsupported_operation";
  }
  if (message.startsWith("Duplicate op id:")) return "workflow.duplicate_op";
  if (message.includes("missing target")) return "workflow.missing_target";
  if (message.startsWith("entryOpId")) return "workflow.missing_entry";
  return "workflow.invalid";
}

export function buildExecutionPreflight(
  button: Button,
  workflow: Workflow | undefined,
  mode: ExecutionPreflightMode,
): ExecutionPreflightResult {
  const capabilities: Capability[] = [];
  const validationIssues: ExecutionValidationIssue[] = [];
  let referencedWorkflow: Workflow | undefined;

  if (button.workflow) {
    if (!workflow) {
      validationIssues.push({
        code: "workflow.not_found",
        message: `Workflow not found: ${button.workflow.id}`,
      });
    } else if (workflow.id !== button.workflow.id) {
      validationIssues.push({
        code: "workflow.reference_mismatch",
        message: `Expected workflow ${button.workflow.id}, received ${workflow.id}`,
      });
    } else {
      referencedWorkflow = workflow;
    }
  } else {
    for (const action of button.actions ?? []) {
      try {
        capabilities.push(...deriveCapabilitiesForAction(action));
      } catch (error) {
        validationIssues.push({
          code: "capability.unsupported_action",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  if ((button.triggers ?? []).some((trigger) => trigger.type === "hotkey")) {
    capabilities.push("hotkey.global");
  }
  if ((button.context ?? { type: "global" }).type !== "global") {
    capabilities.push("window.inspect");
  }

  if (referencedWorkflow) {
    const validation = validateWorkflow(referencedWorkflow);
    for (const issue of validation.issues) {
      const opIndex =
        issue.path[0] === "ops" && typeof issue.path[1] === "number"
          ? issue.path[1]
          : undefined;
      validationIssues.push({
        code: issueCode(issue.message),
        message: issue.message,
        opId:
          opIndex === undefined ? undefined : referencedWorkflow.ops[opIndex]?.id,
      });
    }

    for (const op of referencedWorkflow.ops) {
      try {
        capabilities.push(...deriveCapabilitiesForWorkflowOp(op));
      } catch (error) {
        if (
          !validationIssues.some(
            (issue) =>
              issue.opId === op.id &&
              issue.code === "workflow.unsupported_operation",
          )
        ) {
          validationIssues.push({
            code: "capability.unclassified_operation",
            message: error instanceof Error ? error.message : String(error),
            opId: op.id,
          });
        }
      }
    }
  }

  const valid = validationIssues.length === 0;
  const plannedOperations =
    mode !== "simulate" || !valid
      ? []
      : referencedWorkflow
        ? planWorkflowOperations(referencedWorkflow)
        : planButtonActions(button);

  return {
    mode,
    buttonId: button.id,
    ...(button.workflow ? { workflowId: button.workflow.id } : {}),
    valid,
    requiredCapabilities: canonicalize(capabilities),
    validationIssues,
    plannedOperations,
  };
}
