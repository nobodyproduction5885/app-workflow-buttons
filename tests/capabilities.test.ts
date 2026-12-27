import { describe, expect, it } from "vitest";
import type { Button, ButtonAction, Workflow, WorkflowOp } from "../src/lib/core";
import {
  deriveCapabilitiesForAction,
  deriveCapabilitiesForButton,
  deriveCapabilitiesForWorkflow,
  deriveCapabilitiesForWorkflowOp,
} from "../src/lib/engine/capabilities";

const actionCases: Array<[ButtonAction, string[]]> = [
  [{ type: "launch_app", path: "notepad.exe" }, ["process.launch"]],
  [{ type: "run_command", command: "tool.exe" }, ["process.execute"]],
  [
    { type: "run_command", command: "echo hello", shell: true },
    ["process.execute", "shell.execute"],
  ],
  [{ type: "focus_window", match: {} }, ["window.inspect", "window.control"]],
  [{ type: "keystrokes", sequence: "hello" }, ["keyboard.input"]],
  [{ type: "mouse_move", x: 1, y: 2 }, ["mouse.input"]],
  [
    { type: "mouse_move", x: 1, y: 2, relative: "window" },
    ["mouse.input", "window.inspect"],
  ],
  [{ type: "mouse_click", button: "left" }, ["mouse.input"]],
  [{ type: "delay", ms: 10 }, []],
  [{ type: "clipboard_set", text: "hello" }, ["clipboard.write"]],
  [{ type: "clipboard_get" }, ["clipboard.read"]],
  [
    { type: "http_request", method: "GET", url: "https://example.com" },
    ["http.request"],
  ],
  [{ type: "window_snap", position: "left" }, ["window.inspect", "window.control"]],
  [
    { type: "window_resize", width: 800, height: 600 },
    ["window.inspect", "window.control"],
  ],
  [
    { type: "click_region", relativeTo: "screen", x: 1, y: 2 },
    ["mouse.input"],
  ],
  [
    { type: "click_region", relativeTo: "window", x: 1, y: 2 },
    ["mouse.input", "window.inspect"],
  ],
];

describe("button action capability derivation", () => {
  it.each(actionCases)("derives $type", (action, expected) => {
    expect(deriveCapabilitiesForAction(action)).toEqual(expected);
  });

  it("rejects unknown actions", () => {
    expect(() =>
      deriveCapabilitiesForAction({ type: "mystery" } as never),
    ).toThrow("Unsupported action type: mystery");
  });

  it("fails closed for a legacy click-region action without relativeTo", () => {
    expect(
      deriveCapabilitiesForAction({
        type: "click_region",
        x: 1,
        y: 2,
      } as ButtonAction),
    ).toEqual(["mouse.input", "window.inspect"]);
  });
});

describe("workflow capability derivation", () => {
  it.each<[WorkflowOp, string[]]>([
    [{ id: "1", kind: "list" }, []],
    [{ id: "1", kind: "table" }, []],
    [{ id: "1", kind: "sort" }, []],
    [{ id: "1", kind: "by" }, []],
    [{ id: "1", kind: "filter" }, []],
    [{ id: "1", kind: "map" }, []],
    [{ id: "1", kind: "reduce" }, []],
    [{ id: "1", kind: "last" }, []],
    [{ id: "1", kind: "letter" }, []],
    [{ id: "1", kind: "column" }, []],
    [{ id: "1", kind: "if" }, []],
    [{ id: "1", kind: "loop" }, []],
    [{ id: "1", kind: "for_each" }, []],
    [{ id: "1", kind: "wait" }, []],
    [{ id: "1", kind: "break" }, []],
    [{ id: "1", kind: "continue" }, []],
    [{ id: "1", kind: "log" }, []],
    [{ id: "1", kind: "assign" }, []],
    [{ id: "1", kind: "noop" }, []],
    [{ id: "1", kind: "format_execution_id" }, []],
    [{ id: "1", kind: "assert_equal" }, []],
    [
      {
        id: "1",
        kind: "mouse_move",
        inputs: {
          to: {
            type: "literal",
            value: { x: 1, y: 2, relative: "screen" },
          },
        },
      },
      ["mouse.input"],
    ],
    [{ id: "1", kind: "mouse_click" }, ["mouse.input"]],
    [{ id: "1", kind: "key_sequence" }, ["keyboard.input"]],
    [
      {
        id: "1",
        kind: "key_chord",
        inputs: {
          chord: { type: "literal", value: "CTRL+C" },
        },
      },
      ["keyboard.input", "clipboard.write"],
    ],
    [{ id: "1", kind: "clipboard_get" }, ["clipboard.read"]],
    [{ id: "1", kind: "clipboard_set" }, ["clipboard.write"]],
    [{ id: "1", kind: "window_focus" }, ["window.inspect", "window.control"]],
    [{ id: "1", kind: "window_snap" }, ["window.inspect", "window.control"]],
    [{ id: "1", kind: "window_resize" }, ["window.inspect", "window.control"]],
    [{ id: "1", kind: "assert_bound_target" }, ["window.inspect"]],
    [{ id: "1", kind: "launch_app" }, ["process.launch"]],
    [
      { id: "1", kind: "launch_window_target" },
      ["window.inspect", "window.control", "process.launch"],
    ],
    [{ id: "1", kind: "run_command" }, ["process.execute"]],
    [{ id: "1", kind: "http_request" }, ["http.request"]],
    [{ id: "1", kind: "file_read" }, ["file.read"]],
    [{ id: "1", kind: "file_write" }, ["file.write"]],
    [{ id: "1", kind: "kb_search" }, ["knowledge.read"]],
    [{ id: "1", kind: "kb_get_doc" }, ["knowledge.read"]],
    [{ id: "1", kind: "capture_snip" }, ["screen.capture"]],
    [
      { id: "1", kind: "find_image" },
      [
        "screen.capture",
        "image.match",
        "process.execute",
        "file.read",
        "http.request",
      ],
    ],
    [
      { id: "1", kind: "find_image_in_file" },
      ["image.match", "process.execute", "file.read"],
    ],
    [
      { id: "1", kind: "vision_click" },
      [
        "mouse.input",
        "screen.capture",
        "image.match",
        "process.execute",
        "file.read",
        "http.request",
      ],
    ],
    [
      { id: "1", kind: "move_mouse_to_icon" },
      [
        "mouse.input",
        "screen.capture",
        "image.match",
        "process.execute",
        "file.read",
        "http.request",
      ],
    ],
    [{ id: "1", kind: "browser_open" }, ["browser.control"]],
    [{ id: "1", kind: "browser_click" }, ["browser.control"]],
    [{ id: "1", kind: "browser_type" }, ["browser.control"]],
    [{ id: "1", kind: "pv_prompt_get" }, ["http.request"]],
    [{ id: "1", kind: "pv_prompt_render" }, ["http.request"]],
    [{ id: "1", kind: "pv_execute_prompt" }, ["http.request"]],
  ])("derives $kind operation", (op, expected) => {
    expect(deriveCapabilitiesForWorkflowOp(op)).toEqual(expected);
  });

  it("requires process and shell capabilities for a shell command", () => {
    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "shell",
        kind: "run_command",
        inputs: { shell: { type: "literal", value: true } },
      }),
    ).toEqual(["process.execute", "shell.execute"]);
  });

  it("requires window inspection unless mouse movement is provably screen-relative", () => {
    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "variable-move",
        kind: "mouse_move",
        inputs: { to: { type: "var", varId: "position" } },
      }),
    ).toEqual(["mouse.input", "window.inspect"]);
    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "window-move",
        kind: "mouse_move",
        inputs: {
          to: {
            type: "literal",
            value: { x: 1, y: 2, relative: "window" },
          },
        },
      }),
    ).toEqual(["mouse.input", "window.inspect"]);
  });

  it("requires file read unless an image target is provably an inline snip", () => {
    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "inline-image",
        kind: "find_image",
        inputs: {
          target: {
            type: "literal",
            value: { kind: "snip", data: "inline-image-data" },
          },
        },
      }),
    ).toEqual([
      "screen.capture",
      "image.match",
      "process.execute",
      "http.request",
    ]);
    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "file-image",
        kind: "find_image",
        inputs: {
          target: {
            type: "literal",
            value: { kind: "file", path: "private.png" },
          },
        },
      }),
    ).toEqual([
      "screen.capture",
      "image.match",
      "process.execute",
      "file.read",
      "http.request",
    ]);
    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "dynamic-image",
        kind: "vision_click",
        inputs: { target: { type: "var", varId: "image" } },
      }),
    ).toEqual([
      "mouse.input",
      "screen.capture",
      "image.match",
      "process.execute",
      "file.read",
      "http.request",
    ]);
  });

  it("requires window inspection when an operation reads runtime context", () => {
    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "context",
        kind: "assign",
        inputs: {
          value: { type: "context", path: "activeWindow.title" },
        },
      }),
    ).toEqual(["window.inspect"]);

    expect(
      deriveCapabilitiesForWorkflowOp({
        id: "context-and-click",
        kind: "mouse_click",
        inputs: {
          target: { type: "context", path: "activeWindow.bounds" },
        },
      }),
    ).toEqual(["mouse.input", "window.inspect"]);
  });

  it("deduplicates capabilities in canonical order", () => {
    const workflow: Workflow = {
      id: "workflow",
      name: "Workflow",
      variables: [],
      entryOpId: "http",
      ops: [
        { id: "http", kind: "http_request" },
        { id: "keys", kind: "key_sequence" },
        { id: "http-again", kind: "http_request" },
        { id: "image", kind: "vision_click" },
      ],
    };
    expect(deriveCapabilitiesForWorkflow(workflow)).toEqual([
      "keyboard.input",
      "mouse.input",
      "screen.capture",
      "image.match",
      "process.execute",
      "file.read",
      "http.request",
    ]);
  });

  it("rejects unknown operations", () => {
    expect(() =>
      deriveCapabilitiesForWorkflowOp({ id: "1", kind: "mystery" }),
    ).toThrow("Unsupported workflow operation: mystery");
  });

  it("uses workflow capabilities instead of dormant linear actions", () => {
    const workflow: Workflow = {
      id: "workflow",
      name: "Workflow",
      variables: [],
      entryOpId: "read",
      ops: [{ id: "read", kind: "clipboard_get" }],
    };
    const button = {
      id: "button",
      title: "Button",
      icon: "default",
      triggers: [{ type: "hotkey", hotkey: "Ctrl+Alt+B" }],
      context: { type: "global" },
      isEnabled: true,
      workflow: { id: workflow.id },
      actions: [{ type: "clipboard_set", text: "hello" }],
    } as Button;

    expect(deriveCapabilitiesForButton(button, workflow)).toEqual([
      "clipboard.read",
      "hotkey.global",
    ]);
  });

  it("derives linear action capabilities when no workflow is referenced", () => {
    const button = {
      id: "button",
      title: "Button",
      icon: "default",
      actions: [{ type: "clipboard_set", text: "hello" }],
    } as Button;

    expect(deriveCapabilitiesForButton(button)).toEqual(["clipboard.write"]);
  });

  it("requires window inspection for non-global button context", () => {
    const globalButton = {
      id: "global",
      title: "Global",
      icon: "default",
      context: { type: "global" },
      actions: [{ type: "delay", ms: 1 }],
    } as Button;
    const appButton = {
      ...globalButton,
      id: "app",
      context: { type: "app", match: { processName: "safe.exe" } },
    } as Button;
    const windowButton = {
      ...globalButton,
      id: "window",
      context: { type: "window", match: { titleContains: "Safe" } },
    } as Button;

    expect(deriveCapabilitiesForButton(globalButton)).toEqual([]);
    expect(deriveCapabilitiesForButton(appButton)).toEqual(["window.inspect"]);
    expect(deriveCapabilitiesForButton(windowButton)).toEqual([
      "window.inspect",
    ]);
  });

  it("fails closed when a referenced workflow is unavailable", () => {
    expect(() =>
      deriveCapabilitiesForButton({
        id: "button",
        title: "Missing workflow",
        icon: "default",
        workflow: { id: "missing" },
      } as Button),
    ).toThrow("Workflow not found: missing");
  });
});
