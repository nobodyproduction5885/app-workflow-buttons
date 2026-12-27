import { describe, it, expect, vi, beforeEach } from "vitest";
import { ButtonEngine } from "../src/lib/engine/engine.js";
import {
    WorkflowOpError,
    WorkflowRunner,
} from "../src/lib/engine/workflow-runner.js";
import type {
    PlatformAPI,
    RuntimeAppContext,
    IButtonStore,
    IEventLogger,
    IPatternMiner,
} from "../src/lib/engine/interfaces.js";
import type { Workflow } from "../src/lib/core/workflow.js";
import type { ICapabilityGrantService } from "../src/services/capabilityGrantService.js";
import type { WorkflowCapabilityGrant } from "../src/lib/security/index.js";
import { addNativeSessionFixture } from "./helpers/nativeSessionFixture.js";

vi.mock("../src/lib/job-monitor-bridge.js", () => ({
    generateWorkflowJobId: vi.fn(() => "job-1"),
    WorkflowExecutionIdentityError: class WorkflowExecutionIdentityError extends Error {
        readonly code = "DUPLICATE_EXECUTION_ID" as const;

        constructor() {
            super("This execution identifier is already in use.");
        }
    },
    createWorkflowJob: vi.fn(async () => "job-1"),
    appendWorkflowLog: vi.fn(async () => undefined),
    completeWorkflowJob: vi.fn(async (_id: string, status: string) => ({ success: "completed", error: "failed", cancelled: "cancelled", timeout: "timed_out" })[status]),
    isWorkflowJobCancellationRequested: vi.fn(async () => false),
}));

vi.mock("../src/services/workflowService.js", () => ({
    WorkflowService: {
        getExecution: vi.fn(async () => undefined),
        startExecution: vi.fn(async (workflowId: string, input: { instanceId: string }) => ({
            workflowId,
            instanceId: input.instanceId,
            variables: new Map(),
            startedAt: "2026-07-23T00:00:00.000Z",
            status: "running",
        })),
        updateExecution: vi.fn(async () => true),
    },
}));

import {
    createWorkflowJob as createWorkflowJobMock,
    appendWorkflowLog as appendWorkflowLogMock,
    completeWorkflowJob as completeWorkflowJobMock,
} from "../src/lib/job-monitor-bridge.js";
import { WorkflowService } from "../src/services/workflowService.js";

const runtimeCtx: RuntimeAppContext = {
    processName: "Test.exe",
    processPath: "C:/Test.exe",
    windowTitle: "Test",
    windowClassName: "TestWindow",
};

function createPlatform(): PlatformAPI {
    return addNativeSessionFixture({
        keyboard: { sendKeystrokes: vi.fn(async () => undefined) },
        mouse: {
            move: vi.fn(async () => undefined),
            click: vi.fn(async () => undefined),
        },
        window: {
            focusWindow: vi.fn(async () => undefined),
            snapWindow: vi.fn(async () => undefined),
            resizeWindow: vi.fn(async () => undefined),
            getActiveWindowContext: vi.fn(async () => runtimeCtx),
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
            findTemplate: vi.fn(async () => ({ x: 1, y: 2, confidence: 0.9 })),
            findTemplateInFiles: vi.fn(async () => ({
                status: "ok" as const,
                position: { x: 76, y: 64, confidence: 0.99 },
                targetWidth: 24,
                targetHeight: 24,
                sceneWidth: 128,
                sceneHeight: 96,
            })),
        },
    });
}

function createStore(workflow: Workflow): IButtonStore {
    const collection = {
        id: "col-1",
        name: "Test Collection",
        buttons: [
            {
                id: "btn-1",
                name: "Test Button",
                workflow: { id: workflow.id },
            },
        ],
        workflows: [workflow],
    } as any;

    return {
        getCollections: vi.fn(async () => [collection]),
        getCollection: vi.fn(async () => collection),
        saveCollection: vi.fn(async () => undefined),
        deleteCollection: vi.fn(async () => undefined),
    };
}

const eventLogger: IEventLogger = {
    log: vi.fn(async () => undefined),
    getRecentEvents: vi.fn(async () => []),
};

const patternMiner: IPatternMiner = {
    analyzeRecentEvents: vi.fn(async () => []),
};

function createGrantService(): {
    service: ICapabilityGrantService;
    grants: WorkflowCapabilityGrant[];
} {
    const grants: WorkflowCapabilityGrant[] = [];
    return {
        grants,
        service: {
            listGrants: vi.fn(async () => grants),
            findActiveGrant: vi.fn(async () => null),
            approveGrant: vi.fn(async () => {
                throw new Error("not used");
            }),
            revokeGrant: vi.fn(async () => false),
            pruneInvalidGrants: vi.fn(async () => 0),
        },
    };
}

async function approveCurrentRevision(
    engine: ButtonEngine,
    grants: WorkflowCapabilityGrant[],
): Promise<void> {
    const authorization = await engine.getLiveAuthorization("btn-1");
    if (authorization.status === "invalid") throw new Error("invalid fixture");
    grants.push({
        schemaVersion: 1,
        id: "grant-job-monitor",
        subjectType: authorization.snapshot.subjectType,
        subjectId: authorization.snapshot.subjectId,
        revisionHash: authorization.snapshot.revisionHash,
        capabilities: authorization.snapshot.requiredCapabilities,
        approvedAt: "2026-07-23T00:00:00.000Z",
        source: "local-user",
    });
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe("ButtonEngine job monitor integration", () => {
    it("rejects an existing persisted execution identity before creating a new job or log trail", async () => {
        const workflow: Workflow = {
            id: "wf-existing-execution",
            name: "Existing execution",
            variables: [],
            entryOpId: "noop",
            ops: [{ id: "noop", kind: "noop", next: null }],
        };
        const { service, grants } = createGrantService();
        const engine = new ButtonEngine(
            createPlatform(),
            createStore(workflow),
            eventLogger,
            patternMiner,
            service,
        );
        await engine.load();
        await approveCurrentRevision(engine, grants);
        vi.mocked(WorkflowService.getExecution).mockResolvedValueOnce({
            instanceId: "wf-existing-id",
        } as never);

        await expect(
            engine.executeButton("btn-1", { executionId: "wf-existing-id" }),
        ).rejects.toMatchObject({ code: "DUPLICATE_EXECUTION_ID" });

        expect(createWorkflowJobMock).not.toHaveBeenCalled();
        expect(appendWorkflowLogMock).not.toHaveBeenCalled();
    });

    it("creates one job and logs op success", async () => {
        const workflow: Workflow = {
            id: "wf-success",
            name: "Log Success",
            variables: [],
            entryOpId: "move",
            ops: [
                {
                    id: "move",
                    kind: "mouse_move",
                    inputs: { to: { type: "literal", value: { x: 10, y: 20, relative: "screen" } } },
                    next: null,
                },
            ],
        };

        const { service, grants } = createGrantService();
        const engine = new ButtonEngine(createPlatform(), createStore(workflow), eventLogger, patternMiner, service);
        await engine.load();
        await approveCurrentRevision(engine, grants);
        await engine.executeButton("btn-1");

        expect(createWorkflowJobMock).toHaveBeenCalledTimes(1);
        expect(createWorkflowJobMock).toHaveBeenCalledWith(
            expect.objectContaining({
                buttonId: "btn-1",
                workflowId: "wf-success",
                revisionHash: expect.stringMatching(/^wb1:[a-f0-9]{64}$/),
                grantId: "grant-job-monitor",
                requiredCapabilities: ["mouse.input"],
            }),
        );
        expect(WorkflowService.startExecution).toHaveBeenCalledWith(
            "wf-success",
            expect.objectContaining({
                instanceId: "job-1",
                revisionHash: expect.stringMatching(/^wb1:[a-f0-9]{64}$/),
                grantId: "grant-job-monitor",
                requiredCapabilities: ["mouse.input"],
            }),
        );
        expect(appendWorkflowLogMock.mock.calls.filter(([, , message]) => message === "op_start").length).toBe(1);
        expect(appendWorkflowLogMock.mock.calls.filter(([, , message]) => message === "op_success").length).toBe(1);
        expect(appendWorkflowLogMock.mock.calls.every(call => call[0] === "job-1")).toBe(true);
        expect(
            appendWorkflowLogMock.mock.calls.find(([, , message]) => message === "op_start")?.[3],
        ).toEqual({ op: "mouse_move", inputCount: 1 });
        expect(
            appendWorkflowLogMock.mock.calls.find(([, , message]) => message === "op_success")?.[3],
        ).toEqual({ op: "mouse_move", outputCount: 1 });
        expect(JSON.stringify(appendWorkflowLogMock.mock.calls)).not.toContain('"x":10');
        expect(JSON.stringify(appendWorkflowLogMock.mock.calls)).not.toContain('"y":20');
        expect(completeWorkflowJobMock).toHaveBeenCalledWith("job-1", "success");
    });

    it("logs op error and completes job as error", async () => {
        const workflow: Workflow = {
            id: "wf-error",
            name: "Log Error",
            variables: [],
            entryOpId: "move",
            ops: [
                {
                    id: "move",
                    kind: "mouse_move",
                    inputs: {},
                    next: null,
                },
            ],
        };

        const { service, grants } = createGrantService();
        const engine = new ButtonEngine(createPlatform(), createStore(workflow), eventLogger, patternMiner, service);
        await engine.load();
        await approveCurrentRevision(engine, grants);

        await expect(engine.executeButton("btn-1")).rejects.toBeInstanceOf(WorkflowOpError);

        const messages = appendWorkflowLogMock.mock.calls.map(([, , message]) => message);
        expect(messages).toContain("op_start");
        expect(messages).toContain("op_error");
        expect(messages).toContain("workflow_failed");
        expect(JSON.stringify(appendWorkflowLogMock.mock.calls)).not.toContain("Missing mouse position");
        expect(completeWorkflowJobMock).toHaveBeenCalledWith("job-1", "error", "OPERATION_FAILED");
    });

    it("logs only bounded metadata for a file-backed image match", async () => {
        const workflow: Workflow = {
            id: "wf-image-match",
            name: "File-backed image match",
            variables: [],
            entryOpId: "find",
            ops: [
                {
                    id: "find",
                    kind: "find_image_in_file",
                    inputs: {
                        targetPath: { type: "literal", value: "C:/private/target.png" },
                        scenePath: { type: "literal", value: "C:/private/scene.png" },
                        threshold: { type: "literal", value: 0.99 },
                        timeoutMs: { type: "literal", value: 5000 },
                    },
                    next: null,
                },
            ],
        };

        const { service, grants } = createGrantService();
        const platform = createPlatform();
        const engine = new ButtonEngine(platform, createStore(workflow), eventLogger, patternMiner, service);
        await engine.load();
        await approveCurrentRevision(engine, grants);
        await engine.executeButton("btn-1");

        expect(platform.image?.findTemplateInFiles).toHaveBeenCalledWith(
            "C:/private/target.png",
            "C:/private/scene.png",
            { threshold: 0.99, timeoutMs: 5000 },
        );
        expect(
            appendWorkflowLogMock.mock.calls.find(([, , message]) => message === "op_success")?.[3],
        ).toEqual({
            op: "find_image_in_file",
            outputCount: 6,
            imageMatch: {
                x: 76,
                y: 64,
                confidence: 0.99,
                targetWidth: 24,
                targetHeight: 24,
                sceneWidth: 128,
                sceneHeight: 96,
            },
        });
        expect(JSON.stringify(appendWorkflowLogMock.mock.calls)).not.toContain("C:/private");
        expect(platform.mouse.move).not.toHaveBeenCalled();
        expect(platform.mouse.click).not.toHaveBeenCalled();
        expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    });

    it("propagates one selected timeout through native consent, persistence, and the remaining runner budget", async () => {
        const workflow: Workflow = {
            id: "wf-timeout-propagation",
            name: "Timeout propagation",
            variables: [],
            entryOpId: "noop",
            ops: [{ id: "noop", kind: "noop", next: null }],
        };
        const { service, grants } = createGrantService();
        const platform = createPlatform();
        const engine = new ButtonEngine(platform, createStore(workflow), eventLogger, patternMiner, service);
        await engine.load();
        await approveCurrentRevision(engine, grants);
        const run = vi.spyOn(WorkflowRunner.prototype, "run");
        let now = 1_000_000;
        let observedRunnerOptions: unknown;
        const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);

        try {
            await engine.executeButton("btn-1", {
                timeoutMs: 5_000,
                onLiveAuthorized: () => {
                    now += 250;
                },
            });
            observedRunnerOptions = run.mock.calls[0]?.[3];
        } finally {
            nowSpy.mockRestore();
            run.mockRestore();
        }

        expect(platform.nativeSessions?.begin).toHaveBeenCalledWith(
            expect.objectContaining({ requestedTtlMs: 5_000 }),
        );
        expect(createWorkflowJobMock).toHaveBeenCalledWith(
            expect.objectContaining({ timeoutMs: 5_000 }),
        );
        expect(WorkflowService.startExecution).toHaveBeenCalledWith(
            "wf-timeout-propagation",
            expect.objectContaining({ timeoutMs: 5_000 }),
        );
        expect(observedRunnerOptions).toEqual(
            expect.objectContaining({ timeoutMs: 4_750 }),
        );
    });

    it("terminalizes an expired selected budget before any workflow effect", async () => {
        const workflow: Workflow = {
            id: "wf-timeout-before-effect",
            name: "Timeout before effect",
            variables: [],
            entryOpId: "move",
            ops: [
                {
                    id: "move",
                    kind: "mouse_move",
                    inputs: {
                        to: {
                            type: "literal",
                            value: { x: 10, y: 10, relative: "screen" },
                        },
                    },
                    next: null,
                },
            ],
        };
        const { service, grants } = createGrantService();
        const platform = createPlatform();
        const engine = new ButtonEngine(platform, createStore(workflow), eventLogger, patternMiner, service);
        await engine.load();
        await approveCurrentRevision(engine, grants);
        let now = 2_000_000;
        const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);

        try {
            await expect(
                engine.executeButton("btn-1", {
                    timeoutMs: 1_000,
                    onLiveAuthorized: () => {
                        now += 1_000;
                    },
                }),
            ).rejects.toMatchObject({ code: "TIMEOUT" });
        } finally {
            nowSpy.mockRestore();
        }

        expect(platform.mouse.move).not.toHaveBeenCalled();
        expect(completeWorkflowJobMock).toHaveBeenCalledWith("job-1", "timeout", "TIMEOUT");
        expect(WorkflowService.updateExecution).toHaveBeenCalledWith(
            "job-1",
            expect.objectContaining({ status: "timed_out" }),
        );
    });
});
