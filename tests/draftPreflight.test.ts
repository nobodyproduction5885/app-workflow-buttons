import { describe, expect, it } from "vitest";
import { inspectWorkflowDraft } from "../src/lib/engine/draft-preflight";
import type { Workflow } from "../src/lib/core";

function draft(path: unknown): Workflow {
  return { id: "draft", name: "Draft", variables: [], entryOpId: "read",
    ops: [{ id: "read", kind: "file_read", inputs: { path: { type: "literal", value: path } } }] };
}
describe("pure draft inspection", () => {
  it.each(["", "  ", "bad\0path", 5])("rejects structurally unusable paths without host inspection", value => {
    expect(inspectWorkflowDraft(draft(value), "validate").valid).toBe(false);
  });
  it("keeps an ordinary local memory-folder variable useful and host-unverified", () => {
    const workflow = draft("C:\\synthetic\\memory\\note.txt");
    workflow.variables = [{ id: "memory", name: "Workflow memory folder", type: "file_path", initialValue: "C:\\synthetic\\memory" }];
    workflow.ops[0]!.inputs!.path = { type: "var", varId: "memory" };
    const result = inspectWorkflowDraft(workflow, "simulate");
    expect(result.valid).toBe(true);
    expect(result.hostVerification).toContain("unverified");
    expect(result.requiredCapabilities).toContain("file.read");
    expect(workflow.variables[0]?.initialValue).toBe("C:\\synthetic\\memory");
    expect(result).not.toHaveProperty("instanceId");
    expect(result).not.toHaveProperty("sessionToken");
  });
});
