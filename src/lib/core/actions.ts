import type { ButtonActionType } from "./actions.types";

export interface BaseAction {
  id?: string;
  label?: string;
  type: ButtonActionType;
}

export interface LaunchAppAction extends BaseAction {
  type: "launch_app";
  path: string;
  args?: string[];
  workingDirectory?: string;
}

export interface RunCommandAction extends BaseAction {
  type: "run_command";
  command: string;
  args?: string[];
  shell?: boolean;
}

export interface FocusWindowAction extends BaseAction {
  type: "focus_window";
  match: {
    processName?: string;
    titleContains?: string;
    classNameContains?: string;
  };
  timeoutMs?: number;
}

export interface KeystrokesAction extends BaseAction {
  type: "keystrokes";
  sequence: string;
}

export interface MouseMoveAction extends BaseAction {
  type: "mouse_move";
  x: number;
  y: number;
  relative?: "screen" | "window";
}

export interface MouseClickAction extends BaseAction {
  type: "mouse_click";
  button: "left" | "right" | "middle";
  double?: boolean;
}

export interface DelayAction extends BaseAction {
  type: "delay";
  ms: number;
}

export interface ClipboardSetAction extends BaseAction {
  type: "clipboard_set";
  text: string;
}

export interface ClipboardGetAction extends BaseAction {
  type: "clipboard_get";
  variableName?: string;
}

export interface HttpRequestAction extends BaseAction {
  type: "http_request";
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export interface WindowSnapAction extends BaseAction {
  type: "window_snap";
  position: "left" | "right" | "top" | "bottom" | "maximize" | "center";
  target?: {
    processName?: string;
    titleContains?: string;
  };
}

export interface WindowResizeAction extends BaseAction {
  type: "window_resize";
  width: number;
  height: number;
  target?: {
    processName?: string;
    titleContains?: string;
  };
}

export interface ClickRegionAction extends BaseAction {
  type: "click_region";
  relativeTo: "screen" | "window";
  x: number;
  y: number;
  target?: {
    processName?: string;
    titleContains?: string;
  };
  button?: "left" | "right" | "middle";
}

export type ButtonAction =
  | LaunchAppAction
  | RunCommandAction
  | FocusWindowAction
  | KeystrokesAction
  | MouseMoveAction
  | MouseClickAction
  | DelayAction
  | ClipboardSetAction
  | ClipboardGetAction
  | HttpRequestAction
  | WindowSnapAction
  | WindowResizeAction
  | ClickRegionAction;
