/**
 * Workflow Buttons - Orchestrator Tools
 *
 * Registers tools that allow the Hub/LLM to interact with Workflow Buttons.
 */

import { registerTool } from "../lib/platform-orchestrator";
import type {
  ToolDefinition,
  ToolHandler,
  ToolResult,
  ToolContext,
} from "../lib/platform-orchestrator";
import type { Button } from "../lib/core";
import type { Workflow } from "../lib/core";
import { createButtonEngine, wbLogger } from "../lib/nw-bridge";
import {
  NativeExecutionError,
  WorkflowAuthorizationError,
} from "../lib/security";
import { CoreDbButtonStore } from "../lib/storage";
import {
  generateWorkflowJobId,
  getWorkflowJobStatus,
} from "../lib/job-monitor-bridge";
import { requestExecutionCancellation } from "../lib/engine/execution-control";
import { WorkflowService } from "../services/workflowService";
import { validateWorkflow } from "../lib/core/workflow-schema";

// =============================================================================
// Tool Definitions
// =============================================================================

export const wbListButtonsDefinition: ToolDefinition = {
  name: "wb_list_buttons",
  description:
    "List all workflow buttons with optional filtering by collection or tag.",
  parameters: [
    {
      name: "collection",
      type: "string",
      description: "Filter by collection ID",
      required: false,
    },
    {
      name: "tags",
      type: "array",
      description: "Filter by tag names",
      required: false,
    },
    {
      name: "limit",
      type: "number",
      description: "Maximum number of results (default: 50)",
      required: false,
      default: 50,
    },
  ],
  returns: {
    type: "array",
    description:
      "Array of button objects with id, name, description, collection, workflow",
  },
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "tag"],
};

export const wbGetButtonDefinition: ToolDefinition = {
  name: "wb_get_button",
  description: "Get a single button by ID with full configuration.",
  parameters: [
    {
      name: "id",
      type: "string",
      description: "The unique identifier of the button",
      required: true,
    },
  ],
  returns: {
    type: "object",
    description: "Full button object with workflow definition",
  },
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "tag"],
};

export const wbTriggerButtonDefinition: ToolDefinition = {
  name: "wb_trigger_button",
  description: "Trigger a workflow button to execute its associated workflow.",
  parameters: [
    {
      name: "id",
      type: "string",
      description: "The unique identifier of the button to trigger",
      required: true,
    },
    {
      name: "context",
      type: "object",
      description: "Optional context data to pass to the workflow",
      required: false,
    },
  ],
  returns: {
    type: "object",
    description: "Execution result with status and output",
  },
  requiresConfirmation: true,
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "job"],
};

export const wbCreateButtonDefinition: ToolDefinition = {
  name: "wb_create_button",
  description: "Create a new workflow button.",
  parameters: [
    {
      name: "name",
      type: "string",
      description: "Display name for the button",
      required: true,
    },
    {
      name: "description",
      type: "string",
      description: "Description of what the button does",
      required: false,
    },
    {
      name: "collection",
      type: "string",
      description: "Collection ID to add the button to",
      required: false,
    },
    {
      name: "workflow",
      type: "object",
      description: "Workflow definition (steps, triggers, etc.)",
      required: true,
    },
    {
      name: "icon",
      type: "string",
      description: "Icon identifier for the button",
      required: false,
    },
    {
      name: "color",
      type: "string",
      description: "Color for the button (hex code)",
      required: false,
    },
  ],
  returns: {
    type: "object",
    description: "The created button object with assigned ID",
  },
  requiresConfirmation: true,
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "tag"],
};

export const wbUpdateButtonDefinition: ToolDefinition = {
  name: "wb_update_button",
  description: "Update an existing workflow button.",
  parameters: [
    {
      name: "id",
      type: "string",
      description: "The unique identifier of the button",
      required: true,
    },
    {
      name: "name",
      type: "string",
      description: "New display name",
      required: false,
    },
    {
      name: "description",
      type: "string",
      description: "New description",
      required: false,
    },
    {
      name: "workflow",
      type: "object",
      description: "Updated workflow definition",
      required: false,
    },
    {
      name: "icon",
      type: "string",
      description: "New icon identifier",
      required: false,
    },
    {
      name: "color",
      type: "string",
      description: "New color (hex code)",
      required: false,
    },
  ],
  returns: {
    type: "object",
    description: "The updated button object",
  },
  requiresConfirmation: true,
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "tag"],
};

export const wbDeleteButtonDefinition: ToolDefinition = {
  name: "wb_delete_button",
  description: "Delete a workflow button by ID.",
  parameters: [
    {
      name: "id",
      type: "string",
      description: "The unique identifier of the button to delete",
      required: true,
    },
  ],
  returns: {
    type: "boolean",
    description: "True if successfully deleted",
  },
  requiresConfirmation: true,
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "tag"],
};

export const wbListCollectionsDefinition: ToolDefinition = {
  name: "wb_list_collections",
  description: "List all button collections.",
  parameters: [],
  returns: {
    type: "array",
    description: "Array of collection objects with id, name, buttonCount",
  },
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "tag"],
};

export const wbGetWorkflowStatusDefinition: ToolDefinition = {
  name: "wb_get_workflow_status",
  description: "Get the status of a running workflow execution.",
  parameters: [
    {
      name: "executionId",
      type: "string",
      description: "The execution ID returned from triggering a button",
      required: true,
    },
  ],
  returns: {
    type: "object",
    description: "Execution status with progress, logs, and result",
  },
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "job"],
};

export const wbStopWorkflowDefinition: ToolDefinition = {
  name: "wb_stop_workflow",
  description: "Request cancellation of one exact active workflow execution.",
  parameters: [
    {
      name: "executionId",
      type: "string",
      description: "The execution ID to stop",
      required: true,
    },
  ],
  returns: {
    type: "object",
    description:
      "Typed cancellation outcome with optional metadataRecorded or terminalStatus; never cancels a different execution.",
  },
  requiresConfirmation: true,
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "job"],
};

// High-level workflow aliases for orchestrator
export const wfListDefinition: ToolDefinition = {
  name: "wf_list",
  description: "List workflow buttons (Workflow Buttons app).",
  parameters: [
    {
      name: "limit",
      type: "number",
      description: "Maximum number of results (default: 50)",
      required: false,
    },
  ],
  returns: {
    type: "array",
    description: "Array of workflow button objects with id and metadata",
  },
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "tag"],
};

export const wfRunDefinition: ToolDefinition = {
  name: "wf_run",
  description: "Run a workflow button by ID (Workflow Buttons app).",
  parameters: [
    {
      name: "id",
      type: "string",
      description: "The unique identifier of the button to execute",
      required: true,
    },
  ],
  returns: {
    type: "object",
    description: "Execution result with status and Job Monitor execution ID",
  },
  requiresConfirmation: true,
  category: "workflows",
  source: "workflow-buttons",
  ontologyEntities: ["workflow", "job"],
};

// =============================================================================
// Tool Handlers
// =============================================================================

export const wbListButtonsHandler: ToolHandler = async (
  args,
): Promise<ToolResult> => {
  const { limit = 50 } = args as { limit?: number };

  try {
    const store = new CoreDbButtonStore();
    const collections = await store.getCollections();
    const buttons = collections.flatMap((c) => c.buttons ?? []);
    return { success: true, data: buttons.slice(0, limit) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: message };
  }
};

export const wbGetButtonHandler: ToolHandler = async (
  args,
): Promise<ToolResult> => {
  const { id } = args as { id: string };

  try {
    const store = new CoreDbButtonStore();
    const collections = await store.getCollections();
    const button = collections
      .flatMap((c) => c.buttons ?? [])
      .find((b) => b.id === id);
    if (!button) {
      return { success: false, error: "Button not found" };
    }
    return { success: true, data: button };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: message };
  }
};

export const wbTriggerButtonHandler: ToolHandler = async (
  args,
  ctx: ToolContext,
): Promise<ToolResult> => {
  const { id } = args as { id: string; context?: Record<string, unknown> };
  const projectTagId =
    (typeof ctx.projectTagId === "string" ? ctx.projectTagId : null) ??
    (typeof ctx.projectSlug === "string" ? ctx.projectSlug : null) ??
    null;

  const engine = createButtonEngine();
  await engine.load();
  const authorization = await engine.getLiveAuthorization(id);
  if (authorization.status === "invalid") {
    return {
      success: false,
      code: "WORKFLOW_INVALID",
      error: "Workflow validation failed",
      data: {
        status: "invalid",
        validationIssues: authorization.validationIssues,
      },
    };
  }
  if (authorization.status === "approval_required") {
    return {
      success: false,
      code: authorization.code,
      error: "Exact workflow approval is required before live execution",
      data: {
        status: "approval_required",
        snapshot: authorization.snapshot,
        missingCapabilities: authorization.missingCapabilities,
      },
    };
  }

  const executionId = generateWorkflowJobId();
  let startupSettled = false;
  let resolveStartup: (() => void) | undefined;
  let rejectStartup: ((error: unknown) => void) | undefined;
  const startup = new Promise<void>((resolve, reject) => {
    resolveStartup = resolve;
    rejectStartup = reject;
  });

  const execution = engine.executeButton(id, {
    mode: "live",
    executionId,
    projectTagId,
    expectedAuthorizationSnapshot: authorization.snapshot,
    expectedGrantId: authorization.grant.id,
    triggerSource: "tool",
    onLiveAuthorized: () => {
      if (startupSettled) return;
      startupSettled = true;
      resolveStartup?.();
    },
  });

  void execution.then(
    () => {
      if (startupSettled) return;
      startupSettled = true;
      rejectStartup?.(
        new Error("Workflow completed without an authorization handshake"),
      );
    },
    (error) => {
      if (!startupSettled) {
        startupSettled = true;
        rejectStartup?.(error);
        return;
      }
      wbLogger.warn("Tool-triggered workflow did not start", {
        buttonId: id,
        executionId,
        code:
          error instanceof WorkflowAuthorizationError
            ? error.code
            : error instanceof NativeExecutionError
              ? error.code
            : "WORKFLOW_EXECUTION_FAILED",
      });
    },
  );

  try {
    await startup;
  } catch (error) {
    if (error instanceof WorkflowAuthorizationError) {
      return {
        success: false,
        code: error.code,
        error: "Exact workflow approval is required before live execution",
        data: {
          status: "approval_required",
          snapshot: error.snapshot,
          missingCapabilities: error.missingCapabilities,
        },
      };
    }
    if (error instanceof NativeExecutionError) {
      return {
        success: false,
        code: error.code,
        error: "Native per-run authorization was not granted",
        data: {
          status: "native_authorization_denied",
          executionId,
        },
      };
    }
    return {
      success: false,
      code: "WORKFLOW_EXECUTION_FAILED",
      error: "Workflow execution could not start",
    };
  }

  return {
    success: true,
    data: {
      status: "triggered",
      executionId,
    },
  };
};

export const wbCreateButtonHandler: ToolHandler = async (
  args,
): Promise<ToolResult> => {
  const { name, description, collection, workflow, icon, color } = args as {
    name: string;
    description?: string;
    collection?: string;
    workflow: Record<string, unknown>;
    icon?: string;
    color?: string;
  };

  try {
    const store = new CoreDbButtonStore();
    const collections = await store.getCollections();
    const collectionId = collection ?? "default";
    let target = collections.find((c) => c.id === collectionId);
    if (!target) {
      target = {
        id: collectionId,
        name: collectionId,
        description: undefined,
        isSystem: false,
        workflows: [],
        buttons: [],
      };
    }

    const buttonId = crypto.randomUUID();

    const candidateWorkflow = {
      ...(workflow as Record<string, unknown>),
      id: String((workflow as { id?: string }).id ?? buttonId),
      name: String((workflow as { name?: string }).name ?? name),
    } as unknown as Workflow;
    const validation = validateWorkflow(candidateWorkflow);
    if (!validation.isValid) {
      const allErrors = [
        ...validation.workflowErrors,
        ...Object.values(validation.opErrors).flat(),
      ];
      return {
        success: false,
        error: `Invalid workflow: ${allErrors.join("; ")}`,
      };
    }

    const nextWorkflows = [...(target.workflows ?? [])];
    const existingIndex = nextWorkflows.findIndex(
      (w) => w.id === candidateWorkflow.id,
    );
    if (existingIndex >= 0) nextWorkflows[existingIndex] = candidateWorkflow;
    else nextWorkflows.push(candidateWorkflow);

    const newButton: Button = {
      id: buttonId,
      title: name,
      description,
      icon: icon ?? "default",
      workflow: { id: candidateWorkflow.id },
      collectionId,
      style: { color },
      context: { type: "global" },
      triggers: [],
      isEnabled: true,
    };

    target.workflows = nextWorkflows;
    target.buttons = [...(target.buttons ?? []), newButton];
    await store.saveCollection(target);

    return { success: true, data: newButton };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: message };
  }
};

export const wbUpdateButtonHandler: ToolHandler = async (
  args,
): Promise<ToolResult> => {
  const { id, name, description, workflow, icon, color } = args as {
    id: string;
    name?: string;
    description?: string;
    workflow?: Record<string, unknown>;
    icon?: string;
    color?: string;
  };

  try {
    const store = new CoreDbButtonStore();
    const collections = await store.getCollections();

    let updated: Button | null = null;

    for (const collection of collections) {
      const idx = (collection.buttons ?? []).findIndex((b) => b.id === id);
      if (idx !== -1) {
        const existing = (collection.buttons ?? [])[idx];
        if (!existing) {
          continue;
        }
        const next = {
          ...existing,
          title: name ?? existing.title,
          description: description ?? existing.description,
          icon: icon ?? existing.icon,
          style: {
            ...(existing.style ?? {}),
            color: color ?? existing.style?.color,
          },
          workflow: workflow
            ? {
              id: String(
                (workflow as { id?: string }).id ??
                existing.workflow?.id ??
                id,
              ),
            }
            : existing.workflow,
        };
        if (collection.buttons) {
          collection.buttons[idx] = next;
        }
        updated = next;
        await store.saveCollection(collection);
        break;
      }
    }

    if (!updated) {
      return { success: false, error: "Button not found" };
    }

    return { success: true, data: updated };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: message };
  }
};

export const wbDeleteButtonHandler: ToolHandler = async (
  args,
): Promise<ToolResult> => {
  const { id } = args as { id: string };

  try {
    const store = new CoreDbButtonStore();
    const collections = await store.getCollections();
    let changed = false;

    for (const collection of collections) {
      const before = collection.buttons ?? [];
      const after = before.filter((b) => b.id !== id);
      if (after.length !== before.length) {
        collection.buttons = after;
        await store.saveCollection(collection);
        changed = true;
      }
    }

    if (!changed) {
      return { success: false, error: "Button not found" };
    }

    return { success: true, data: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: message };
  }
};

export const wbListCollectionsHandler: ToolHandler =
  async (): Promise<ToolResult> => {
    try {
      const store = new CoreDbButtonStore();
      const collections = await store.getCollections();
      return { success: true, data: collections };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  };

export const wbGetWorkflowStatusHandler: ToolHandler = async (
  args,
): Promise<ToolResult> => {
  const { executionId } = args as { executionId: string };
  const local = await WorkflowService.getExecution(executionId);
  if (local) {
    return {
      success: true,
      data: {
        executionId,
        status: local.status,
        startedAt: local.startedAt,
        finishedAt: local.finishedAt,
        errorMessage: local.errorMessage,
      },
    };
  }

  const jobStatus = await getWorkflowJobStatus(executionId);
  if (jobStatus) {
    return {
      success: true,
      data: {
        executionId,
        status: jobStatus,
      },
    };
  }

  return { success: false, error: "Execution not found" };
};

export const wbStopWorkflowHandler: ToolHandler = async (
  args,
): Promise<ToolResult> => {
  const { executionId } = args as { executionId?: string };
  if (!executionId) return { success: false, error: "executionId required" };

  // This established tool remains scoped to persisted workflow executions.
  // The registry invalidates the exact native session before it records a
  // stop request; action-only sessions are intentionally not exposed here.
  const result = await requestExecutionCancellation(executionId, "workflow");
  return result.outcome === "accepted" || result.outcome === "already_requested"
    ? { success: true, data: result }
    : { success: false, error: result.outcome };
};

// wf_list and wf_run reuse the Workflow Buttons handlers
export const wfListHandler: ToolHandler = wbListButtonsHandler;
export const wfRunHandler: ToolHandler = wbTriggerButtonHandler;

// =============================================================================
// Registration
// =============================================================================

/**
 * Register all Workflow Buttons tools with the orchestrator
 */
export function registerWorkflowButtonsTools(): void {
  registerTool(wbListButtonsDefinition, wbListButtonsHandler);
  registerTool(wbGetButtonDefinition, wbGetButtonHandler);
  registerTool(wbTriggerButtonDefinition, wbTriggerButtonHandler);
  registerTool(wbCreateButtonDefinition, wbCreateButtonHandler);
  registerTool(wbUpdateButtonDefinition, wbUpdateButtonHandler);
  registerTool(wbDeleteButtonDefinition, wbDeleteButtonHandler);
  registerTool(wbListCollectionsDefinition, wbListCollectionsHandler);
  registerTool(wbGetWorkflowStatusDefinition, wbGetWorkflowStatusHandler);
  registerTool(wbStopWorkflowDefinition, wbStopWorkflowHandler);
  // high-level workflow aliases
  registerTool(wfListDefinition, wfListHandler);
  registerTool(wfRunDefinition, wfRunHandler);
}

/**
 * All tool definitions for documentation/schema generation
 */
export const workflowButtonsToolDefinitions = [
  wbListButtonsDefinition,
  wbGetButtonDefinition,
  wbTriggerButtonDefinition,
  wbCreateButtonDefinition,
  wbUpdateButtonDefinition,
  wbDeleteButtonDefinition,
  wbListCollectionsDefinition,
  wbGetWorkflowStatusDefinition,
  wbStopWorkflowDefinition,
  wfListDefinition,
  wfRunDefinition,
];
