import { describe, it, expect, vi } from "vitest";
import { WorkflowRunner, WorkflowOpError } from "../src/lib/engine/workflow-runner.js";
import type { PlatformAPI, RuntimeAppContext } from "../src/lib/engine/interfaces.js";
import type { Workflow } from "../src/lib/core/workflow.js";

const baseCtx: RuntimeAppContext = {
    processName: "Test.exe",
    processPath: "C:/Test.exe",
    windowTitle: "Test",
    windowClassName: "TestWindow",
};

function createPlatform(): PlatformAPI {
    return {
        keyboard: { sendKeystrokes: vi.fn(async () => undefined) },
        mouse: {
            move: vi.fn(async () => undefined),
            click: vi.fn(async () => undefined),
        },
        window: {
            focusWindow: vi.fn(async () => undefined),
            snapWindow: vi.fn(async () => undefined),
            resizeWindow: vi.fn(async () => undefined),
            getActiveWindowContext: vi.fn(async () => baseCtx),
        },
        process: {
            launchApp: vi.fn(async () => undefined),
            runCommand: vi.fn(async () => undefined),
        },
        clipboard: {
            setText: vi.fn(async () => undefined),
            getText: vi.fn(async () => ""),
        },
        http: {
            request: vi.fn(async () => ({ status: 200, body: "ok", headers: {} })),
        },
        image: {
            findTemplate: vi.fn(async () => ({ x: 5, y: 6, confidence: 0.9 })),
        },
    };
}

describe("WorkflowRunner", () => {
    it("flows find_image result into subsequent mouse_move", async () => {
        const platform = createPlatform();
        const runner = new WorkflowRunner(platform);

        const workflow: Workflow = {
            id: "wf1",
            name: "test",
            variables: [{ id: "pos", name: "pos", type: "mouse_position" }],
            entryOpId: "find",
            ops: [
                {
                    id: "find",
                    kind: "find_image",
                    inputs: {
                        target: { type: "literal", value: { kind: "snip", data: "abc" } },
                    },
                    outputs: { position: "pos" },
                    next: "move",
                },
                {
                    id: "move",
                    kind: "mouse_move",
                    inputs: {
                        to: { type: "var", varId: "pos" },
                    },
                    next: null,
                },
            ],
        };

        await runner.run(workflow, baseCtx);

        expect(platform.image?.findTemplate).toHaveBeenCalled();
        expect(platform.mouse.move).toHaveBeenCalledWith(5, 6, "screen");
    });

    it("throws WorkflowOpError when required inputs are missing", async () => {
        const platform = createPlatform();
        const runner = new WorkflowRunner(platform);

        const workflow: Workflow = {
            id: "wf2",
            name: "bad",
            variables: [],
            entryOpId: "find",
            ops: [
                {
                    id: "find",
                    kind: "find_image",
                    inputs: {},
                    next: null,
                },
            ],
        };

        await expect(runner.run(workflow, baseCtx)).rejects.toBeInstanceOf(WorkflowOpError);
    });

    it("does not dispatch a deadline-wrapped launch after the shared budget expires", async () => {
        const platform = createPlatform();
        const runner = new WorkflowRunner(platform);
        const workflow: Workflow = {
            id: "wf-expired-launch",
            name: "expired launch",
            variables: [],
            entryOpId: "launch",
            ops: [
                {
                    id: "launch",
                    kind: "launch_app",
                    inputs: { path: { type: "literal", value: "notepad.exe" } },
                    next: null,
                },
            ],
        };
        let nowCalls = 0;
        const now = vi.spyOn(Date, "now").mockImplementation(() => {
            nowCalls += 1;
            // The run begins and reaches the operation while it is live. The
            // remaining-budget calculation sees the exact expiry before it
            // can invoke the platform launch factory.
            return nowCalls <= 2 ? 0 : 1;
        });

        try {
            await expect(
                runner.run(workflow, baseCtx, undefined, { timeoutMs: 1 }),
            ).rejects.toMatchObject({ code: "TIMEOUT" });
        } finally {
            now.mockRestore();
        }

        expect(platform.process.launchApp).not.toHaveBeenCalled();
    });

    it("writes outputs from file_read into clipboard_set", async () => {
        const platform = createPlatform();
        platform.fs = {
            readFile: vi.fn(async () => "hello"),
            writeFile: vi.fn(async () => undefined),
            exists: vi.fn(async () => true),
            listDir: vi.fn(async () => []),
        };

        const runner = new WorkflowRunner(platform);

        const workflow: Workflow = {
            id: "wf3",
            name: "fs",
            variables: [{ id: "content", name: "content", type: "string" }],
            entryOpId: "read",
            ops: [
                {
                    id: "read",
                    kind: "file_read",
                    inputs: { path: { type: "literal", value: "file.txt" } },
                    outputs: { contents: "content" },
                    next: "clip",
                },
                {
                    id: "clip",
                    kind: "clipboard_set",
                    inputs: { text: { type: "var", varId: "content" } },
                    next: null,
                },
            ],
        };

        await runner.run(workflow, baseCtx);

        expect(platform.fs.readFile).toHaveBeenCalledWith("file.txt", undefined);
        expect(platform.clipboard.setText).toHaveBeenCalledWith("hello");
    });

    it("performs vision_click when image is found", async () => {
        const platform = createPlatform();
        const runner = new WorkflowRunner(platform);

        const workflow: Workflow = {
            id: "wf4",
            name: "vision",
            variables: [],
            entryOpId: "vision",
            ops: [
                {
                    id: "vision",
                    kind: "vision_click",
                    inputs: {
                        target: { type: "literal", value: { kind: "snip", data: "icon" } },
                        button: { type: "literal", value: "left" },
                    },
                    next: null,
                },
            ],
        };

        await runner.run(workflow, baseCtx);

        expect(platform.image?.findTemplate).toHaveBeenCalled();
        expect(platform.mouse.move).toHaveBeenCalledWith(5, 6, "screen");
        expect(platform.mouse.click).toHaveBeenCalledWith("left", {});
    });

    it("passes region/threshold into vision_click image matching", async () => {
        const platform = createPlatform();
        const runner = new WorkflowRunner(platform);

        const workflow: Workflow = {
            id: "wf4b",
            name: "vision-opts",
            variables: [],
            entryOpId: "vision",
            ops: [
                {
                    id: "vision",
                    kind: "vision_click",
                    inputs: {
                        target: { type: "literal", value: { kind: "snip", data: "icon" } },
                        button: { type: "literal", value: "left" },
                        region: { type: "literal", value: { x: 10, y: 20, width: 30, height: 40 } },
                        threshold: { type: "literal", value: 0.85 },
                    },
                    next: null,
                },
            ],
        };

        await runner.run(workflow, baseCtx);

        expect(platform.image?.findTemplate).toHaveBeenCalledWith(
            { kind: "snip", data: "icon" },
            { region: { x: 10, y: 20, width: 30, height: 40 }, threshold: 0.85 }
        );
    });

    it("logs only metadata for log operation values", async () => {
        const secret = "sentinel-secret-prompt-body";
        const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const runner = new WorkflowRunner(createPlatform());
        const workflow: Workflow = {
            id: "wf-log-redaction",
            name: "Log redaction",
            variables: [],
            entryOpId: "log",
            ops: [
                {
                    id: "log",
                    kind: "log",
                    inputs: { value: { type: "literal", value: secret } },
                    next: null,
                },
            ],
        };

        try {
            await runner.run(workflow, baseCtx);
            expect(JSON.stringify(consoleLog.mock.calls)).not.toContain(secret);
            expect(consoleLog).toHaveBeenCalledWith(
                "[INFO] workflow_log",
                expect.objectContaining({
                    meta: { opKind: "log", valueType: "string" },
                }),
            );
        } finally {
            consoleLog.mockRestore();
        }
    });
});
