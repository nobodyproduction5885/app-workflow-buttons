import {
  getCoreDb,
  getEventBus,
  type PlatformEventMap,
} from "../platform-core";
import type {
  Button,
  ButtonCollection,
  Workflow,
  ButtonContext,
} from "../core";
import type { IButtonStore } from "../engine";
import {
  beginAuthorizationInputsMutation,
  notifyAuthorizationInputsChanged,
} from "../security/authorization-change-events";

type CollectionRow = {
  id: string;
  name: string;
  description?: string | null;
  is_system: number;
  project_tag_id?: string | null;
};

type WorkflowRow = {
  id: string;
  name: string;
  description?: string | null;
  project_tag_id?: string | null;
  collection_id?: string | null;
  workflow_json: string;
};

type ButtonRow = {
  id: string;
  collection_id?: string | null;
  title: string;
  description?: string | null;
  icon?: string | null;
  hotkey?: string | null;
  triggers_json?: string | null;
  context_json?: string | null;
  workflow_id?: string | null;
  actions_json?: string | null;
  is_enabled: number;
  style_json?: string | null;
  placement_json?: string | null;
  switchboard_json?: string | null;
  project_tag_id?: string | null;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToWorkflow(row: WorkflowRow): Workflow {
  const parsed = parseJson<Workflow>(
    row.workflow_json,
    null as unknown as Workflow,
  );
  if (
    parsed &&
    typeof parsed === "object" &&
    typeof (parsed as Workflow).id === "string"
  ) {
    return parsed;
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    projectTagId: row.project_tag_id ?? undefined,
    variables: [],
    ops: [],
    entryOpId: "",
  };
}

function rowToButton(row: ButtonRow): Button {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? undefined,
    icon: row.icon ?? "default",
    hotkey: row.hotkey ?? undefined,
    triggers: parseJson(row.triggers_json, []),
    context: parseJson(row.context_json, { type: "global" } as ButtonContext),
    workflow: row.workflow_id ? { id: row.workflow_id } : undefined,
    actions: row.actions_json ? parseJson(row.actions_json, []) : undefined,
    isEnabled: row.is_enabled ? true : false,
    collectionId: row.collection_id ?? undefined,
    style: row.style_json ? parseJson(row.style_json, undefined) : undefined,
    placement: row.placement_json
      ? parseJson(row.placement_json, undefined)
      : undefined,
    switchboard: row.switchboard_json
      ? parseJson(row.switchboard_json, undefined)
      : undefined,
  };
}

export class CoreDbButtonStore implements IButtonStore {
  private projectTagId: string | null = null;
  private unsubscribeProject: (() => void) | null = null;

  constructor() {
    // Keep local project context in sync with Hub broadcasts.
    // This allows store queries to auto-scope by project tag.
    try {
      const bus = getEventBus();
      this.unsubscribeProject = bus.on(
        "hub:project_changed",
        (data: PlatformEventMap["hub:project_changed"]) => {
          this.projectTagId =
            data.projectTagId != null ? String(data.projectTagId) : null;
        },
      );
    } catch {
      // non-fatal (tests / non-platform contexts)
    }
  }

  setProjectTagId(projectTagId: string | null): void {
    this.projectTagId = projectTagId;
  }

  dispose(): void {
    this.unsubscribeProject?.();
    this.unsubscribeProject = null;
  }

  private collectionScopeWhere(): { where: string; args: unknown[] } {
    // If projectTagId is set, include project-specific + global (NULL).
    if (this.projectTagId) {
      return {
        where: "(project_tag_id IS NULL OR project_tag_id = ?)",
        args: [this.projectTagId],
      };
    }
    return { where: "1=1", args: [] };
  }

  async getCollections(): Promise<ButtonCollection[]> {
    const db = getCoreDb();
    const scope = this.collectionScopeWhere();

    const collections = (await db.query(
      `SELECT id, name, description, is_system, project_tag_id
       FROM wb_collections
       WHERE ${scope.where}
       ORDER BY updated_at DESC`,
      scope.args,
    )) as CollectionRow[];

    if (!collections.length) return [];

    const result: ButtonCollection[] = [];
    for (const col of collections) {
      const workflows = (await db.query(
        `SELECT id, name, description, project_tag_id, collection_id, workflow_json
         FROM wb_workflows
         WHERE collection_id = ? AND ${scope.where}
         ORDER BY updated_at DESC`,
        [col.id, ...scope.args],
      )) as WorkflowRow[];

      const buttons = (await db.query(
        `SELECT id, collection_id, title, description, icon, hotkey,
                triggers_json, context_json, workflow_id, actions_json,
                is_enabled, style_json, placement_json, switchboard_json, project_tag_id
         FROM wb_buttons
         WHERE collection_id = ? AND ${scope.where}
         ORDER BY updated_at DESC`,
        [col.id, ...scope.args],
      )) as ButtonRow[];

      result.push({
        id: col.id,
        name: col.name,
        description: col.description ?? undefined,
        isSystem: Boolean(col.is_system),
        workflows: workflows.map(rowToWorkflow),
        buttons: buttons.map(rowToButton),
      });
    }

    return result;
  }

  async getCollection(id: string): Promise<ButtonCollection | undefined> {
    const db = getCoreDb();
    const scope = this.collectionScopeWhere();
    const row = (await db.query(
      `SELECT id, name, description, is_system, project_tag_id
       FROM wb_collections
       WHERE id = ? AND ${scope.where}
       LIMIT 1`,
      [id, ...scope.args],
    )) as CollectionRow[];

    if (!row?.length) return undefined;
    const col = row[0]!;
    const workflows = (await db.query(
      `SELECT id, name, description, project_tag_id, collection_id, workflow_json
       FROM wb_workflows
       WHERE collection_id = ? AND ${scope.where}
       ORDER BY updated_at DESC`,
      [col.id, ...scope.args],
    )) as WorkflowRow[];
    const buttons = (await db.query(
      `SELECT id, collection_id, title, description, icon, hotkey,
              triggers_json, context_json, workflow_id, actions_json,
              is_enabled, style_json, placement_json, switchboard_json, project_tag_id
       FROM wb_buttons
       WHERE collection_id = ? AND ${scope.where}
       ORDER BY updated_at DESC`,
      [col.id, ...scope.args],
    )) as ButtonRow[];

    return {
      id: col.id,
      name: col.name,
      description: col.description ?? undefined,
      isSystem: Boolean(col.is_system),
      workflows: workflows.map(rowToWorkflow),
      buttons: buttons.map(rowToButton),
    };
  }

  async saveCollection(collection: ButtonCollection): Promise<void> {
    const finishAuthorizationMutation = beginAuthorizationInputsMutation();
    let persistedMutation = false;

    try {
      const db = getCoreDb();
      const now = new Date().toISOString();
      const projectTagId = this.projectTagId;
      const execute = async (...args: Parameters<typeof db.execute>) => {
        const result = await db.execute(...args);
        persistedMutation = true;
        return result;
      };

      // Upsert collection
      await execute(
        `INSERT INTO wb_collections (id, name, description, is_system, project_tag_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM wb_collections WHERE id = ?), ?), ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           is_system = excluded.is_system,
           project_tag_id = excluded.project_tag_id,
           updated_at = excluded.updated_at`,
        [
          collection.id,
          collection.name,
          collection.description ?? null,
          collection.isSystem ? 1 : 0,
          collection.isSystem ? null : projectTagId,
          collection.id,
          now,
          now,
        ],
      );

      // Replace workflows for this collection
      await execute(`DELETE FROM wb_workflows WHERE collection_id = ?`, [
        collection.id,
      ]);
      for (const wf of collection.workflows ?? []) {
        await execute(
          `INSERT INTO wb_workflows (id, name, description, project_tag_id, collection_id, workflow_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM wb_workflows WHERE id = ?), ?), ?)`,
          [
            wf.id,
            wf.name,
            wf.description ?? null,
            wf.projectTagId ??
              (collection.isSystem ? null : projectTagId) ??
              null,
            collection.id,
            JSON.stringify(wf),
            wf.id,
            now,
            now,
          ],
        );

        // Replace ops for this workflow
        await execute(`DELETE FROM wb_workflow_ops WHERE workflow_id = ?`, [
          wf.id,
        ]);
        for (const op of wf.ops ?? []) {
          await execute(
            `INSERT INTO wb_workflow_ops (workflow_id, op_id, kind, op_json)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(workflow_id, op_id) DO UPDATE SET kind = excluded.kind, op_json = excluded.op_json`,
            [wf.id, op.id, op.kind, JSON.stringify(op)],
          );
        }
      }

      // Replace buttons for this collection
      await execute(`DELETE FROM wb_buttons WHERE collection_id = ?`, [
        collection.id,
      ]);
      for (const btn of collection.buttons ?? []) {
        await execute(
          `INSERT INTO wb_buttons (
              id, collection_id, title, description, icon, hotkey,
              triggers_json, context_json, workflow_id, actions_json,
              is_enabled, style_json, placement_json, switchboard_json,
              project_tag_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM wb_buttons WHERE id = ?), ?), ?)
           ON CONFLICT(id) DO UPDATE SET
              collection_id = excluded.collection_id,
              title = excluded.title,
              description = excluded.description,
              icon = excluded.icon,
              hotkey = excluded.hotkey,
              triggers_json = excluded.triggers_json,
              context_json = excluded.context_json,
              workflow_id = excluded.workflow_id,
              actions_json = excluded.actions_json,
              is_enabled = excluded.is_enabled,
              style_json = excluded.style_json,
              placement_json = excluded.placement_json,
              switchboard_json = excluded.switchboard_json,
              project_tag_id = excluded.project_tag_id,
              updated_at = excluded.updated_at`,
          [
            btn.id,
            collection.id,
            btn.title,
            btn.description ?? null,
            btn.icon ?? "default",
            btn.hotkey ?? null,
            JSON.stringify(btn.triggers ?? []),
            JSON.stringify(btn.context ?? { type: "global" }),
            btn.workflow?.id ?? null,
            btn.actions ? JSON.stringify(btn.actions) : null,
            (btn.isEnabled ?? true) ? 1 : 0,
            btn.style ? JSON.stringify(btn.style) : null,
            btn.placement ? JSON.stringify(btn.placement) : null,
            btn.switchboard ? JSON.stringify(btn.switchboard) : null,
            collection.isSystem ? null : projectTagId,
            btn.id,
            now,
            now,
          ],
        );
      }
    } catch (error) {
      finishAuthorizationMutation();
      if (persistedMutation) notifyAuthorizationInputsChanged();
      throw error;
    }

    finishAuthorizationMutation();
    notifyAuthorizationInputsChanged();
  }

  async deleteCollection(id: string): Promise<void> {
    const finishAuthorizationMutation = beginAuthorizationInputsMutation();
    let persistedMutation = false;
    let transactionStarted = false;

    try {
      const db = getCoreDb();
      const execute = async (...args: Parameters<typeof db.execute>) => {
        const result = await db.execute(...args);
        persistedMutation = true;
        return result;
      };

      await db.execute("BEGIN IMMEDIATE");
      transactionStarted = true;
      await execute(`DELETE FROM wb_buttons WHERE collection_id = ?`, [id]);
      await execute(`DELETE FROM wb_workflows WHERE collection_id = ?`, [id]);
      await execute(`DELETE FROM wb_collections WHERE id = ?`, [id]);
      await db.execute("COMMIT");
      transactionStarted = false;
    } catch (error) {
      if (transactionStarted) {
        try {
          await getCoreDb().execute("ROLLBACK");
          persistedMutation = false;
        } catch {
          // Preserve the original storage failure.
        }
      }
      finishAuthorizationMutation();
      if (persistedMutation) notifyAuthorizationInputsChanged();
      throw error;
    }

    finishAuthorizationMutation();
    notifyAuthorizationInputsChanged();
  }
}
