import type {
  Button,
  ButtonAction,
  Workflow,
  WorkflowOp,
  Variable,
} from "../core";
import type { Capability } from "../engine/capabilities";
import { canonicalJson } from "./canonical-json";

export type AuthorizationSubjectType = "workflow" | "button-actions";

export interface LiveAuthorizationSnapshot {
  subjectType: AuthorizationSubjectType;
  subjectId: string;
  displayName: string;
  revisionHash: string;
  requiredCapabilities: Capability[];
}

export type Sha256Digest = (
  bytes: Uint8Array,
) => Promise<ArrayBuffer | ArrayBufferView>;

export class WorkflowRevisionError extends Error {
  constructor(
    readonly code:
      | "WORKFLOW_CRYPTO_UNAVAILABLE"
      | "WORKFLOW_REVISION_INVALID",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WorkflowRevisionError";
  }
}

function projectVariable(variable: Variable): Record<string, unknown> {
  return {
    id: variable.id,
    name: variable.name,
    type: variable.type,
    initialValue: variable.initialValue,
  };
}

function projectOperation(operation: WorkflowOp): Record<string, unknown> {
  return {
    id: operation.id,
    kind: operation.kind,
    inputs: operation.inputs,
    outputs: operation.outputs,
    next: operation.next,
    nextTrue: operation.nextTrue,
    nextFalse: operation.nextFalse,
    nextLoop: operation.nextLoop,
  };
}

function projectAction(action: ButtonAction): Record<string, unknown> {
  switch (action.type) {
    case "launch_app":
      return {
        type: action.type,
        path: action.path,
        args: action.args,
        workingDirectory: action.workingDirectory,
      };
    case "run_command":
      return {
        type: action.type,
        command: action.command,
        args: action.args,
        shell: action.shell,
      };
    case "focus_window":
      return {
        type: action.type,
        match: action.match,
        timeoutMs: action.timeoutMs,
      };
    case "keystrokes":
      return { type: action.type, sequence: action.sequence };
    case "mouse_move":
      return {
        type: action.type,
        x: action.x,
        y: action.y,
        relative: action.relative,
      };
    case "mouse_click":
      return {
        type: action.type,
        button: action.button,
        double: action.double,
      };
    case "delay":
      return { type: action.type, ms: action.ms };
    case "clipboard_set":
      return { type: action.type, text: action.text };
    case "clipboard_get":
      return { type: action.type, variableName: action.variableName };
    case "http_request":
      return {
        type: action.type,
        method: action.method,
        url: action.url,
        headers: action.headers,
        body: action.body,
        timeoutMs: action.timeoutMs,
      };
    case "window_snap":
      return {
        type: action.type,
        position: action.position,
        target: action.target,
      };
    case "window_resize":
      return {
        type: action.type,
        width: action.width,
        height: action.height,
        target: action.target,
      };
    case "click_region":
      return {
        type: action.type,
        relativeTo: action.relativeTo,
        x: action.x,
        y: action.y,
        target: action.target,
        button: action.button,
      };
  }
}

function projectExecutableHotkeys(button: Button): string[] {
  return [
    ...new Set(
      (button.triggers ?? [])
        .filter(
          (
            trigger,
          ): trigger is Extract<
            NonNullable<Button["triggers"]>[number],
            { type: "hotkey" }
          > => trigger.type === "hotkey",
        )
        .map((trigger) => trigger.hotkey.trim().toUpperCase())
        .filter(Boolean),
    ),
  ].sort();
}

export function createExecutableProjection(
  button: Button,
  workflow?: Workflow,
): Record<string, unknown> {
  const context = button.context ?? { type: "global" as const };
  const hotkeyTriggers = projectExecutableHotkeys(button);
  if (button.workflow) {
    if (!workflow || workflow.id !== button.workflow.id) {
      throw new WorkflowRevisionError(
        "WORKFLOW_REVISION_INVALID",
        `Workflow not found: ${button.workflow.id}`,
      );
    }
    return {
      projectionSchemaVersion: 1,
      subjectType: "workflow",
      workflowId: workflow.id,
      buttonContext: context,
      hotkeyTriggers,
      workflow: {
        variables: workflow.variables.map(projectVariable),
        operations: workflow.ops.map(projectOperation),
        entryOperationId: workflow.entryOpId,
      },
    };
  }

  return {
    projectionSchemaVersion: 1,
    subjectType: "button-actions",
    buttonId: button.id,
    buttonContext: context,
    hotkeyTriggers,
    actions: (button.actions ?? []).map(projectAction),
  };
}

async function defaultDigest(bytes: Uint8Array): Promise<ArrayBuffer> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new WorkflowRevisionError(
      "WORKFLOW_CRYPTO_UNAVAILABLE",
      "Web Crypto SHA-256 is unavailable",
    );
  }
  return subtle.digest("SHA-256", bytes as BufferSource);
}

function toHex(buffer: ArrayBuffer | ArrayBufferView): string {
  const bytes = ArrayBuffer.isView(buffer)
    ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : new Uint8Array(buffer);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export async function deriveExecutableRevision(
  button: Button,
  workflow: Workflow | undefined,
  options?: { digest?: Sha256Digest },
): Promise<
  Omit<LiveAuthorizationSnapshot, "requiredCapabilities">
> {
  try {
    const canonicalProjection = canonicalJson(
      createExecutableProjection(button, workflow),
    );
    const bytes = new TextEncoder().encode(canonicalProjection);
    const digest = await (options?.digest ?? defaultDigest)(bytes);
    const hex = toHex(digest);
    if (hex.length !== 64) {
      throw new WorkflowRevisionError(
        "WORKFLOW_REVISION_INVALID",
        "SHA-256 digest must contain exactly 32 bytes",
      );
    }
    return {
      subjectType: button.workflow ? "workflow" : "button-actions",
      subjectId: button.workflow?.id ?? button.id,
      displayName: workflow?.name ?? button.title,
      revisionHash: `wb1:${hex}`,
    };
  } catch (error) {
    if (error instanceof WorkflowRevisionError) throw error;
    throw new WorkflowRevisionError(
      "WORKFLOW_REVISION_INVALID",
      "Unable to derive the executable workflow revision",
      { cause: error },
    );
  }
}
