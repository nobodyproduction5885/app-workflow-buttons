import type { Button, ButtonAction, Workflow, WorkflowOp } from "../core";

export const CAPABILITIES = [
  "keyboard.input",
  "mouse.input",
  "clipboard.read",
  "clipboard.write",
  "screen.capture",
  "image.match",
  "window.inspect",
  "window.control",
  "process.launch",
  "process.execute",
  "shell.execute",
  "file.read",
  "file.write",
  "knowledge.read",
  "http.request",
  "browser.control",
  "secrets.read",
  "hotkey.global",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

const CAPABILITY_ORDER = new Map<Capability, number>(
  CAPABILITIES.map((capability, index) => [capability, index]),
);

export function canonicalizeCapabilities(
  capabilities: Iterable<Capability>,
): Capability[] {
  return [...new Set(capabilities)].sort(
    (left, right) =>
      (CAPABILITY_ORDER.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (CAPABILITY_ORDER.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
}

function literalBoolean(op: WorkflowOp, name: string): boolean {
  const ref = op.inputs?.[name];
  return ref?.type === "literal" && ref.value === true;
}

export function deriveCapabilitiesForAction(
  action: ButtonAction,
): Capability[] {
  switch (action.type) {
    case "launch_app":
      return ["process.launch"];
    case "run_command":
      return action.shell
        ? ["process.execute", "shell.execute"]
        : ["process.execute"];
    case "focus_window":
    case "window_snap":
    case "window_resize":
      return ["window.inspect", "window.control"];
    case "keystrokes":
      return ["keyboard.input"];
    case "mouse_move":
      return action.relative === "window"
        ? ["mouse.input", "window.inspect"]
        : ["mouse.input"];
    case "mouse_click":
      return ["mouse.input"];
    case "delay":
      return [];
    case "clipboard_set":
      return ["clipboard.write"];
    case "clipboard_get":
      return ["clipboard.read"];
    case "http_request":
      return ["http.request"];
    case "click_region":
      return action.target
        ? ["mouse.input", "window.inspect", "window.control"]
        : action.relativeTo === "screen"
          ? ["mouse.input"]
          : ["mouse.input", "window.inspect"];
    default:
      throw new Error(
        `Unsupported action type: ${(action as { type?: unknown }).type ?? "unknown"}`,
      );
  }
}

const DATA_ONLY_OPS = new Set([
  "list",
  "table",
  "sort",
  "by",
  "filter",
  "map",
  "reduce",
  "last",
  "letter",
  "column",
  "if",
  "loop",
  "for_each",
  "wait",
  "format_execution_id",
  "assert_equal",
  "break",
  "continue",
  "log",
  "assign",
  "noop",
]);

function mouseMoveMayInspectWindow(op: WorkflowOp): boolean {
  const target = op.inputs?.["to"];
  if (target?.type !== "literal") return true;
  return (
    typeof target.value === "object" &&
    target.value !== null &&
    "relative" in target.value &&
    target.value.relative === "window"
  );
}

function imageTargetMayReadFile(op: WorkflowOp): boolean {
  const target = op.inputs?.["target"];
  if (target?.type !== "literal") return true;
  return !(
    typeof target.value === "object" &&
    target.value !== null &&
    "kind" in target.value &&
    target.value.kind === "snip"
  );
}

export function deriveCapabilitiesForWorkflowOp(
  op: WorkflowOp,
): Capability[] {
  let capabilities: Capability[];

  if (DATA_ONLY_OPS.has(op.kind)) {
    capabilities = [];
  } else {
    switch (op.kind) {
      case "mouse_move":
        capabilities = mouseMoveMayInspectWindow(op)
          ? ["mouse.input", "window.inspect"]
          : ["mouse.input"];
        break;
      case "mouse_click":
        capabilities = ["mouse.input"];
        break;
      case "key_sequence":
        capabilities = ["keyboard.input"];
        break;
      case "key_chord": {
        capabilities = ["keyboard.input"];
        const chord = op.inputs?.["chord"];
        if (
          chord?.type !== "literal" ||
          String(chord.value).trim().toUpperCase() === "CTRL+C"
        ) {
          capabilities.push("clipboard.write");
        }
        break;
      }
      case "window_focus":
      case "window_snap":
      case "window_resize":
        capabilities = ["window.inspect", "window.control"];
        break;
      case "assert_bound_target":
        capabilities = ["window.inspect"];
        break;
      case "launch_app":
        capabilities = ["process.launch"];
        break;
      case "launch_window_target":
        capabilities = [
          "window.inspect",
          "window.control",
          "process.launch",
        ];
        break;
      case "run_command":
        capabilities = literalBoolean(op, "shell")
          ? ["process.execute", "shell.execute"]
          : ["process.execute"];
        break;
      case "http_request":
      case "pv_prompt_get":
      case "pv_prompt_render":
      case "pv_execute_prompt":
        capabilities = ["http.request"];
        break;
      case "clipboard_get":
        capabilities = ["clipboard.read"];
        break;
      case "clipboard_set":
        capabilities = ["clipboard.write"];
        break;
      case "file_read":
        capabilities = ["file.read"];
        break;
      case "file_write":
        capabilities = ["file.write"];
        break;
      case "kb_search":
      case "kb_get_doc":
        capabilities = ["knowledge.read"];
        break;
      case "browser_open":
      case "browser_click":
      case "browser_type":
        capabilities = ["browser.control"];
        break;
      case "capture_snip":
        capabilities = ["screen.capture"];
        break;
      case "find_image":
        capabilities = [
          "screen.capture",
          "image.match",
          "process.execute",
          "http.request",
        ];
        if (imageTargetMayReadFile(op)) capabilities.push("file.read");
        break;
      case "find_image_in_file":
        capabilities = ["image.match", "process.execute", "file.read"];
        break;
      case "vision_click":
      case "move_mouse_to_icon":
        capabilities = [
          "mouse.input",
          "screen.capture",
          "image.match",
          "process.execute",
          "http.request",
        ];
        if (imageTargetMayReadFile(op)) capabilities.push("file.read");
        break;
      default:
        throw new Error(`Unsupported workflow operation: ${op.kind}`);
    }
  }

  if (
    Object.values(op.inputs ?? {}).some((input) => input.type === "context")
  ) {
    capabilities.push("window.inspect");
  }

  return canonicalizeCapabilities(capabilities);
}

export function deriveCapabilitiesForWorkflow(
  workflow: Workflow,
): Capability[] {
  return canonicalizeCapabilities(
    workflow.ops.flatMap((op) => deriveCapabilitiesForWorkflowOp(op)),
  );
}

export function deriveCapabilitiesForButton(
  button: Button,
  workflow?: Workflow,
): Capability[] {
  const capabilities: Capability[] = [];

  // The runtime executes a referenced workflow instead of the linear action list.
  // Capability derivation must follow the same precedence so permissions describe
  // only operations that can actually run.
  if (button.workflow) {
    if (!workflow || workflow.id !== button.workflow.id) {
      throw new Error(`Workflow not found: ${button.workflow.id}`);
    }
    capabilities.push(...deriveCapabilitiesForWorkflow(workflow));
  } else {
    for (const action of button.actions ?? []) {
      capabilities.push(...deriveCapabilitiesForAction(action));
    }
  }

  if ((button.triggers ?? []).some((trigger) => trigger.type === "hotkey")) {
    capabilities.push("hotkey.global");
  }
  if ((button.context?.type ?? "global") !== "global") {
    capabilities.push("window.inspect");
  }
  return canonicalizeCapabilities(capabilities);
}
