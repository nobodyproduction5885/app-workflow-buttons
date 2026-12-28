import { describe, it, expect, vi, beforeEach } from "vitest";

import {
    wbTriggerButtonHandler,
    wbListButtonsHandler,
    wbStopWorkflowHandler,
    wbStopWorkflowDefinition,
} from "../src/tools/index.js";
import { createButtonEngine } from "../src/lib/nw-bridge.js";
import { CoreDbButtonStore } from "../src/lib/storage/core-db-store.js";
import * as jobBridge from "../src/lib/job-monitor-bridge.js";
import { requestExecutionCancellation } from "../src/lib/engine/execution-control.js";
import {
    NativeExecutionError,
    WorkflowGrantStaleError,
} from "../src/lib/security/index.js";

vi.mock("../src/lib/nw-bridge.js", () => ({
    createButtonEngine: vi.fn(() => ({
        load: vi.fn(async () => undefined),
        getLiveAuthorization: vi.fn(async () => ({
            status: "approved",
            snapshot: {
                subjectType: "button-actions",
                subjectId: "b1",
                displayName: "Test Button",
                revisionHash: `wb1:${"a".repeat(64)}`,
                requiredCapabilities: [],
            },
            grant: {
                schemaVersion: 1,
                id: "grant-1",
                subjectType: "button-actions",
                subjectId: "b1",
                revisionHash: `wb1:${"a".repeat(64)}`,
                capabilities: [],
                approvedAt: "2026-07-23T00:00:00.000Z",
                source: "local-user",
            },
        })),
        executeButton: vi.fn(async (_id, options) => {
            options?.onLiveAuthorized?.(
                {
                    subjectType: "button-actions",
                    subjectId: "b1",
                    displayName: "Test Button",
                    revisionHash: `wb1:${"a".repeat(64)}`,
                    requiredCapabilities: [],
                },
                {
                    schemaVersion: 1,
                    id: "grant-1",
                    subjectType: "button-actions",
                    subjectId: "b1",
                    revisionHash: `wb1:${"a".repeat(64)}`,
                    capabilities: [],
                    approvedAt: "2026-07-23T00:00:00.000Z",
                    source: "local-user",
                },
            );
        }),
    })),
    wbLogger: { warn: vi.fn() },
}));

vi.mock("../src/lib/storage/core-db-store.js", () => ({
    CoreDbButtonStore: vi.fn(function () {
        return {
            getCollections: vi.fn(async () => [
                {
                    id: "default",
                    name: "Default",
                    description: undefined,
                    isSystem: false,
                    workflows: [],
                    buttons: [
                        { id: "b1", title: "Test Button", icon: "default" },
                    ],
                },
            ]),
        };
    }),
}));

vi.mock("../src/lib/job-monitor-bridge.js", () => ({
    generateWorkflowJobId: vi.fn(() => "job_123"),
}));

vi.mock("../src/lib/engine/execution-control.js", () => ({
    requestExecutionCancellation: vi.fn(),
}));

describe("Workflow Buttons tools", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("lists buttons via CoreDbButtonStore", async () => {
        const result = await wbListButtonsHandler({ limit: 10 }, {} as any);
        expect(result.success).toBe(true);
        expect((CoreDbButtonStore as unknown as vi.Mock).mock.calls.length).toBeGreaterThan(0);
    });

    it("triggers a button and delegates execution to engine", async () => {
        const result = await wbTriggerButtonHandler({ id: "b1" }, { projectSlug: "demo-project" } as any);

        expect(result.success).toBe(true);
        expect(jobBridge.generateWorkflowJobId).toHaveBeenCalled();

        const engine = (createButtonEngine as unknown as vi.Mock).mock.results[0].value;
        expect(engine.executeButton).toHaveBeenCalledWith("b1", {
            mode: "live",
            executionId: "job_123",
            projectTagId: "demo-project",
            expectedAuthorizationSnapshot: expect.objectContaining({
                subjectId: "b1",
            }),
            expectedGrantId: "grant-1",
            triggerSource: "tool",
            onLiveAuthorized: expect.any(Function),
        });

        expect((result as any).data?.executionId).toBe("job_123");
    });

    it("cancels an exact active workflow through the shared session authority", async () => {
        vi.mocked(requestExecutionCancellation).mockResolvedValueOnce({
            outcome: "accepted",
            metadataRecorded: true,
        });

        await expect(
            wbStopWorkflowHandler({ executionId: "wf-active" }, {} as any),
        ).resolves.toEqual({
            success: true,
            data: { outcome: "accepted", metadataRecorded: true },
        });
        expect(requestExecutionCancellation).toHaveBeenCalledWith(
            "wf-active",
            "workflow",
        );
    });

    it("advertises the structured exact-cancellation result contract", () => {
        expect(wbStopWorkflowDefinition.returns).toEqual({
            type: "object",
            description: expect.stringContaining("Typed cancellation outcome"),
        });
        expect(wbStopWorkflowDefinition.description).toContain("exact active workflow");
    });

    it("does not expose action-only or inactive executions through the workflow stop tool", async () => {
        vi.mocked(requestExecutionCancellation)
            .mockResolvedValueOnce({ outcome: "not_cancellable" })
            .mockResolvedValueOnce({ outcome: "not_found" });

        await expect(
            wbStopWorkflowHandler({ executionId: "action-only" }, {} as any),
        ).resolves.toEqual({ success: false, error: "not_cancellable" });
        await expect(
            wbStopWorkflowHandler({ executionId: "not-active" }, {} as any),
        ).resolves.toEqual({ success: false, error: "not_found" });
    });

    it("returns structured approval-required output without starting execution", async () => {
        const engine = (createButtonEngine as unknown as vi.Mock)();
        engine.getLiveAuthorization.mockResolvedValueOnce({
            status: "approval_required",
            code: "WORKFLOW_APPROVAL_REQUIRED",
            reason: "missing",
            snapshot: {
                subjectType: "workflow",
                subjectId: "wf-1",
                displayName: "Needs approval",
                revisionHash: `wb1:${"b".repeat(64)}`,
                requiredCapabilities: ["keyboard.input"],
            },
            missingCapabilities: ["keyboard.input"],
        });
        (createButtonEngine as unknown as vi.Mock).mockReturnValueOnce(engine);

        const result = await wbTriggerButtonHandler(
            { id: "b1" },
            {} as any,
        );

        expect(result).toMatchObject({
            success: false,
            code: "WORKFLOW_APPROVAL_REQUIRED",
            data: {
                status: "approval_required",
                missingCapabilities: ["keyboard.input"],
            },
        });
        expect(jobBridge.generateWorkflowJobId).not.toHaveBeenCalled();
        expect(engine.executeButton).not.toHaveBeenCalled();
    });

    it("returns a structured stale result when the final engine recheck loses a race", async () => {
        const engine = (createButtonEngine as unknown as vi.Mock)();
        const snapshot = {
            subjectType: "button-actions" as const,
            subjectId: "b1",
            displayName: "Test Button",
            revisionHash: `wb1:${"c".repeat(64)}`,
            requiredCapabilities: [],
        };
        engine.executeButton.mockRejectedValueOnce(
            new WorkflowGrantStaleError(snapshot),
        );
        (createButtonEngine as unknown as vi.Mock).mockReturnValueOnce(engine);

        const result = await wbTriggerButtonHandler(
            { id: "b1" },
            {} as any,
        );

        expect(result).toMatchObject({
            success: false,
            code: "WORKFLOW_GRANT_STALE",
            data: {
                status: "approval_required",
                snapshot,
            },
        });
    });

    it("returns context mismatch without reporting tool startup success", async () => {
        const engine = (createButtonEngine as unknown as vi.Mock)();
        engine.executeButton.mockRejectedValueOnce(
            new NativeExecutionError("CONTEXT_MISMATCH"),
        );
        (createButtonEngine as unknown as vi.Mock).mockReturnValueOnce(engine);

        const result = await wbTriggerButtonHandler({ id: "b1" }, {} as any);

        expect(result).toMatchObject({
            success: false,
            code: "CONTEXT_MISMATCH",
            data: {
                status: "native_authorization_denied",
                executionId: "job_123",
            },
        });
    });
});

