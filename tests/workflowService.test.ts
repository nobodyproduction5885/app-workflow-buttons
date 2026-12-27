import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHistoryDatabase } from "./helpers/historyDatabase";

const context = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("../src/lib/runtime/storage-runtime", () => ({ getStorageRuntime: async () => ({ ownerId: "browser:aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", native: false }) }));

const mocks = vi.hoisted(() => ({
  getCollections: vi.fn(),
  getCollection: vi.fn(),
  saveCollection: vi.fn(),
  deleteCollection: vi.fn(),
  getSetting: vi.fn(),
  setSetting: vi.fn(),
}));

vi.mock("../src/lib/storage", () => ({
  CoreDbButtonStore: class {
    getCollections = mocks.getCollections;
    getCollection = mocks.getCollection;
    saveCollection = mocks.saveCollection;
    deleteCollection = mocks.deleteCollection;
  },
}));

vi.mock("../src/lib/platform-core", () => ({
  createAppLoggerFactory: () => () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  getCoreDb: () => ({
    ...(context.db as ReturnType<typeof createHistoryDatabase>["database"]),
    getSetting: mocks.getSetting,
    setSetting: mocks.setSetting,
  }),
}));

type Collection = {
  id: string;
  name: string;
  description?: string;
  isSystem: boolean;
  workflows?: Array<Record<string, unknown>>;
  buttons?: Array<Record<string, unknown>>;
};

async function loadService() {
  vi.resetModules();
  return (await import("../src/services/workflowService")).WorkflowService;
}

describe("WorkflowService persistence and exact cleanup", () => {
  let collections: Collection[];
  let fixture: ReturnType<typeof createHistoryDatabase>;
  afterEach(() => { fixture.sqlite.close(); vi.restoreAllMocks(); });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    collections = [];
    fixture = createHistoryDatabase();
    context.db = fixture.database;
    mocks.getCollections.mockImplementation(async () => collections);
    mocks.getCollection.mockImplementation(
      async (id: string) =>
        collections.find((collection) => collection.id === id) ?? null,
    );
    mocks.saveCollection.mockImplementation(
      async (collection: Collection) => {
        const index = collections.findIndex(
          (candidate) => candidate.id === collection.id,
        );
        if (index === -1) collections.push(structuredClone(collection));
        else collections[index] = structuredClone(collection);
      },
    );
    mocks.deleteCollection.mockImplementation(async (id: string) => {
      collections = collections.filter((collection) => collection.id !== id);
    });
    mocks.getSetting.mockImplementation(fixture.database.getSetting);
    mocks.setSetting.mockImplementation(fixture.database.setSetting);
  });

  it("covers default collection creation and all exact button/workflow CRUD paths", async () => {
    const service = await loadService();

    await expect(service.getButtons()).resolves.toEqual([]);
    expect(mocks.saveCollection).toHaveBeenCalledOnce();
    expect(collections[0]).toMatchObject({
      id: "workflow-buttons:default",
      name: "Workflow Buttons",
      workflows: [],
      buttons: [],
    });

    const workflow = await service.createWorkflow({
      name: "Workflow one",
      description: "first",
      ops: [],
    } as never);
    expect(workflow.id).toMatch(/^wf_/);
    expect(workflow.createdAt).toBeTruthy();
    expect(workflow.updatedAt).toBeTruthy();
    await expect(service.getWorkflow(workflow.id)).resolves.toMatchObject({
      name: "Workflow one",
    });
    await expect(service.getWorkflow("missing")).resolves.toBeUndefined();
    await expect(service.getWorkflows()).resolves.toHaveLength(1);

    const updatedWorkflow = await service.updateWorkflow(workflow.id, {
      description: "updated",
    });
    expect(updatedWorkflow).toMatchObject({ description: "updated" });
    await expect(
      service.updateWorkflow("missing", { description: "none" }),
    ).resolves.toBeNull();

    const button = await service.createButton({
      title: "Button one",
      description: "first",
      icon: "play",
      isEnabled: true,
      workflow: { id: workflow.id },
    } as never);
    expect(button.id).toMatch(/^btn_/);
    await expect(service.getButton(button.id)).resolves.toMatchObject({
      title: "Button one",
    });
    await expect(service.getButton("missing")).resolves.toBeNull();
    await expect(service.getButtons()).resolves.toHaveLength(1);

    await expect(
      service.updateButton(button.id, {
        description: "updated",
        icon: undefined,
      }),
    ).resolves.toMatchObject({
      description: "updated",
      icon: "play",
    });
    await expect(
      service.updateButton("missing", { description: "none" }),
    ).resolves.toBeNull();
    await expect(service.deleteButton("missing")).resolves.toBe(false);
    await expect(service.deleteButton(button.id)).resolves.toBe(true);
    await expect(service.deleteWorkflow("missing")).resolves.toBe(false);
    await expect(service.deleteWorkflow(workflow.id)).resolves.toBe(true);
    await expect(service.getButtons()).resolves.toEqual([]);
    await expect(service.getWorkflows()).resolves.toEqual([]);
  });

  it("keeps cross-collection records with their exact owner and never uses a fixture as the default", async () => {
    const fixtureWorkflow = {
      id: "wb-smoke-notepad",
      name: "Windows smoke Notepad",
      variables: [],
      ops: [],
      entryOpId: "op",
    };
    const fixtureButton = {
      id: "wb-smoke-notepad-button",
      title: fixtureWorkflow.name,
      icon: "bolt",
      triggers: [],
      context: { type: "global" },
      workflow: { id: fixtureWorkflow.id },
      isEnabled: true,
    };
    const unrelatedWorkflow = {
      id: "unrelated-workflow",
      name: "Unrelated workflow",
      variables: [],
      ops: [],
      entryOpId: "op",
    };
    collections = [
      {
        id: "wb-acceptance-windows-smoke-v1",
        name: "Windows smoke fixtures",
        isSystem: true,
        workflows: [fixtureWorkflow],
        buttons: [fixtureButton],
      },
      {
        id: "unrelated-collection",
        name: "Unrelated",
        isSystem: false,
        workflows: [unrelatedWorkflow],
        buttons: [],
      },
    ];
    const service = await loadService();

    await expect(service.getWorkflows()).resolves.toEqual([
      fixtureWorkflow,
      unrelatedWorkflow,
    ]);
    await expect(service.getWorkflow(fixtureWorkflow.id)).resolves.toEqual(
      fixtureWorkflow,
    );
    expect(mocks.saveCollection).not.toHaveBeenCalled();

    await expect(
      service.updateWorkflow(fixtureWorkflow.id, {
        id: "unexpected-replacement-id",
        description: "updated in place",
      } as never),
    ).resolves.toMatchObject({
      id: fixtureWorkflow.id,
      description: "updated in place",
    });
    await expect(
      service.updateButton(fixtureButton.id, {
        id: "unexpected-replacement-id",
        title: "Updated smoke button",
      } as never),
    ).resolves.toMatchObject({
      id: fixtureButton.id,
      title: "Updated smoke button",
    });

    const fixtureCollection = collections.find(
      (collection) => collection.id === "wb-acceptance-windows-smoke-v1",
    )!;
    const unrelatedCollection = collections.find(
      (collection) => collection.id === "unrelated-collection",
    )!;
    expect(fixtureCollection.workflows).toMatchObject([
      { id: fixtureWorkflow.id, description: "updated in place" },
    ]);
    expect(fixtureCollection.buttons).toMatchObject([
      { id: fixtureButton.id, title: "Updated smoke button" },
    ]);
    expect(unrelatedCollection.workflows).toEqual([unrelatedWorkflow]);

    const created = await service.createWorkflow({
      name: "Default workflow",
      variables: [],
      ops: [],
      entryOpId: "op",
    } as never);
    const defaultCollection = collections.find(
      (collection) => collection.id === "workflow-buttons:default",
    );
    expect(defaultCollection?.workflows).toMatchObject([{ id: created.id }]);
    expect(fixtureCollection.workflows).toHaveLength(1);
    expect(fixtureCollection.buttons).toHaveLength(1);
  });

  it("uses canonical rows for create, read, filtering and terminal state without a second legacy write", async () => {
    const service = await loadService();
    await service.startExecution("workflow-a", { instanceId: "created", timeoutMs: 5000 });
    await expect(service.getExecution("missing")).resolves.toBeUndefined();
    await expect(service.getExecutions()).resolves.toHaveLength(1);
    await expect(service.getExecutions("workflow-b")).resolves.toHaveLength(0);
    await expect(service.updateExecution("missing", { status: "failed" })).resolves.toBe(false);
    await expect(service.updateExecution("created", { status: "completed", variables: new Map([["token", "private-marker"]]) })).resolves.toBe(true);
    await expect(service.getExecution("created")).resolves.toMatchObject({ status: "completed", variables: new Map() });
    expect(mocks.setSetting).not.toHaveBeenCalled();
    expect(localStorage.getItem("workflow-buttons:v1:executions")).toBeNull();
  });

  it("rejects duplicate identities and preserves exact durable cancellation against later timeout", async () => {
    const service = await loadService();
    await service.startExecution("workflow-a", { instanceId: "exact-execution", timeoutMs: 5000 });
    await expect(service.startExecution("workflow-a", { instanceId: "exact-execution" })).rejects.toMatchObject({ code: "DUPLICATE_EXECUTION_ID" });
    const { cancelWorkflowJob } = await import("../src/lib/job-monitor-bridge");
    await cancelWorkflowJob("exact-execution");
    await service.updateExecution("exact-execution", { cancellationRequestedAt: new Date().toISOString() });
    await service.updateExecution("exact-execution", { status: "timed_out" });
    await expect(service.getExecution("exact-execution")).resolves.toMatchObject({ status: "cancelled", timeoutMs: 5000 });
  });

  it("keeps exact legacy cleanup separate from newly canonical execution rows", async () => {
    const legacy = [{ instanceId: "legacy-a", workflowId: "workflow-a", variables: {}, status: "running", startedAt: "2026-07-30T00:00:00Z" },
      { instanceId: "legacy-b", workflowId: "workflow-b", variables: {}, status: "running", startedAt: "2026-07-30T00:00:00Z" }];
    await fixture.database.setSetting("workflow-buttons:v1:executions", JSON.stringify(legacy));
    const service = await loadService();
    await service.startExecution("current-workflow", { instanceId: "current" });
    await expect(service.removeExecutionsForWorkflows(["workflow-a"])).resolves.toBe(1);
    await expect(service.removeExecutionsForWorkflows(["missing"])).resolves.toBe(0);
    await service.refreshExecutionCacheAfterExternalRemoval(["workflow-b"]);
    expect(localStorage.getItem("workflow-buttons:v1:executions")).toBe("[]");
    await expect(service.getExecution("current")).resolves.toMatchObject({ status: "running" });
  });

  it("preserves malformed legacy sources and rejects unconfirmed live writes", async () => {
    mocks.getSetting.mockRejectedValue(new Error("private-driver-diagnostic"));
    localStorage.setItem("workflow-buttons:v1:executions", "malformed-preserved-source");
    const service = await loadService();
    await expect(service.getExecutions()).resolves.toEqual([]);
    fixture.sqlite.exec("CREATE TRIGGER fail_create BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'private-driver-diagnostic'); END");
    await expect(service.startExecution("workflow", { instanceId: "no-phantom" })).rejects.toMatchObject({ code: "EXECUTION_PERSISTENCE_FAILED", message: "Execution persistence could not be confirmed." });
    expect(localStorage.getItem("workflow-buttons:v1:executions")).toBe("malformed-preserved-source");
    await expect(service.getExecution("no-phantom")).resolves.toBeUndefined();
  });
});
