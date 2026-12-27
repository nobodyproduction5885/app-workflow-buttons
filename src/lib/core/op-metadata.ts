import type { OpKind, ValueType } from "./workflow";

export interface OpParamDef {
  name: string;
  type: ValueType | ValueType[];
  required?: boolean;
}

export interface OpOutputDef {
  name: string;
  type: ValueType;
}

export interface OpMetadata {
  kind: OpKind;
  category: "data" | "control" | "ui" | "image" | "util";
  label: string;
  description?: string;
  inputs?: OpParamDef[];
  outputs?: OpOutputDef[];
}

export const OP_METADATA: OpMetadata[] = [
  {
    kind: "file_read",
    category: "data",
    label: "Read File",
    description: "Read a file from disk into a string.",
    inputs: [
      { name: "path", type: "file_path", required: true },
      { name: "encoding", type: "string", required: false },
    ],
    outputs: [{ name: "contents", type: "file_content" }],
  },
  {
    kind: "file_write",
    category: "data",
    label: "Write File",
    description: "Write string content to a file path.",
    inputs: [
      { name: "path", type: "file_path", required: true },
      { name: "contents", type: ["string", "file_content"], required: true },
      { name: "encoding", type: "string", required: false },
    ],
    outputs: [{ name: "path", type: "file_path" }],
  },
  {
    kind: "sort",
    category: "data",
    label: "Sort",
    description: "Sort a list or table, optionally by a key function.",
    inputs: [
      { name: "target", type: ["list", "table"], required: true },
      { name: "keyFn", type: "any", required: false },
    ],
    outputs: [{ name: "result", type: "list" }],
  },
  {
    kind: "list",
    category: "data",
    label: "List",
    description: "Create or interpret a list value.",
    outputs: [{ name: "list", type: "list" }],
  },
  {
    kind: "mouse_move",
    category: "ui",
    label: "Mouse Move",
    description: "Move the mouse to a position.",
    inputs: [{ name: "to", type: "mouse_position", required: true }],
  },
  {
    kind: "mouse_click",
    category: "ui",
    label: "Mouse Click",
    description: "Click the mouse.",
    inputs: [{ name: "button", type: "string", required: false }],
  },
  {
    kind: "key_sequence",
    category: "ui",
    label: "Key Sequence",
    description: "Send a sequence of key presses.",
    inputs: [{ name: "sequence", type: "key_sequence", required: true }],
  },
  {
    kind: "key_chord",
    category: "ui",
    label: "Key Chord",
    description:
      "Send one explicitly supported keyboard chord to the bound foreground target.",
    inputs: [{ name: "chord", type: "key_sequence", required: true }],
  },
  {
    kind: "window_focus",
    category: "ui",
    label: "Window Focus",
    description: "Focus a window by match criteria.",
    inputs: [{ name: "match", type: "any", required: false }],
  },
  {
    kind: "window_snap",
    category: "ui",
    label: "Window Snap",
    description: "Snap a window to an edge or quadrant.",
    inputs: [
      { name: "match", type: "any", required: false },
      { name: "position", type: "string", required: true },
    ],
  },
  {
    kind: "window_resize",
    category: "ui",
    label: "Window Resize",
    description: "Resize a window to width/height.",
    inputs: [
      { name: "match", type: "any", required: false },
      { name: "width", type: "number", required: true },
      { name: "height", type: "number", required: true },
    ],
  },
  {
    kind: "launch_app",
    category: "ui",
    label: "Launch App",
    description: "Launch a native application.",
    inputs: [
      { name: "path", type: "file_path", required: true },
      { name: "args", type: "any", required: false },
      { name: "cwd", type: "file_path", required: false },
    ],
  },
  {
    kind: "launch_window_target",
    category: "ui",
    label: "Launch and Bind Window",
    description:
      "Launch an allowlisted application, resolve exactly one newly created matching window, focus it, and bind it to the native session. Acceptance-only callers may require the direct child to terminate when its session ends.",
    inputs: [
      { name: "path", type: "file_path", required: true },
      { name: "args", type: "any", required: false },
      { name: "match", type: "any", required: true },
      { name: "timeoutMs", type: "number", required: true },
      { name: "terminateOnSessionEnd", type: "boolean", required: false },
    ],
    outputs: [{ name: "processId", type: "number" }],
  },
  {
    kind: "assert_bound_target",
    category: "ui",
    label: "Assert Bound Target",
    description:
      "Verify that the native session remains bound to its exact foreground target without reading target metadata or sending input.",
  },
  {
    kind: "run_command",
    category: "ui",
    label: "Run Command",
    description: "Execute a shell command.",
    inputs: [
      { name: "command", type: "string", required: true },
      { name: "args", type: "any", required: false },
    ],
  },
  {
    kind: "http_request",
    category: "util",
    label: "HTTP Request",
    description: "Send an HTTP request and return status/body.",
    inputs: [
      { name: "method", type: "string", required: true },
      { name: "url", type: "string", required: true },
      { name: "headers", type: "any", required: false },
      { name: "body", type: "any", required: false },
      { name: "timeoutMs", type: "number", required: false },
    ],
    outputs: [{ name: "response", type: "any" }],
  },
  {
    kind: "clipboard_get",
    category: "util",
    label: "Clipboard Get",
    description: "Read text from the clipboard.",
    outputs: [{ name: "text", type: "string" }],
  },
  {
    kind: "clipboard_set",
    category: "util",
    label: "Clipboard Set",
    description: "Write text to the clipboard.",
    inputs: [{ name: "text", type: "string", required: true }],
  },
  {
    kind: "browser_open",
    category: "ui",
    label: "Browser Open",
    description: "Open a URL in the default browser.",
    inputs: [{ name: "url", type: "string", required: true }],
  },
  {
    kind: "browser_click",
    category: "ui",
    label: "Browser Click",
    description: "Click a DOM element via selector.",
    inputs: [{ name: "selector", type: "string", required: true }],
  },
  {
    kind: "browser_type",
    category: "ui",
    label: "Browser Type",
    description: "Type text into a DOM element via selector.",
    inputs: [
      { name: "selector", type: "string", required: true },
      { name: "text", type: "string", required: true },
    ],
  },
  {
    kind: "capture_snip",
    category: "image",
    label: "Capture Snip",
    description: "Capture a screen region as an image snippet.",
    outputs: [{ name: "snip", type: "image_snip" }],
  },
  {
    kind: "find_image",
    category: "image",
    label: "Find Image",
    description: "Locate an image snippet on screen.",
    inputs: [
      { name: "target", type: "image_snip", required: true },
      { name: "region", type: "any", required: false },
      { name: "threshold", type: "number", required: false },
    ],
    outputs: [{ name: "position", type: "mouse_position" }],
  },
  {
    kind: "find_image_in_file",
    category: "image",
    label: "Find Image in File",
    description:
      "Match a repository-owned target image against a repository-owned scene without capturing the desktop.",
    inputs: [
      { name: "targetPath", type: "file_path", required: true },
      { name: "scenePath", type: "file_path", required: true },
      { name: "threshold", type: "number", required: true },
      { name: "timeoutMs", type: "number", required: true },
    ],
    outputs: [
      { name: "position", type: "mouse_position" },
      { name: "confidence", type: "number" },
      { name: "targetWidth", type: "number" },
      { name: "targetHeight", type: "number" },
      { name: "sceneWidth", type: "number" },
      { name: "sceneHeight", type: "number" },
    ],
  },
  {
    kind: "vision_click",
    category: "image",
    label: "Vision Click",
    description: "Find an image then click it (hardware replicator adapter)",
    inputs: [
      { name: "target", type: "image_snip", required: true },
      { name: "button", type: "string", required: false },
      { name: "region", type: "any", required: false },
      { name: "threshold", type: "number", required: false },
    ],
    outputs: [{ name: "position", type: "mouse_position" }],
  },
  {
    kind: "if",
    category: "control",
    label: "If",
    description: "Conditional branch.",
    inputs: [{ name: "condition", type: "boolean", required: true }],
  },
  {
    kind: "for_each",
    category: "control",
    label: "For Each",
    description: "Loop over items in a list.",
    inputs: [{ name: "list", type: "list", required: true }],
  },
  {
    kind: "log",
    category: "util",
    label: "Log",
    description: "Log a value for debugging.",
    inputs: [{ name: "value", type: "any", required: false }],
  },
  {
    kind: "format_execution_id",
    category: "data",
    label: "Format Execution ID",
    description:
      "Prefix the current execution ID without exposing grant or session identifiers.",
    inputs: [{ name: "prefix", type: "string", required: true }],
    outputs: [{ name: "text", type: "string" }],
  },
  {
    kind: "assert_equal",
    category: "control",
    label: "Assert Exact Equality",
    description:
      "Require exact type-sensitive equality and report only comparison metadata.",
    inputs: [
      { name: "expected", type: "any", required: true },
      { name: "actual", type: "any", required: true },
    ],
    outputs: [
      { name: "equal", type: "boolean" },
      { name: "expectedLength", type: "number" },
      { name: "actualLength", type: "number" },
    ],
  },
  {
    kind: "kb_search",
    category: "data",
    label: "KB Search",
    description: "Search Knowledge Base documents (Core DB full-text search).",
    inputs: [
      { name: "query", type: "string", required: true },
      { name: "projectTagId", type: "string", required: false },
      { name: "limit", type: "number", required: false },
    ],
    outputs: [{ name: "results", type: "table" }],
  },
  {
    kind: "kb_get_doc",
    category: "data",
    label: "KB Get Doc",
    description:
      "Fetch a Knowledge Base document by id and return its content.",
    inputs: [{ name: "docId", type: "string", required: true }],
    outputs: [
      { name: "title", type: "string" },
      { name: "content", type: "string" },
    ],
  },
  {
    kind: "pv_prompt_get",
    category: "data",
    label: "PV Get Prompt",
    description:
      "Fetch a Prompt Vault prompt by id and return its latest body.",
    inputs: [
      { name: "promptId", type: "string", required: true },
      { name: "baseUrl", type: "string", required: false },
    ],
    outputs: [
      { name: "body", type: "string" },
      { name: "prompt", type: "any" },
    ],
  },
  {
    kind: "pv_prompt_render",
    category: "data",
    label: "PV Render Prompt",
    description:
      "Fetch a Prompt Vault prompt by id, then render {{placeholders}} using a vars object.",
    inputs: [
      { name: "promptId", type: "string", required: true },
      { name: "vars", type: "any", required: false },
      { name: "baseUrl", type: "string", required: false },
    ],
    outputs: [
      { name: "text", type: "string" },
      { name: "body", type: "string" },
    ],
  },
  {
    kind: "pv_execute_prompt",
    category: "data",
    label: "PV Execute Prompt",
    description:
      "Execute a Prompt Vault prompt with a vars object and return its rendered result.",
    inputs: [
      { name: "promptId", type: "string", required: true },
      { name: "vars", type: "any", required: false },
      { name: "baseUrl", type: "string", required: false },
    ],
    outputs: [{ name: "rendered", type: "string" }],
  },
];
