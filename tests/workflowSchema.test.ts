import { describe, it, expect } from "vitest";
import { validateWorkflow } from "../src/lib/core/workflow-schema";
import type { Workflow } from "../src/lib/core/workflow";

function baseWorkflow(ops: Workflow["ops"], entryOpId: string): Workflow {
  return {
    id: "wf-test",
    name: "Test Workflow",
    variables: [],
    ops,
    entryOpId,
  };
}

describe("WorkflowSchema limited branching", () => {
  it("rejects nextTrue/nextFalse on non-if ops", () => {
    const workflow = baseWorkflow(
      [
        { id: "a", kind: "log", nextTrue: "b", next: null },
        { id: "b", kind: "log", next: null },
      ],
      "a"
    );

    const result = validateWorkflow(workflow);
    expect(result.isValid).toBe(false);
    expect(result.opErrors["a"]?.join("\n") ?? "").toContain("nextTrue/nextFalse");
  });

  it("rejects nextLoop on non-loop-like ops", () => {
    const workflow = baseWorkflow(
      [
        { id: "a", kind: "log", nextLoop: "b", next: null },
        { id: "b", kind: "log", next: null },
      ],
      "a"
    );

    const result = validateWorkflow(workflow);
    expect(result.isValid).toBe(false);
    expect(result.opErrors["a"]?.join("\n") ?? "").toContain("nextLoop");
  });

  it("keeps edge field paths when referencing missing targets", () => {
    const workflow = baseWorkflow(
      [{ id: "a", kind: "if", inputs: { condition: { type: "literal", value: true } }, nextTrue: "missing", nextFalse: null }],
      "a"
    );

    const result = validateWorkflow(workflow);
    expect(result.isValid).toBe(false);

    const issuePaths = result.issues.map((i) => i.path.join("."));
    expect(issuePaths).toContain("ops.0.nextTrue");
  });

  it("accepts an if op with conditional edges", () => {
    const workflow = baseWorkflow(
      [
        { id: "a", kind: "if", inputs: { condition: { type: "literal", value: true } }, nextTrue: "b", nextFalse: "c" },
        { id: "b", kind: "log", next: null },
        { id: "c", kind: "log", next: null },
      ],
      "a"
    );

    const result = validateWorkflow(workflow);
    expect(result.isValid).toBe(true);
  });

  it("rejects multiple output keys targeting the same variable", () => {
    const workflow: Workflow = {
      ...baseWorkflow(
        [
          {
            id: "a",
            kind: "http_request",
            outputs: { body: "result", status: "result" },
            next: null,
          },
        ],
        "a",
      ),
      variables: [
        { id: "result", name: "Result", type: "string", initialValue: "" },
      ],
    };

    const result = validateWorkflow(workflow);

    expect(result.isValid).toBe(false);
    expect(result.opErrors["a"]?.join("\n") ?? "").toContain(
      "target the same variable",
    );
    expect(result.issues.map((issue) => issue.path.join("."))).toContain(
      "ops.0.outputs.status",
    );
  });
});
