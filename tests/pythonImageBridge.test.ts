import { describe, it, expect, afterEach, vi } from "vitest";
import { WorkflowRunner, WorkflowOpError } from "../src/lib/engine/workflow-runner.js";
import { maybeRunPythonImageMatch } from "../src/lib/engine/python-image-bridge.js";
import type { PlatformAPI, RuntimeAppContext } from "../src/lib/engine/interfaces.js";
import type { Workflow } from "../src/lib/core/workflow.js";
import { NativeExecutionError } from "../src/lib/security";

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
    };
}

afterEach(() => {
    delete process.env.WB_PY_IMAGE_HELPER_STUB;
    delete process.env.WB_PY_IMAGE_HELPER;
});

describe("python image bridge", () => {
    it("preserves typed native authority cancellation from the capture helper", async () => {
        process.env.WB_PY_IMAGE_HELPER = "helper.py";
        const platform = createPlatform();
        platform.process.runCommandCapture = vi
            .fn()
            .mockRejectedValue(new NativeExecutionError("GRANT_REVOKED"));

        await expect(
            maybeRunPythonImageMatch(
                { kind: "file", path: "target.png" },
                platform.process,
            ),
        ).rejects.toMatchObject({ code: "GRANT_REVOKED" });
    });

    it("never exposes captured helper output or invocation errors", async () => {
        process.env.WB_PY_IMAGE_HELPER = "helper.py";
        const platform = createPlatform();
        platform.process.runCommandCapture = vi.fn(async () => ({
            stdout: "C:\\private\\payload.json",
            stderr: "SECRET_TOKEN=do-not-display",
            exitCode: 7,
        }));

        await expect(
            maybeRunPythonImageMatch(
                { kind: "file", path: "target.png" },
                platform.process,
            ),
        ).resolves.toEqual({
            status: "error",
            message: "python helper exited with code 7",
        });

        platform.process.runCommandCapture = vi
            .fn()
            .mockRejectedValue(new Error("C:\\private\\helper.py failed with SECRET_TOKEN"));
        await expect(
            maybeRunPythonImageMatch(
                { kind: "file", path: "target.png" },
                platform.process,
            ),
        ).resolves.toEqual({
            status: "error",
            message: "python helper invocation failed",
        });
    });

    it("redacts a helper-provided structured error message", async () => {
        process.env.WB_PY_IMAGE_HELPER = "helper.py";
        const platform = createPlatform();
        platform.process.runCommandCapture = vi.fn(async () => ({
            stdout: JSON.stringify({
                status: "error",
                message: "leaked workflow value",
            }),
            stderr: "",
            exitCode: 0,
        }));

        await expect(
            maybeRunPythonImageMatch(
                { kind: "file", path: "target.png" },
                platform.process,
            ),
        ).resolves.toEqual({
            status: "error",
            message: "python helper reported an error",
        });
    });

    it("returns a deterministic stub match when enabled", async () => {
        process.env.WB_PY_IMAGE_HELPER_STUB = "1";
        const result = await maybeRunPythonImageMatch({ kind: "file", path: "target.png" }, createPlatform().process);
        expect(result.status).toBe("ok");
        if (result.status === "ok") {
            expect(result.position).toMatchObject({ x: 42, y: 24 });
        }
    });

    it("parses match coordinates from python helper stdout when supported", async () => {
        process.env.WB_PY_IMAGE_HELPER = "helper.py";

        const platform = createPlatform();
        platform.process.runCommandCapture = vi.fn(async () => ({
            stdout: JSON.stringify({ x: 7, y: 9, confidence: 0.91 }),
            stderr: "",
            exitCode: 0,
        }));

        const result = await maybeRunPythonImageMatch({ kind: "file", path: "target.png" }, platform.process);
        expect(result).toEqual({ status: "ok", position: { x: 7, y: 9, confidence: 0.91 } });
        expect(platform.process.runCommandCapture).toHaveBeenCalled();
    });

    it("includes region/threshold in helper input payload when provided", async () => {
        process.env.WB_PY_IMAGE_HELPER = "helper.py";

        const platform = createPlatform();
        platform.process.runCommandCapture = vi.fn(async () => ({
            stdout: JSON.stringify({ status: "not_found" }),
            stderr: "",
            exitCode: 0,
        }));

        await maybeRunPythonImageMatch(
            { kind: "file", path: "target.png" },
            platform.process,
            { region: { x: 1, y: 2, width: 3, height: 4 }, threshold: 0.77, screenshot: "BASE64PNG" }
        );

        const call = vi.mocked(platform.process.runCommandCapture).mock.calls[0];
        expect(call?.[0]).toBe("python");
        expect(call?.[1]?.slice(0, 3)).toEqual(["helper.py", "--mode", "cli"]);
        const payloadJson = String(call?.[1]?.[3] ?? "");
        const parsed = JSON.parse(payloadJson);
        expect(parsed).toMatchObject({
            target: { kind: "file", path: "target.png" },
            region: { x: 1, y: 2, width: 3, height: 4 },
            threshold: 0.77,
            screenshot: "BASE64PNG",
        });
    });

    it("supports a bounded repository-owned scene without desktop capture", async () => {
        process.env.WB_PY_IMAGE_HELPER = "helper.py";
        const platform = createPlatform();
        platform.process.runCommandCapture = vi.fn(async () => ({
            stdout: JSON.stringify({
                status: "ok",
                x: 76,
                y: 64,
                confidence: 1,
                targetWidth: 24,
                targetHeight: 24,
                sceneWidth: 128,
                sceneHeight: 96,
            }),
            stderr: "",
            exitCode: 0,
        }));

        await expect(
            maybeRunPythonImageMatch(
                { kind: "file", path: "fixtures/target.png" },
                platform.process,
                {
                    scene: { kind: "file", path: "fixtures/scene.png" },
                    threshold: 0.99,
                    timeoutMs: 5000,
                },
            ),
        ).resolves.toEqual({
            status: "ok",
            position: {
                x: 76,
                y: 64,
                confidence: 1,
                targetWidth: 24,
                targetHeight: 24,
                sceneWidth: 128,
                sceneHeight: 96,
            },
        });

        const call = vi.mocked(platform.process.runCommandCapture).mock.calls[0];
        expect(call?.[2]).toEqual({ shell: false, timeoutMs: 5000 });
        expect(call?.[1]?.slice(0, 3)).toEqual(["helper.py", "--mode", "cli"]);
        expect(JSON.parse(String(call?.[1]?.[3]))).toMatchObject({
            target: { kind: "file", path: "fixtures/target.png" },
            scene: { kind: "file", path: "fixtures/scene.png" },
            threshold: 0.99,
        });
    });

    it("falls back to WorkflowOpError when no match is found", async () => {
        const platform = createPlatform();
        const runner = new WorkflowRunner(platform);

        const workflow: Workflow = {
            id: "wf-image",
            name: "no-image",
            variables: [{ id: "pos", name: "pos", type: "mouse_position" }],
            entryOpId: "find",
            ops: [
                {
                    id: "find",
                    kind: "find_image",
                    inputs: { target: { type: "literal", value: { kind: "snip", data: "abc" } } },
                    outputs: { position: "pos" },
                    next: "move",
                },
                {
                    id: "move",
                    kind: "mouse_move",
                    inputs: { to: { type: "var", varId: "pos" } },
                    next: null,
                },
            ],
        };

        await runner.run(workflow, baseCtx).then(
            () => {
                throw new Error("expected WorkflowOpError for missing image");
            },
            err => {
                expect(err).toBeInstanceOf(WorkflowOpError);
                expect((err as Error).message).toMatch(/image not found/i);
            }
        );
    });

    it("uses stub match to drive downstream ops when platform.image is absent", async () => {
        process.env.WB_PY_IMAGE_HELPER_STUB = "1";
        const platform = createPlatform();
        const runner = new WorkflowRunner(platform);

        const workflow: Workflow = {
            id: "wf-image-stub",
            name: "stub-image",
            variables: [{ id: "pos", name: "pos", type: "mouse_position" }],
            entryOpId: "find",
            ops: [
                {
                    id: "find",
                    kind: "find_image",
                    inputs: { target: { type: "literal", value: { kind: "snip", data: "abc" } } },
                    outputs: { position: "pos" },
                    next: "move",
                },
                {
                    id: "move",
                    kind: "mouse_move",
                    inputs: { to: { type: "var", varId: "pos" } },
                    next: null,
                },
            ],
        };

        await runner.run(workflow, baseCtx);
        expect(platform.mouse.move).toHaveBeenCalledWith(42, 24, "screen");
    });
});
