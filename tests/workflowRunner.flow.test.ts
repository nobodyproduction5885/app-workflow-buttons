import { describe, it, expect } from "vitest";
import { WorkflowRunner } from "../src/lib/engine/workflow-runner";
import type { PlatformAPI, RuntimeAppContext } from "../src/lib/engine/interfaces";
import type { Workflow } from "../src/lib/core/workflow";

const runtimeCtx: RuntimeAppContext = {
    processName: "Test.exe",
    processPath: "C:/Test.exe",
    windowTitle: "Test",
    windowClassName: "TestWindow",
};

function createPlatform(): PlatformAPI {
    return {
        keyboard: { sendKeystrokes: async () => undefined },
        mouse: { move: async () => undefined, click: async () => undefined },
        window: {
            focusWindow: async () => undefined,
            snapWindow: async () => undefined,
            resizeWindow: async () => undefined,
            getActiveWindowContext: async () => runtimeCtx,
        },
        process: { launchApp: async () => undefined, runCommand: async () => undefined },
        clipboard: { setText: async () => undefined, getText: async () => "" },
        http: { request: async () => ({ status: 200, body: {}, headers: {} }) },
    };
}

describe("WorkflowRunner control flow", () => {
    it("iterates for_each lists and advances indexes", async () => {
        const workflow: Workflow = {
            id: "wf-each",
            name: "For Each",
            variables: [
                { id: "v_item", name: "item", type: "any" },
                { id: "v_idx", name: "idx", type: "number" },
            ],
            entryOpId: "each",
            ops: [
                {
                    id: "each",
                    kind: "for_each",
                    inputs: { list: { type: "literal", value: [1, 2] } },
                    outputs: { item: "v_item", index: "v_idx" },
                    nextLoop: "body",
                    next: "after",
                },
                { id: "body", kind: "log", next: "each" },
                { id: "after", kind: "log", next: null },
            ],
        };

        const items: Array<{ item: unknown; index: unknown }> = [];
        const runner = new WorkflowRunner(createPlatform());

        await runner.run(workflow, runtimeCtx, {
            onOpSuccess: (op, outputs) => {
                if (op.kind === "for_each" && !(outputs as any)?.done) {
                    items.push({ item: outputs?.item, index: outputs?.index });
                }
            },
        });

        expect(items).toEqual([
            { item: 1, index: 0 },
            { item: 2, index: 1 },
        ]);
    });

    it("loops fixed counts and stops", async () => {
        const workflow: Workflow = {
            id: "wf-loop",
            name: "Loop",
            variables: [{ id: "v_idx", name: "idx", type: "number" }],
            entryOpId: "loop",
            ops: [
                {
                    id: "loop",
                    kind: "loop",
                    inputs: { count: { type: "literal", value: 3 } },
                    outputs: { index: "v_idx" },
                    nextLoop: "body",
                    next: "after",
                },
                { id: "body", kind: "log", next: "loop" },
                { id: "after", kind: "log", next: null },
            ],
        };

        const indexes: number[] = [];
        const runner = new WorkflowRunner(createPlatform());

        await runner.run(workflow, runtimeCtx, {
            onOpSuccess: (op, outputs) => {
                if (op.kind === "loop" && typeof outputs?.index === "number" && !(outputs as any)?.done) {
                    indexes.push(outputs.index);
                }
            },
        });

        expect(indexes).toEqual([0, 1, 2]);
    });
});
