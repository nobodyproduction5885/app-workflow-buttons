import { z } from "zod";
import type { Workflow } from "./workflow";
import { OP_METADATA } from "./op-metadata";

const valueTypes = [
  "any",
  "string",
  "number",
  "boolean",
  "list",
  "table",
  "mouse_position",
  "image_snip",
  "image_icon",
  "screen_region",
  "key_sequence",
  "file_path",
  "file_content",
] as const;

const ValueRefSchema = z.union([
  z.object({ type: z.literal("literal"), value: z.unknown() }),
  z.object({ type: z.literal("var"), varId: z.string().min(1) }),
  z.object({ type: z.literal("context"), path: z.string().min(1) }),
]);

const VariableSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(valueTypes),
  initialValue: z.unknown().optional(),
});

const WorkflowOpSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  label: z.string().optional(),
  inputs: z.record(z.string(), ValueRefSchema).optional(),
  outputs: z.record(z.string(), z.string().min(1)).optional(),
  next: z.string().nullable().optional(),
  nextTrue: z.string().nullable().optional(),
  nextFalse: z.string().nullable().optional(),
  nextLoop: z.string().nullable().optional(),
});

export const WorkflowSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    projectTagId: z.string().nullable().optional(),
    variables: z.array(VariableSchema),
    ops: z.array(WorkflowOpSchema).min(1),
    entryOpId: z.string().min(1),
    layout: z
      .record(
        z.string(),
        z.object({
          x: z.number(),
          y: z.number(),
          layer: z.string().optional(),
        }),
      )
      .optional(),
  })
  .superRefine((workflow, ctx) => {
    const variableIds = new Set<string>();
    workflow.variables.forEach((variable, index) => {
      if (variableIds.has(variable.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom,
          message: "Variable identifiers must be unique.", path: ["variables", index, "id"] });
      }
      variableIds.add(variable.id);
    });
    const allowedKinds = new Set<string>([
      ...OP_METADATA.map((op) => op.kind),
      "assign",
      "wait",
      "noop",
      "move_mouse_to_icon",
      "capture_snip",
      "find_image",
      "continue",
      "break",
      "reduce",
      "map",
      "filter",
      "table",
      "list",
      "sort",
      "by",
      "column",
      "loop",
      "last",
      "letter",
    ]);
    const opIds = new Set<string>();
    workflow.ops.forEach((op, index) => {
      for (const [key, input] of Object.entries(op.inputs ?? {})) {
        if (input.type === "var" && !variableIds.has(input.varId)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom,
            message: "Input references an undefined variable.", path: ["ops", index, "inputs", key] });
        }
      }
      if (["launch_app", "launch_window_target", "file_read", "file_write"].includes(op.kind)) {
        const path = op.inputs?.path;
        if (!path || (path.type === "literal" &&
          (typeof path.value !== "string" || !path.value.trim() || path.value.includes("\0")))) {
          ctx.addIssue({ code: z.ZodIssueCode.custom,
            message: "A nonempty path or variable reference is required; host existence is unverified.",
            path: ["ops", index, "inputs", "path"] });
        }
      }
      if (opIds.has(op.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate op id: ${op.id}`,
          path: ["ops", index, "id"],
        });
      }
      opIds.add(op.id);
    });

    if (!opIds.has(workflow.entryOpId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "entryOpId must reference an existing op",
        path: ["entryOpId"],
      });
    }

    if (workflow.layout) {
      Object.keys(workflow.layout).forEach((opId) => {
        if (!opIds.has(opId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Layout entry references missing op: ${opId}`,
            path: ["layout", opId],
          });
        }
      });
    }

    workflow.ops.forEach((op, index) => {
      const nextFields: Array<{
        key: "next" | "nextTrue" | "nextFalse" | "nextLoop";
        value: string | null | undefined;
      }> = [
        { key: "next", value: op.next },
        { key: "nextTrue", value: op.nextTrue },
        { key: "nextFalse", value: op.nextFalse },
        { key: "nextLoop", value: op.nextLoop },
      ];

      nextFields.forEach(({ key, value }) => {
        if (!value) return;
        if (!opIds.has(value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Op references missing target: ${value}`,
            path: ["ops", index, key],
          });
        }
      });

      // Limited branching (v1): only `if` can have nextTrue/nextFalse, and only loop-like ops can have nextLoop.
      const hasConditionalEdges = Boolean(op.nextTrue) || Boolean(op.nextFalse);
      const hasLoopEdge = Boolean(op.nextLoop);

      // `WorkflowRunner` supports nextLoop for these kinds.
      const loopLikeKinds = new Set<string>([
        "loop",
        "for_each",
        "noop",
        "sort",
        "list",
        "by",
        "last",
        "letter",
        "table",
        "filter",
        "map",
        "reduce",
        "column",
      ]);

      if (hasConditionalEdges && op.kind !== "if") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "nextTrue/nextFalse are only supported for 'if' ops",
          path: ["ops", index],
        });
      }

      if (hasLoopEdge && !loopLikeKinds.has(op.kind)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "nextLoop is only supported for loop-like ops ('loop'/'for_each')",
          path: ["ops", index, "nextLoop"],
        });
      }

      if (op.kind === "if" && hasLoopEdge) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "'if' ops do not support nextLoop",
          path: ["ops", index, "nextLoop"],
        });
      }

      if (!allowedKinds.has(op.kind as never)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unsupported op kind: ${op.kind}`,
          path: ["ops", index, "kind"],
        });
      }

      if (op.outputs) {
        const outputKeysByTarget = new Map<string, string>();
        Object.entries(op.outputs).forEach(([outKey, varId]) => {
          const previousOutputKey = outputKeysByTarget.get(varId);
          if (previousOutputKey) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Outputs '${previousOutputKey}' and '${outKey}' target the same variable '${varId}'`,
              path: ["ops", index, "outputs", outKey],
            });
          } else {
            outputKeysByTarget.set(varId, outKey);
          }
          if (!workflow.variables.some((v) => v.id === varId)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Output '${outKey}' targets unknown variable '${varId}'`,
              path: ["ops", index, "outputs", outKey],
            });
          }
        });
      }
    });
  });

export interface WorkflowValidationResult {
  isValid: boolean;
  workflowErrors: string[];
  opErrors: Record<string, string[]>;
  issues: z.ZodIssue[];
}

export function validateWorkflow(workflow: Workflow): WorkflowValidationResult {
  const parsed = WorkflowSchema.safeParse(workflow);
  if (parsed.success) {
    return { isValid: true, workflowErrors: [], opErrors: {}, issues: [] };
  }

  const workflowErrors: string[] = [];
  const opErrors: Record<string, string[]> = {};

  parsed.error.issues.forEach((issue) => {
    const path = issue.path;
    if (path[0] === "ops" && typeof path[1] === "number") {
      const opIndex = path[1];
      const opId = workflow.ops[opIndex]?.id ?? `index_${opIndex}`;
      opErrors[opId] = opErrors[opId] ?? [];
      opErrors[opId].push(issue.message);
    } else {
      workflowErrors.push(issue.message);
    }
  });

  return {
    isValid: false,
    workflowErrors,
    opErrors,
    issues: parsed.error.issues,
  };
}
