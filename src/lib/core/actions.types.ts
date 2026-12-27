// Split out to avoid circular imports when needed
export type ButtonActionType =
  | "launch_app"
  | "run_command"
  | "focus_window"
  | "keystrokes"
  | "mouse_move"
  | "mouse_click"
  | "delay"
  | "clipboard_set"
  | "clipboard_get"
  | "http_request"
  | "window_snap"
  | "window_resize"
  | "click_region";
