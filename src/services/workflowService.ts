import { getCoreDb } from "../lib/platform-core";
import type {
  Button,
  ButtonCollection,
  Workflow,
  WorkflowExecutionContext,
} from "../types/workflow";
import { CoreDbButtonStore } from "../lib/storage";
import { safeLogErrorName } from "../lib/security";
import { getHistoryPage, getStoredExecution, startStoredExecution, updateStoredExecution } from "../lib/storage/execution-history";

const COLLECTION_ID = "workflow-buttons:default";
const EXECUTIONS_KEY = "workflow-buttons:v1:executions";

type PersistedExecution = Omit<WorkflowExecutionContext, "variables"> & {
  variables: Record<string, unknown>;
};

let executionState: PersistedExecution[] = [];
let executionsLoaded = false;
const store = new CoreDbButtonStore();

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Persisted execution identities are immutable and may not be reused. */
export class WorkflowExecutionIdentityError extends Error {
  readonly name = "WorkflowExecutionIdentityError";
  readonly code = "DUPLICATE_EXECUTION_ID" as const;

  constructor() {
    super("This execution identifier is already in use.");
  }
}

async function loadExecutions(): Promise<void> {
  if (executionsLoaded) return;
  try {
    const db = getCoreDb();
    const raw = await db.getSetting(EXECUTIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw as string) as PersistedExecution[];
      executionState = parsed ?? [];
    }
  } catch (error) {
    console.warn("Failed to load execution log from Core DB", {
      errorName: safeLogErrorName(error),
    });
  }

  if (!executionState.length) {
    try {
      const ls =
        typeof localStorage !== "undefined"
          ? localStorage.getItem(EXECUTIONS_KEY)
          : null;
      if (ls) executionState = (JSON.parse(ls) as PersistedExecution[]) ?? [];
    } catch (error) {
      console.warn("Failed to load execution log from localStorage", {
        errorName: safeLogErrorName(error),
      });
    }
  }

  executionsLoaded = true;
}

async function persistExecutions(): Promise<void> {
  try {
    const db = getCoreDb();
    await db.setSetting(EXECUTIONS_KEY, JSON.stringify(executionState));
  } catch (error) {
    console.warn("Failed to persist execution log to Core DB", {
      errorName: safeLogErrorName(error),
    });
  }

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(EXECUTIONS_KEY, JSON.stringify(executionState));
    }
  } catch (error) {
    console.warn("Failed to persist execution log to localStorage", {
      errorName: safeLogErrorName(error),
    });
  }
}

async function ensureCollection(): Promise<ButtonCollection> {
  const collections = await store.getCollections();
  const existing = collections.find((c) => c.id === COLLECTION_ID);

  if (existing) {
    return existing;
  }

  const fallback: ButtonCollection = {
    id: COLLECTION_ID,
    name: "Workflow Buttons",
    description: "Default collection",
    isSystem: false,
    workflows: [],
    buttons: [],
  };
  await store.saveCollection(fallback);
  return fallback;
}

function findCollectionWithButton(
  collections: ButtonCollection[],
  buttonId: string,
): ButtonCollection | undefined {
  return collections.find((collection) =>
    collection.buttons?.some((button) => button.id === buttonId),
  );
}

function findCollectionWithWorkflow(
  collections: ButtonCollection[],
  workflowId: string,
): ButtonCollection | undefined {
  return collections.find((collection) =>
    collection.workflows?.some((workflow) => workflow.id === workflowId),
  );
}

function mergeUpdates<T extends Record<string, unknown>>(
  base: T,
  updates: Partial<T>,
): T {
  const result = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(updates)) {
    if (value !== undefined) result[key] = value;
  }
  return result as T;
}

export const WorkflowService = {
  async getButtons(): Promise<Button[]> {
    const collections = await store.getCollections();
    if (!collections.length) {
      await ensureCollection();
      return [];
    }
    return collections.flatMap((collection) => collection.buttons ?? []);
  },

  async getButton(id: string): Promise<Button | null> {
    const collections = await store.getCollections();
    return (
      collections
        .flatMap((collection) => collection.buttons ?? [])
        .find((button) => button.id === id) ?? null
    );
  },

  async createButton(button: Omit<Button, "id">): Promise<Button> {
    const collection = await ensureCollection();
    const newButton: Button = {
      ...button,
      id: makeId("btn"),
    };
    const next: ButtonCollection = {
      ...collection,
      buttons: [...(collection.buttons ?? []), newButton],
    };
    await store.saveCollection(next);
    return newButton;
  },

  async updateButton(
    id: string,
    updates: Partial<Button>,
  ): Promise<Button | null> {
    const collection = findCollectionWithButton(
      await store.getCollections(),
      id,
    );
    if (!collection) return null;

    const buttons = collection.buttons ?? [];
    const index = buttons.findIndex((b) => b.id === id);
    if (index === -1) return null;

    const buttonUpdates = { ...updates };
    delete buttonUpdates.id;
    const updated = mergeUpdates(buttons[index]!, buttonUpdates);
    const next: ButtonCollection = {
      ...collection,
      buttons: buttons.map((b, i) => (i === index ? updated : b)),
    };
    await store.saveCollection(next);
    return updated as Button;
  },

  async deleteButton(id: string): Promise<boolean> {
    const collection = findCollectionWithButton(
      await store.getCollections(),
      id,
    );
    if (!collection) return false;

    const before = collection.buttons?.length ?? 0;
    const filtered = (collection.buttons ?? []).filter((b) => b.id !== id);
    if (filtered.length === before) return false;
    await store.saveCollection({ ...collection, buttons: filtered });
    return true;
  },

  async getWorkflows(): Promise<Workflow[]> {
    const collections = await store.getCollections();
    return collections.flatMap((collection) => collection.workflows ?? []);
  },

  async getWorkflow(id: string): Promise<Workflow | undefined> {
    const collections = await store.getCollections();
    return collections
      .flatMap((collection) => collection.workflows ?? [])
      .find((workflow) => workflow.id === id);
  },

  async createWorkflow(workflow: Omit<Workflow, "id">): Promise<Workflow> {
    const collection = await ensureCollection();
    const newWorkflow: Workflow = {
      ...workflow,
      id: makeId("wf"),
      createdAt: workflow.createdAt ?? new Date().toISOString(),
      updatedAt: workflow.updatedAt ?? new Date().toISOString(),
    };
    await store.saveCollection({
      ...collection,
      workflows: [...(collection.workflows ?? []), newWorkflow],
    });
    return newWorkflow;
  },

  async updateWorkflow(
    id: string,
    updates: Partial<Workflow>,
  ): Promise<Workflow | null> {
    const collection = findCollectionWithWorkflow(
      await store.getCollections(),
      id,
    );
    if (!collection) return null;

    const workflows = collection.workflows ?? [];
    const index = workflows.findIndex((w) => w.id === id);
    if (index === -1) return null;

    const workflowUpdates = { ...updates };
    delete workflowUpdates.id;
    const updated: Workflow = {
      ...workflows[index]!,
      ...workflowUpdates,
      updatedAt: new Date().toISOString(),
    };

    const next: ButtonCollection = {
      ...collection,
      workflows: workflows.map((w, i) => (i === index ? updated : w)),
    };
    await store.saveCollection(next);
    return updated;
  },

  async deleteWorkflow(id: string): Promise<boolean> {
    const collection = findCollectionWithWorkflow(
      await store.getCollections(),
      id,
    );
    if (!collection) return false;

    const before = collection.workflows?.length ?? 0;
    const filtered = (collection.workflows ?? []).filter((w) => w.id !== id);
    if (filtered.length === before) return false;
    await store.saveCollection({ ...collection, workflows: filtered });
    return true;
  },

  async startExecution(
    workflowId: string,
    opts?: Parameters<typeof startStoredExecution>[1],
  ): Promise<WorkflowExecutionContext> {
    return startStoredExecution(workflowId, opts);
  },

  async updateExecution(
    instanceId: string,
    updates: Partial<WorkflowExecutionContext>,
  ): Promise<boolean> {
    return updateStoredExecution(instanceId, updates);
  },

  async getExecution(instanceId: string): Promise<WorkflowExecutionContext | undefined> {
    return getStoredExecution(instanceId);
  },

  async getExecutions(workflowId?: string): Promise<WorkflowExecutionContext[]> {
    return (await getHistoryPage({ workflowId, limit: 100 })).executions;
  },

  async removeExecutionsForWorkflows(
    workflowIds: readonly string[],
  ): Promise<number> {
    await loadExecutions();
    const exactIds = new Set(workflowIds);
    const next = executionState.filter(
      (execution) => !exactIds.has(execution.workflowId),
    );
    const removed = executionState.length - next.length;
    if (removed > 0) {
      executionState = next;
      await persistExecutions();
    }
    return removed;
  },

  async refreshExecutionCacheAfterExternalRemoval(
    workflowIds: readonly string[],
  ): Promise<void> {
    await loadExecutions();
    const exactIds = new Set(workflowIds);
    executionState = executionState.filter(
      (execution) => !exactIds.has(execution.workflowId),
    );
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(EXECUTIONS_KEY, JSON.stringify(executionState));
      }
    } catch (error) {
      console.warn("Failed to refresh execution cache in localStorage", {
        errorName: safeLogErrorName(error),
      });
    }
  },
};
