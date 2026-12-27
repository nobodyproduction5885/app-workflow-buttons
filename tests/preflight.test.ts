import { describe, expect, it } from "vitest";
import type { Button, Workflow } from "../src/lib/core";
import {
  buildExecutionPreflight,
  planButtonActions,
  planWorkflowOperations,
} from "../src/lib/engine/preflight";

const button: Button = {
  id: "button",
  title: "Preflight",
  icon: "default",
  triggers: [{ type: "hotkey", hotkey: "Ctrl+Alt+P" }],
  context: { type: "global" },
  isEnabled: true,
  actions: [{ type: "clipboard_set", text: "ready" }],
  workflow: { id: "workflow" },
};

describe("execution preflight", () => {
  it("reports a missing referenced workflow without deriving dormant actions", () => {
    expect(buildExecutionPreflight(button, undefined, "validate")).toEqual({
      mode: "validate",
      buttonId: "button",
      workflowId: "workflow",
      valid: false,
      requiredCapabilities: ["hotkey.global"],
      validationIssues: [
        {
          code: "workflow.not_found",
          message: "Workflow not found: workflow",
        },
      ],
      plannedOperations: [],
    });
  });

  it("uses referenced workflow capabilities instead of dormant actions", () => {
    const workflow: Workflow = {
      id: "workflow",
      name: "Valid",
      variables: [],
      entryOpId: "read",
      ops: [{ id: "read", kind: "clipboard_get" }],
    };

    expect(buildExecutionPreflight(button, workflow, "validate")).toEqual({
      mode: "validate",
      buttonId: "button",
      workflowId: "workflow",
      valid: true,
      requiredCapabilities: ["clipboard.read", "hotkey.global"],
      validationIssues: [],
      plannedOperations: [],
    });
  });

  it("rejects a mismatched workflow reference", () => {
    const workflow: Workflow = {
      id: "different",
      name: "Different",
      variables: [],
      entryOpId: "start",
      ops: [{ id: "start", kind: "noop" }],
    };

    expect(buildExecutionPreflight(button, workflow, "validate")).toEqual({
      mode: "validate",
      buttonId: "button",
      workflowId: "workflow",
      valid: false,
      requiredCapabilities: ["hotkey.global"],
      validationIssues: [
        {
          code: "workflow.reference_mismatch",
          message: "Expected workflow workflow, received different",
        },
      ],
      plannedOperations: [],
    });
  });

  it("plans simple actions in their live execution order", () => {
    const actionButton: Button = {
      id: "actions",
      title: "Actions",
      icon: "default",
      actions: [
        { type: "delay", ms: 10 },
        { type: "clipboard_set", text: "ready" },
      ],
    };

    expect(planButtonActions(actionButton)).toEqual([
      { opId: "action:0", kind: "delay", path: "definite" },
      { opId: "action:1", kind: "clipboard_set", path: "definite" },
    ]);

    expect(buildExecutionPreflight(actionButton, undefined, "simulate")).toEqual({
      mode: "simulate",
      buttonId: "actions",
      valid: true,
      requiredCapabilities: ["clipboard.write"],
      validationIssues: [],
      plannedOperations: [
        { opId: "action:0", kind: "delay", path: "definite" },
        { opId: "action:1", kind: "clipboard_set", path: "definite" },
      ],
    });
  });

  it("requires window inspection for non-global button context", () => {
    const contextualButton: Button = {
      id: "contextual",
      title: "Contextual",
      icon: "default",
      context: {
        type: "app",
        match: { processName: "notepad.exe" },
      },
      actions: [{ type: "delay", ms: 10 }],
    };

    expect(
      buildExecutionPreflight(contextualButton, undefined, "validate")
        .requiredCapabilities,
    ).toEqual(["window.inspect"]);
  });

  it("keeps unreachable operations out of the static plan", () => {
    const workflow: Workflow = {
      id: "workflow",
      name: "Reachability",
      variables: [],
      entryOpId: "start",
      ops: [
        { id: "start", kind: "noop", next: "done" },
        { id: "done", kind: "log" },
        { id: "orphan", kind: "clipboard_get" },
      ],
    };

    expect(planWorkflowOperations(workflow)).toEqual([
      { opId: "start", kind: "noop", path: "definite" },
      { opId: "done", kind: "log", path: "definite" },
    ]);
  });

  it("does not produce a plan for an invalid graph", () => {
    const workflow: Workflow = {
      id: "workflow",
      name: "Invalid graph",
      variables: [],
      entryOpId: "missing",
      ops: [
        { id: "duplicate", kind: "noop", next: "also-missing" },
        { id: "duplicate", kind: "noop" },
      ],
    };

    const result = buildExecutionPreflight(button, workflow, "simulate");

    expect(result.valid).toBe(false);
    expect(result.plannedOperations).toEqual([]);
    expect(result.validationIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "workflow.missing_entry" }),
        expect.objectContaining({ code: "workflow.duplicate_op" }),
        expect.objectContaining({ code: "workflow.missing_target" }),
      ]),
    );
  });

  it("turns unclassified actions into validation issues", () => {
    const result = buildExecutionPreflight(
      {
        ...button,
        workflow: undefined,
        actions: [{ type: "mystery" } as never],
      },
      undefined,
      "validate",
    );

    expect(result.valid).toBe(false);
    expect(result.validationIssues).toEqual([
      {
        code: "capability.unsupported_action",
        message: "Unsupported action type: mystery",
      },
    ]);
  });
});
