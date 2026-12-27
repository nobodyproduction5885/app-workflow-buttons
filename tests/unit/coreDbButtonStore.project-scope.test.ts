import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isAuthorizationInputsMutationInProgress,
  subscribeToAuthorizationInputChanges,
} from "../../src/lib/security/authorization-change-events";
import { CoreDbButtonStore } from "../../src/lib/storage/core-db-store";

const { executeMock, queryMock, bus } = vi.hoisted(() => {
  const handlers = new Map<string, Array<(data: unknown) => void>>();

  const bus = {
    on: vi.fn((event: string, handler: (data: unknown) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {
        const next = (handlers.get(event) ?? []).filter((h) => h !== handler);
        handlers.set(event, next);
      };
    }),
    __emit: (event: string, data: unknown) => {
      for (const handler of handlers.get(event) ?? []) handler(data);
    },
  };

  return {
    executeMock: vi.fn(),
    queryMock: vi.fn(),
    bus,
  };
});

vi.mock("../../src/lib/platform-core", async () => {
  const { createMockPlatformCoreModule } = await import("../mocks/platform-core");
  return createMockPlatformCoreModule({
    coreDb: {
      query: queryMock,
      execute: executeMock,
    },
    eventBus: bus,
  });
});

describe("CoreDbButtonStore project scoping", () => {
  beforeEach(() => {
    executeMock.mockReset();
    queryMock.mockReset();
  });

  it("uses unscoped WHERE 1=1 when projectTagId is not set", async () => {
    queryMock.mockResolvedValueOnce([]);

    const store = new CoreDbButtonStore();
    await store.getCollections();

    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, args] = queryMock.mock.calls[0]!;
    expect(String(sql)).toContain("FROM wb_collections");
    expect(String(sql)).toContain("WHERE 1=1");
    expect(args).toEqual([]);

    store.dispose();
  });

  it("scopes queries after hub:project_changed event", async () => {
    queryMock
      .mockResolvedValueOnce([
        {
          id: "col-1",
          name: "Test",
          description: null,
          is_system: 0,
          project_tag_id: null,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const store = new CoreDbButtonStore();
    bus.__emit("hub:project_changed", { projectTagId: "proj-123" });

    await store.getCollections();

    expect(queryMock).toHaveBeenCalledTimes(3);

    const [collectionsSql, collectionsArgs] = queryMock.mock.calls[0]!;
    expect(String(collectionsSql)).toContain("WHERE (project_tag_id IS NULL OR project_tag_id = ?)");
    expect(collectionsArgs).toEqual(["proj-123"]);

    const [, workflowsArgs] = queryMock.mock.calls[1]!;
    expect(workflowsArgs).toEqual(["col-1", "proj-123"]);

    const [, buttonsArgs] = queryMock.mock.calls[2]!;
    expect(buttonsArgs).toEqual(["col-1", "proj-123"]);

    store.dispose();
  });

  it("notifies only after every saveCollection write has completed", async () => {
    let releaseFinalWrite: (() => void) | undefined;
    const finalWrite = new Promise<void>((resolve) => {
      releaseFinalWrite = resolve;
    });
    executeMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => finalWrite);
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);
    const store = new CoreDbButtonStore();

    try {
      const save = store.saveCollection({
        id: "col-save",
        name: "Save notification",
        isSystem: false,
        workflows: [],
        buttons: [],
      });
      await vi.waitFor(() => {
        expect(executeMock).toHaveBeenCalledTimes(3);
      });
      expect(isAuthorizationInputsMutationInProgress()).toBe(true);
      expect(notify).not.toHaveBeenCalled();

      releaseFinalWrite?.();
      await save;

      expect(isAuthorizationInputsMutationInProgress()).toBe(false);
      expect(notify).toHaveBeenCalledOnce();
    } finally {
      releaseFinalWrite?.();
      unsubscribe();
      store.dispose();
    }
  });

  it("notifies and preserves the error after a partial saveCollection write", async () => {
    executeMock
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("save failed"));
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);
    const store = new CoreDbButtonStore();

    try {
      await expect(
        store.saveCollection({
          id: "col-save-failure",
          name: "Save failure",
          isSystem: false,
          workflows: [],
          buttons: [],
        }),
      ).rejects.toThrow("save failed");
      expect(notify).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
      store.dispose();
    }
  });

  it("does not notify when the first saveCollection execute rejects", async () => {
    executeMock.mockRejectedValueOnce(new Error("save failed before mutation"));
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);
    const store = new CoreDbButtonStore();

    try {
      await expect(
        store.saveCollection({
          id: "col-save-first-failure",
          name: "Save first failure",
          isSystem: false,
          workflows: [],
          buttons: [],
        }),
      ).rejects.toThrow("save failed before mutation");
      expect(notify).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      store.dispose();
    }
  });

  it("notifies only after every deleteCollection write has completed", async () => {
    let releaseFinalWrite: (() => void) | undefined;
    const finalWrite = new Promise<void>((resolve) => {
      releaseFinalWrite = resolve;
    });
    executeMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => finalWrite);
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);
    const store = new CoreDbButtonStore();

    try {
      const deletion = store.deleteCollection("col-delete");
      await vi.waitFor(() => {
        expect(executeMock).toHaveBeenCalledTimes(3);
      });
      expect(isAuthorizationInputsMutationInProgress()).toBe(true);
      expect(notify).not.toHaveBeenCalled();

      releaseFinalWrite?.();
      await deletion;

      expect(isAuthorizationInputsMutationInProgress()).toBe(false);
      expect(notify).toHaveBeenCalledOnce();
    } finally {
      releaseFinalWrite?.();
      unsubscribe();
      store.dispose();
    }
  });

  it("rolls back and preserves the error after a partial deleteCollection write", async () => {
    executeMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("delete failed"));
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);
    const store = new CoreDbButtonStore();

    try {
      await expect(store.deleteCollection("col-delete-failure")).rejects.toThrow(
        "delete failed",
      );
      expect(executeMock).toHaveBeenLastCalledWith("ROLLBACK");
      expect(notify).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      store.dispose();
    }
  });

  it("does not notify when the first deleteCollection execute rejects", async () => {
    executeMock.mockRejectedValueOnce(
      new Error("delete failed before mutation"),
    );
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);
    const store = new CoreDbButtonStore();

    try {
      await expect(
        store.deleteCollection("col-delete-first-failure"),
      ).rejects.toThrow("delete failed before mutation");
      expect(notify).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      store.dispose();
    }
  });
});
