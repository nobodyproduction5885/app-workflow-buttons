export type VariableId = string;
export type OpId = string;

export type ValueType =
  | "any"
  | "string"
  | "number"
  | "boolean"
  | "list"
  | "table"
  | "mouse_position"
  | "image_snip"
  | "image_icon"
  | "screen_region"
  | "key_sequence"
  | "file_path"
  | "file_content";

export type ValueRef =
  | { type: "literal"; value: unknown }
  | { type: "var"; varId: VariableId }
  | { type: "context"; path: string };

export interface Variable {
  id: VariableId;
  name: string;
  type: ValueType;
  initialValue?: unknown;
}

export type OpKind =
  | "list"
  | "table"
  | "sort"
  | "by"
  | "filter"
  | "map"
  | "reduce"
  | "last"
  | "letter"
  | "column"
  | "if"
  | "loop"
  | "for_each"
  | "wait"
  | "break"
  | "continue"
  | "mouse_move"
  | "mouse_click"
  | "key_sequence"
  | "key_chord"
  | "window_focus"
  | "assert_bound_target"
  | "launch_window_target"
  | "window_snap"
  | "window_resize"
  | "http_request"
  | "clipboard_get"
  | "clipboard_set"
  | "launch_app"
  | "run_command"
  | "file_read"
  | "file_write"
  | "browser_open"
  | "browser_click"
  | "browser_type"
  | "capture_snip"
  | "find_image"
  | "find_image_in_file"
  | "vision_click"
  | "move_mouse_to_icon"
  | "log"
  | "format_execution_id"
  | "assert_equal"
  | "assign"
  | "noop"
  | string;

export interface WorkflowOp {
  id: OpId;
  kind: OpKind;
  label?: string;
  inputs?: Record<string, ValueRef>;
  outputs?: Record<string, VariableId>;
  next?: OpId | null;
  nextTrue?: OpId | null;
  nextFalse?: OpId | null;
  nextLoop?: OpId | null;
}

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  projectTagId?: string | null;
  variables: Variable[];
  ops: WorkflowOp[];
  entryOpId: OpId;
  layout?: Record<OpId, { x: number; y: number; layer?: string }>;
}
