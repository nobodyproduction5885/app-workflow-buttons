import type { Button, ButtonCollection } from "../core";
import type { ExecutionModeOptions } from "./execution-mode";
import type {
  ExecutionPreflightMode,
  ExecutionPreflightResult,
} from "./preflight";
import type {
  LiveAuthorizationResult,
  LiveAuthorizationSnapshot,
  WorkflowCapabilityGrant,
} from "../security";
import type {
  NativeExecutionAuthorization,
  NativeSessionAPI,
  NativeTriggerSource,
} from "../security/native-execution-session";

export interface RuntimeAppContext {
  processName: string;
  processPath?: string;
  windowTitle?: string;
  windowClassName?: string;
  executionId?: string;
}

export interface ExecutionOptions extends ExecutionModeOptions {
  /** Optional shared execution identity (Job Monitor job id). */
  executionId?: string;
  /** Identifies the attended surface shown in the Rust-owned consent prompt. */
  triggerSource?: NativeTriggerSource;
  /**
   * Binds a prechecked UI/tool/hotkey selection to the exact revision and
   * capability set that the caller reviewed.
   */
  expectedAuthorizationSnapshot?: LiveAuthorizationSnapshot;
  /** Exact grant selected by a Rust-owned trigger resolver. */
  expectedGrantId?: string;
  /**
   * Internal startup handshake used by non-UI callers. It fires only after the
   * final immutable authorization snapshot has been approved and before the
   * first live side effect.
   */
  onLiveAuthorized?: (
    snapshot: LiveAuthorizationSnapshot,
    grant: WorkflowCapabilityGrant,
  ) => void;
  timeoutMs?: number;
  /** Hard cap on total executed ops for safety. */
  maxSteps?: number;
  /** How often long waits should poll for cancellation. */
  cancelPollMs?: number;
  /** Preferred: Hub project context tag id (stringified). */
  projectTagId?: string | null;
  /** Back-compat alias (treated as projectTagId). */
  projectSlug?: string | null;
}

// Platform APIs

export interface KeyboardAPI {
  sendKeystrokes(sequence: string): Promise<void>;
  sendKeyChord?(chord: string): Promise<void>;
}

export interface MouseAPI {
  move(x: number, y: number, relative: "screen" | "window"): Promise<void>;
  click(
    button: "left" | "right" | "middle",
    options?: { double?: boolean },
  ): Promise<void>;
}

export interface FileSystemAPI {
  readFile(path: string, encoding?: string): Promise<string>;
  writeFile(path: string, contents: string, encoding?: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  listDir(path: string): Promise<string[]>;
}

export interface BrowserAutomationAPI {
  open(url: string): Promise<void>;
  click(selector: string): Promise<void>;
  type(selector: string, text: string): Promise<void>;
  screenshot?(options?: {
    selector?: string;
    path?: string;
  }): Promise<string | undefined>;
}

export interface ImageAPI {
  findTemplate(
    target: { kind: "snip"; data: string } | { kind: "file"; path: string },
    options?: {
      region?: { x: number; y: number; width: number; height: number };
      threshold?: number;
    },
  ): Promise<{ x: number; y: number; confidence?: number } | null>;
  findTemplateInFiles?(
    targetPath: string,
    scenePath: string,
    options?: {
      threshold?: number;
      timeoutMs?: number;
    },
  ): Promise<{
    status: "ok" | "not_found";
    position?: { x: number; y: number; confidence?: number };
    targetWidth?: number;
    targetHeight?: number;
    sceneWidth?: number;
    sceneHeight?: number;
  }>;
}

export interface ScreenAPI {
  capture(region?: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): Promise<string>;
}

export interface WindowMatchCriteria {
  processName?: string;
  titleContains?: string;
  classNameContains?: string;
}

export interface WindowAPI {
  focusWindow(match: WindowMatchCriteria, timeoutMs?: number): Promise<void>;
  snapWindow(
    match: WindowMatchCriteria | undefined,
    position: "left" | "right" | "top" | "bottom" | "maximize" | "center",
  ): Promise<void>;
  resizeWindow(
    match: WindowMatchCriteria | undefined,
    width: number,
    height: number,
  ): Promise<void>;
  getActiveWindowContext(): Promise<RuntimeAppContext>;
  /**
   * Non-mutating native assertion that the current foreground window is the
   * exact target already bound to this execution session. It deliberately
   * returns no target metadata.
   */
  assertBoundTarget?(): Promise<void>;
}

export interface ProcessAPI {
  launchApp(
    path: string,
    args?: string[],
    workingDirectory?: string,
  ): Promise<void>;
  launchWindowTarget?(
    path: string,
    args: string[] | undefined,
    match: WindowMatchCriteria,
    timeoutMs: number,
    options?: { terminateOnSessionEnd?: boolean },
  ): Promise<{ processId: number }>;
  runCommand(
    command: string,
    args?: string[],
    options?: { shell?: boolean },
  ): Promise<void>;

  /**
   * Optional richer process execution contract.
   * When implemented, callers can capture stdout/stderr and parse structured outputs.
   */
  runCommandCapture?: (
    command: string,
    args?: string[],
    options?: { shell?: boolean; timeoutMs?: number },
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
}

export interface ClipboardAPI {
  setText(text: string): Promise<void>;
  getText(): Promise<string>;
}

export interface HttpAPI {
  request(options: {
    method: "GET" | "POST" | "PUT" | "DELETE";
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
  }): Promise<{
    status: number;
    body: unknown;
    headers: Record<string, string>;
  }>;
}

export interface PlatformAPI {
  keyboard: KeyboardAPI;
  mouse: MouseAPI;
  fs?: FileSystemAPI;
  browser?: BrowserAutomationAPI;
  window: WindowAPI;
  process: ProcessAPI;
  clipboard: ClipboardAPI;
  http: HttpAPI;
  image?: ImageAPI;
  screen?: ScreenAPI;
  /** Rust-owned native execution session commands. */
  nativeSessions?: NativeSessionAPI;
  /** Return an immutable platform facade bound to one opaque native session. */
  withNativeAuthorization?: (
    authorization: NativeExecutionAuthorization,
  ) => PlatformAPI;
}

// Storage

export interface IButtonStore {
  getCollections(): Promise<ButtonCollection[]>;
  getCollection(id: string): Promise<ButtonCollection | undefined>;
  saveCollection(collection: ButtonCollection): Promise<void>;
  deleteCollection(id: string): Promise<void>;
}

// Events & suggestions

export type UserEventType =
  | "button_executed"
  | "app_focused"
  | "keystrokes_sent"
  | "mouse_clicked"
  | "window_snapped"
  | "app_launched";

export interface UserEvent {
  id?: string;
  type: UserEventType;
  timestamp: string;
  context: RuntimeAppContext;
  data?: Record<string, unknown>;
}

export interface IEventLogger {
  log(event: UserEvent): Promise<void>;
  getRecentEvents(limit: number): Promise<UserEvent[]>;
}

export interface SuggestedButton {
  id: string;
  label: string;
  reason: string;
  derivedFromEventIds: string[];
  proposedButton: Button;
}

export interface IPatternMiner {
  analyzeRecentEvents(events: UserEvent[]): Promise<SuggestedButton[]>;
}

// Engine

export interface IButtonEngine {
  load(): Promise<void>;
  reload(): Promise<void>;
  getCollections(): Promise<ButtonCollection[]>;
  getActiveButtons(ctx: RuntimeAppContext): Promise<Button[]>;
  executeButton(
    buttonId: string,
    options: ExecutionOptions & { mode: ExecutionPreflightMode },
  ): Promise<ExecutionPreflightResult>;
  executeButton(
    buttonId: string,
    options?: ExecutionOptions,
  ): Promise<ExecutionPreflightResult | void>;
  getLiveAuthorization(buttonId: string): Promise<LiveAuthorizationResult>;
  getLiveAuthorizationSelection(buttonId: string): Promise<{
    button: Button;
    authorization: LiveAuthorizationResult;
  }>;
  approveLiveAuthorization(
    buttonId: string,
    snapshot: LiveAuthorizationSnapshot,
  ): Promise<WorkflowCapabilityGrant>;
  getSuggestions(limit?: number): Promise<SuggestedButton[]>;
}
