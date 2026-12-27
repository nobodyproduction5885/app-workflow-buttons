/**
 * Workflow Buttons integration layer for reviewed packages and native services.
 *
 * This module provides adapters to bridge Workflow Buttons's domain models
 * with the shared Nobodyworld OS packages.
 */

import { createAppLogger } from "./logger";
import {
  getEventBus,
  httpFetch,
  type PlatformEventMap,
  type Tag as NwTag,
} from "./platform-core";
import { getWorkflowButtonsConfig } from "../config";
import { invoke } from "@tauri-apps/api/core";
import type { PlatformAPI, WindowMatchCriteria } from "./engine";
import { ButtonEngine } from "./engine";
import {
  CAPABILITIES,
  canonicalizeCapabilities,
  type Capability,
} from "./engine/capabilities";
import { maybeRunPythonImageMatch } from "./engine/python-image-bridge";
import { CoreDbButtonStore } from "./storage";
import { getCapabilityGrantService } from "../services/capabilityGrantService";
import { safeLogErrorName } from "./security/log-metadata";
import {
  toNativeExecutionError,
  type BeginNativeSessionRequest,
  type BeginNativeSessionResponse,
  type NativeExecutionAuthorization,
  type NativeSessionStatus,
} from "./security/native-execution-session";

// Create a logger for Workflow Buttons operations
export const wbLogger = createAppLogger({
  context: {
    app: "workflow-buttons",
    package: "nw-bridge",
  },
});

// Get the shared event bus (export only the public surface to avoid leaking private members)
type EventBusApi = Pick<ReturnType<typeof getEventBus>, "on" | "off" | "emit">;
const baseEventBus = getEventBus();
export const eventBus: EventBusApi = baseEventBus;

const CAPABILITY_SET = new Set<string>(CAPABILITIES);

export function sanitizeRequiredCapabilities(
  value: unknown,
): Capability[] | undefined {
  if (
    !Array.isArray(value) ||
    value.some(
      (capability) =>
        typeof capability !== "string" || !CAPABILITY_SET.has(capability),
    )
  ) {
    return undefined;
  }
  return canonicalizeCapabilities(value as Capability[]);
}

/**
 * Subscribe to cross-app tag events
 *
 * This allows Workflow Buttons to react to tag changes from other apps
 */
export function subscribeToTagEvents(handlers: {
  onTagCreated?: (tag: NwTag) => void;
  onTagUpdated?: (tag: NwTag) => void;
  onTagDeleted?: (tagId: string | number) => void;
}): () => void {
  const subscriptions: Array<() => void> = [];

  if (handlers.onTagCreated) {
    subscriptions.push(
      eventBus.on("tag:created", (data: PlatformEventMap["tag:created"]) => {
        wbLogger.info("External tag created", { tagId: data.tag.id });
        const fullTag: NwTag = {
          ...data.tag,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as NwTag;
        handlers.onTagCreated!(fullTag);
      }),
    );
  }

  if (handlers.onTagUpdated) {
    subscriptions.push(
      eventBus.on("tag:updated", (data: PlatformEventMap["tag:updated"]) => {
        wbLogger.info("External tag updated", { tagId: data.tag.id });
        const fullTag: NwTag = {
          ...data.tag,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as NwTag;
        handlers.onTagUpdated!(fullTag);
      }),
    );
  }

  if (handlers.onTagDeleted) {
    subscriptions.push(
      eventBus.on("tag:deleted", (data: PlatformEventMap["tag:deleted"]) => {
        wbLogger.info("External tag deleted", { tagId: data.tagId });
        handlers.onTagDeleted!(data.tagId);
      }),
    );
  }

  return () => {
    subscriptions.forEach((unsubscribe) => unsubscribe());
  };
}

/**
 * Subscribe to project context changes
 *
 * When a user switches projects in the Hub, all apps receive this event
 */
export function subscribeToProjectContext(
  handler: (projectTagId: string | number | null) => void,
): () => void {
  const unsubscribe = eventBus.on(
    "hub:project_changed",
    (data: PlatformEventMap["hub:project_changed"]) => {
      wbLogger.info("Project context changed", {
        projectTagId: data.projectTagId,
      });
      handler(data.projectTagId);
    },
  );

  return () => unsubscribe();
}

/**
 * Emit Workflow Buttons events to the shared event bus
 *
 * Note: These app-specific events are emitted as custom events.
 * The event bus is typed for core platform events, so we use type assertion.
 */
export function emitWorkflowEvent(
  type:
    | "wb:button_triggered"
    | "wb:workflow_started"
    | "wb:workflow_completed"
    | "wb:workflow_failed",
  data: { buttonId?: string; workflowId?: string; error?: string },
): void {
  wbLogger.debug("Emitting workflow event", {
    type,
    buttonId: data.buttonId,
    workflowId: data.workflowId,
    failed: typeof data.error === "string",
  });
  eventBus.emit(type, data);
}

// Expose the logger factory for callers that need per-component loggers
export { createAppLogger };

async function invokeNative<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toNativeExecutionError(error);
  }
}

export async function resolveAuthorizedHotkeyTrigger(
  combination: string,
): Promise<import("./security").NativeHotkeyTriggerResolution> {
  return invokeNative("resolve_authorized_hotkey_trigger", { combination });
}

export async function syncAuthorizedGlobalHotkeys(): Promise<string[]> {
  return invokeNative("sync_authorized_global_hotkeys");
}

export async function getActiveWindowContext(
  authorization?: NativeExecutionAuthorization,
): Promise<{
  processName: string;
  processPath?: string;
  windowTitle?: string;
  windowClassName?: string;
}> {
  try {
    const ctx = await invokeNative<{
      process_name: string;
      process_path?: string;
      window_title?: string;
      window_class_name?: string;
    }>("get_active_window_context", { authorization });
    return {
      processName: ctx.process_name,
      processPath: ctx.process_path,
      windowTitle: ctx.window_title,
      windowClassName: ctx.window_class_name,
    };
  } catch (error) {
    if (authorization) throw error;
    // Web/test runtime (no Tauri bridge). Provide a best-effort context.
    const title =
      typeof document !== "undefined" ? document.title : "Workflow Buttons";
    return {
      processName: "browser",
      windowTitle: title,
    };
  }
}

/**
 * Create a PlatformAPI implementation.
 *
 * For now this uses a stub that logs operations; a future Tauri/Rust bridge
 * can replace these implementations via IPC.
 */
export function createPlatformApi(
  authorization?: NativeExecutionAuthorization,
): PlatformAPI {
  const log = createAppLogger({
    app: "workflow-buttons",
    component: "platform-api",
  });
  const config = getWorkflowButtonsConfig();

  // Vite replaces this expression at build time. A runtime property check
  // discards those injected opt-ins in packaged WebViews.
  const viteEnv = import.meta.env as Record<string, string | undefined>;
  const imageRecognizerUrl = config.imageRecognizerUrl;
  const envTimeout =
    viteEnv?.VITE_WB_IMAGE_RECOGNIZER_TIMEOUT_MS ||
    (typeof process !== "undefined"
      ? process.env.WB_IMAGE_RECOGNIZER_TIMEOUT_MS
      : undefined);

  const nodeEnv =
    typeof process !== "undefined"
      ? (process.env as Record<string, string | undefined>)
      : undefined;
  const env = {
    ...(nodeEnv ?? {}),
    ...(viteEnv ?? {}),
  };

  const parseCsv = (value: string | undefined): string[] =>
    String(value ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const isEnabled = (value: string | undefined): boolean =>
    String(value ?? "") === "1";

  const allowScreenCapture =
    isEnabled(env.VITE_WB_ALLOW_SCREEN_CAPTURE) ||
    isEnabled(env.WB_ALLOW_SCREEN_CAPTURE);
  const allowWindowAutomation =
    isEnabled(env.VITE_WB_ALLOW_WINDOW_AUTOMATION) ||
    isEnabled(env.WB_ALLOW_WINDOW_AUTOMATION);
  const allowProcessExec =
    isEnabled(env.VITE_WB_ALLOW_PROCESS_EXEC) ||
    isEnabled(env.WB_ALLOW_PROCESS_EXEC);
  const allowShellExec =
    isEnabled(env.VITE_WB_ALLOW_SHELL_EXEC) || isEnabled(env.WB_ALLOW_SHELL_EXEC);

  const allowedLaunchApps = parseCsv(
    env.VITE_WB_ALLOWED_LAUNCH_APPS ?? env.WB_ALLOWED_LAUNCH_APPS,
  );
  const allowedCommands = parseCsv(
    env.VITE_WB_ALLOWED_COMMANDS ?? env.WB_ALLOWED_COMMANDS,
  );
  const imageRecognizerTimeoutMs = Number.isFinite(Number(envTimeout))
    ? Number(envTimeout)
    : 8000;

  const toMatchWindow = (match?: WindowMatchCriteria | null) =>
    match
      ? {
        process_name: match.processName,
        title_contains: match.titleContains,
        class_name_contains: match.classNameContains,
      }
      : null;

  // Rate limiter for screen capture
  let captureScreenCalls: number[] = [];

  const captureScreen = async (region?: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => {
    if (!allowScreenCapture) {
      throw new Error(
        "screen.capture is disabled (set WB_ALLOW_SCREEN_CAPTURE=1 to enable)",
      );
    }

    // Rate limit: max 10 captures per minute
    const now = Date.now();
    const rateLimitWindow = 60 * 1000; // 1 minute
    const maxCaptures = 10;
    captureScreenCalls = captureScreenCalls.filter(
      (call) => now - call < rateLimitWindow,
    );
    if (captureScreenCalls.length >= maxCaptures) {
      throw new Error("Rate limit exceeded for screen capture");
    }
    captureScreenCalls.push(now);

    const payload = region ? { region } : null;
    return invokeNative<string>("capture_screen", { authorization, payload });
  };

  const fetchWithTimeout = async (
    url: string,
    options: RequestInit,
    timeoutMs: number,
  ) => {
    const res = await httpFetch(url, options, { timeoutMs });
    const body = await res.json().catch(() => null);
    return { res, body } as const;
  };

  const processApi = {
    async launchApp(
      path: string,
      args?: string[],
      workingDirectory?: string,
    ): Promise<void> {
      if (!allowProcessExec) {
        throw new Error(
          "process.launchApp is disabled (set WB_ALLOW_PROCESS_EXEC=1 to enable)",
        );
      }
      if (allowedLaunchApps.length === 0) {
        throw new Error(
          "process.launchApp deny-by-default: set WB_ALLOWED_LAUNCH_APPS to an allowlist",
        );
      }
      const lower = path.toLowerCase();
      const isAllowed = allowedLaunchApps.some((allowed) =>
        lower.endsWith(allowed.toLowerCase()),
      );
      if (!isAllowed) throw new Error(`Launch path not allowed: ${path}`);

      await invokeNative("launch_app", {
        authorization,
        payload: { path, args, working_directory: workingDirectory },
      });
    },
    async launchWindowTarget(
      path: string,
      args: string[] | undefined,
      match: WindowMatchCriteria,
      timeoutMs: number,
      options?: { terminateOnSessionEnd?: boolean },
    ): Promise<{ processId: number }> {
      if (!allowProcessExec || !allowWindowAutomation) {
        throw new Error(
          "launchWindowTarget requires process and window automation to be enabled",
        );
      }
      if (allowedLaunchApps.length === 0) {
        throw new Error(
          "launchWindowTarget deny-by-default: set WB_ALLOWED_LAUNCH_APPS",
        );
      }
      const lower = path.toLowerCase();
      const isAllowed = allowedLaunchApps.some((allowed) =>
        lower.endsWith(allowed.toLowerCase()),
      );
      if (!isAllowed) throw new Error("Launch path is not allowlisted");
      const result = await invokeNative<{ process_id: number }>(
        "launch_window_target",
        {
          authorization,
          payload: {
            path,
            args,
            match_window: toMatchWindow(match),
            timeout_ms: Math.max(1, Math.min(timeoutMs, 30_000)),
            ...(options?.terminateOnSessionEnd === true
              ? { terminate_on_session_end: true }
              : {}),
          },
        },
      );
      return { processId: result.process_id };
    },
    async runCommand(
      command: string,
      args?: string[],
      options?: { shell?: boolean },
    ): Promise<void> {
      if (!allowProcessExec) {
        throw new Error(
          "process.runCommand is disabled (set WB_ALLOW_PROCESS_EXEC=1 to enable)",
        );
      }
      if (allowedCommands.length === 0) {
        throw new Error(
          "process.runCommand deny-by-default: set WB_ALLOWED_COMMANDS to an allowlist",
        );
      }
      const isAllowed = allowedCommands.some(
        (allowed) => command.toLowerCase() === allowed.toLowerCase(),
      );
      if (!isAllowed) throw new Error(`Command not allowed: ${command}`);

      // Disable shell passthrough by default; allow only via explicit opt-in.
      const shell = options?.shell ?? false;
      if (shell && !allowShellExec) {
        throw new Error(
          "Shell passthrough disabled by default (set WB_ALLOW_SHELL_EXEC=1 to enable)",
        );
      }
      await invokeNative("run_command", {
        authorization,
        payload: { command, args, shell },
      });
    },
    async runCommandCapture(
      command: string,
      args?: string[],
      options?: { shell?: boolean; timeoutMs?: number },
    ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
      if (!allowProcessExec) {
        throw new Error(
          "process.runCommandCapture is disabled (set WB_ALLOW_PROCESS_EXEC=1 to enable)",
        );
      }
      if (allowedCommands.length === 0) {
        throw new Error(
          "process.runCommandCapture deny-by-default: set WB_ALLOWED_COMMANDS to an allowlist",
        );
      }
      const isAllowed = allowedCommands.some(
        (allowed) => command.toLowerCase() === allowed.toLowerCase(),
      );
      if (!isAllowed) throw new Error(`Command not allowed: ${command}`);

      // Disable shell passthrough by default; allow only via explicit opt-in.
      const shell = options?.shell ?? false;
      if (shell && !allowShellExec) {
        throw new Error(
          "Shell passthrough disabled by default (set WB_ALLOW_SHELL_EXEC=1 to enable)",
        );
      }
      const result = await invokeNative<{
        stdout: string;
        stderr: string;
        exit_code: number;
      }>("run_command_capture", {
        authorization,
        payload: {
          command,
          args,
          shell,
          timeout_ms: options?.timeoutMs,
        },
      });
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
      };
    },
  };

  return {
    keyboard: {
      async sendKeystrokes(sequence: string): Promise<void> {
        await invokeNative("send_keystrokes", { authorization, sequence });
      },
      async sendKeyChord(chord: string): Promise<void> {
        await invokeNative("send_key_chord", { authorization, chord });
      },
    },
    mouse: {
      async move(
        x: number,
        y: number,
        relative: "screen" | "window",
      ): Promise<void> {
        await invokeNative("mouse_move", {
          authorization,
          payload: { x, y, relative },
        });
      },
      async click(
        button: "left" | "right" | "middle",
        options?: { double?: boolean },
      ): Promise<void> {
        await invokeNative("mouse_click", {
          authorization,
          payload: { button, double: options?.double ?? false },
        });
      },
    },
    window: {
      async focusWindow(match: WindowMatchCriteria | undefined): Promise<void> {
        if (!allowWindowAutomation) {
          throw new Error(
            "window.focusWindow is disabled (set WB_ALLOW_WINDOW_AUTOMATION=1 to enable)",
          );
        }
        await invokeNative("focus_window", {
          authorization,
          match_window: toMatchWindow(match),
        });
      },
      async snapWindow(
        match: WindowMatchCriteria | undefined,
        position: "left" | "right" | "top" | "bottom" | "maximize" | "center",
      ): Promise<void> {
        if (!allowWindowAutomation) {
          throw new Error(
            "window.snapWindow is disabled (set WB_ALLOW_WINDOW_AUTOMATION=1 to enable)",
          );
        }
        await invokeNative("snap_window", {
          authorization,
          payload: { match_window: toMatchWindow(match), position },
        });
      },
      async resizeWindow(
        match: WindowMatchCriteria | undefined,
        width: number,
        height: number,
      ): Promise<void> {
        if (!allowWindowAutomation) {
          throw new Error(
            "window.resizeWindow is disabled (set WB_ALLOW_WINDOW_AUTOMATION=1 to enable)",
          );
        }
        await invokeNative("resize_window", {
          authorization,
          payload: { match_window: toMatchWindow(match), width, height },
        });
      },
      async getActiveWindowContext() {
        return getActiveWindowContext(authorization);
      },
      async assertBoundTarget(): Promise<void> {
        await invokeNative("assert_bound_target", { authorization });
      },
    },
    process: processApi,
    clipboard: {
      async setText(text: string): Promise<void> {
        await invokeNative("clipboard_set_text", { authorization, text });
      },
      async getText(): Promise<string> {
        return invokeNative("clipboard_get_text", { authorization });
      },
    },
    http: {
      async request(options: {
        method: "GET" | "POST" | "PUT" | "DELETE";
        url: string;
        headers?: Record<string, string>;
        body?: unknown;
        timeoutMs?: number;
      }): Promise<{
        status: number;
        body: unknown;
        headers: Record<string, string>;
      }> {
        log.info("http.request", { method: options.method });
        const res = await httpFetch(
          options.url,
          {
            method: options.method,
            headers: options.headers,
            body: options.body ? JSON.stringify(options.body) : undefined,
          },
          { timeoutMs: options.timeoutMs ?? 10000 },
        );
        const body = await res.json().catch(() => null);
        return { status: res.status, body, headers: {} };
      },
    },
    image: {
      async findTemplate(
        target: { kind: "snip"; data: string } | { kind: "file"; path: string },
        options?: {
          region?: { x: number; y: number; width: number; height: number };
          threshold?: number;
        },
      ): Promise<{ x: number; y: number; confidence?: number } | null> {
        const screenshot = await captureScreen(options?.region);

        // Preferred: HTTP recognizer
        if (imageRecognizerUrl) {
          try {
            const { res, body } = await fetchWithTimeout(
              imageRecognizerUrl,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  target,
                  screenshot,
                  region: options?.region,
                  threshold: options?.threshold,
                }),
              },
              imageRecognizerTimeoutMs,
            );

            if (
              res.ok &&
              body &&
              typeof body.x === "number" &&
              typeof body.y === "number"
            ) {
              return {
                x: body.x,
                y: body.y,
                confidence:
                  typeof body.confidence === "number"
                    ? body.confidence
                    : undefined,
              };
            }

            log.warn("image.findTemplate: recognizer returned no match", {
              status: res.status,
            });
          } catch (error) {
            log.warn("image.findTemplate: recognizer error", {
              errorType: safeLogErrorName(error),
            });
          }
        }

        // Fallback: optional Python helper via ProcessAPI
        const pyResult = await maybeRunPythonImageMatch(target, processApi, {
          region: options?.region,
          threshold: options?.threshold,
          screenshot,
        });
        if (pyResult.status === "ok") {
          return pyResult.position;
        }

        if (pyResult.status === "error") {
          log.warn("image.findTemplate: python helper error");
        }

        log.debug("image.findTemplate: no match found");
        return null;
      },
      async findTemplateInFiles(
        targetPath: string,
        scenePath: string,
        options?: { threshold?: number; timeoutMs?: number },
      ) {
        const pyResult = await maybeRunPythonImageMatch(
          { kind: "file", path: targetPath },
          processApi,
          {
            scene: { kind: "file", path: scenePath },
            threshold: options?.threshold,
            timeoutMs: options?.timeoutMs,
          },
        );
        if (pyResult.status === "not_found") {
          return { status: "not_found" as const };
        }
        if (pyResult.status === "error") {
          throw new Error("File-backed image matching failed");
        }
        return {
          status: "ok" as const,
          position: {
            x: pyResult.position.x,
            y: pyResult.position.y,
            confidence: pyResult.position.confidence,
          },
          targetWidth: pyResult.position.targetWidth,
          targetHeight: pyResult.position.targetHeight,
          sceneWidth: pyResult.position.sceneWidth,
          sceneHeight: pyResult.position.sceneHeight,
        };
      },
    },
    screen: {
      async capture(region?: {
        x: number;
        y: number;
        width: number;
        height: number;
      }): Promise<string> {
        return captureScreen(region);
      },
    },
    nativeSessions: {
      begin(request: BeginNativeSessionRequest) {
        return invokeNative<BeginNativeSessionResponse>(
          "begin_authorized_execution_session",
          { request },
        );
      },
      close(sessionAuthorization: NativeExecutionAuthorization) {
        return invokeNative<void>("close_authorized_execution_session", {
          authorization: sessionAuthorization,
        });
      },
      cancel(sessionAuthorization: NativeExecutionAuthorization) {
        return invokeNative<void>("cancel_authorized_execution_session", {
          authorization: sessionAuthorization,
        });
      },
      status(sessionAuthorization: NativeExecutionAuthorization) {
        return invokeNative<NativeSessionStatus>(
          "get_authorized_execution_session_status",
          { authorization: sessionAuthorization },
        );
      },
      revalidate(sessionAuthorization: NativeExecutionAuthorization) {
        return invokeNative<NativeSessionStatus>(
          "revalidate_authorized_execution_session",
          { authorization: sessionAuthorization },
        );
      },
    },
    withNativeAuthorization(sessionAuthorization) {
      return createPlatformApi(sessionAuthorization);
    },
  };
}

/**
 * Factory for a ButtonEngine instance wired to Core-DB-backed storage
 * and a stubbed platform implementation.
 */
export function createButtonEngine(): ButtonEngine {
  const platform = createPlatformApi();
  const store = new CoreDbButtonStore();

  const eventLogger = {
    async log(event: import("./engine/interfaces").UserEvent): Promise<void> {
      wbLogger.info("eventLogger.log", {
        type: event.type,
        timestamp: event.timestamp,
        buttonId:
          typeof event.data?.buttonId === "string"
            ? event.data.buttonId
            : undefined,
        revisionHash:
          typeof event.data?.revisionHash === "string"
            ? event.data.revisionHash
            : undefined,
        grantId:
          typeof event.data?.grantId === "string"
            ? event.data.grantId
            : undefined,
        requiredCapabilities: sanitizeRequiredCapabilities(
          event.data?.requiredCapabilities,
        ),
      });
    },
    async getRecentEvents(
      limit: number,
    ): Promise<import("./engine/interfaces").UserEvent[]> {
      void limit;
      return [];
    },
  } satisfies import("./engine/interfaces").IEventLogger;

  const patternMiner = {
    async analyzeRecentEvents(
      events: import("./engine/interfaces").UserEvent[],
    ): Promise<import("./engine/interfaces").SuggestedButton[]> {
      void events;
      return [];
    },
  } satisfies import("./engine/interfaces").IPatternMiner;

  return new ButtonEngine(
    platform,
    store,
    eventLogger,
    patternMiner,
    getCapabilityGrantService(),
  );
}

/**
 * Initialize all Workflow Buttons integrations with the NW platform
 *
 * Call this at app startup to register tools with the orchestrator
 */
export async function initializeWorkflowButtonsIntegrations(): Promise<void> {
  wbLogger.info("Initializing Workflow Buttons integrations");

  const config = getWorkflowButtonsConfig();
  wbLogger.info("Workflow Buttons config loaded", {
    logLevel: config.logLevel,
    imageRecognizerConfigured: Boolean(config.imageRecognizerUrl),
  });

  // Dynamically import tools to avoid circular dependencies
  try {
    const { registerWorkflowButtonsTools } = await import("../tools/index.js");
    registerWorkflowButtonsTools();
    wbLogger.info("Workflow Buttons tools registered locally");
  } catch (error) {
    wbLogger.warn("Failed to register orchestrator tools", {
      errorName: safeLogErrorName(error),
    });
  }

  // Register product widgets in the application-owned registry.
  try {
    const { registerWorkflowButtonsWidgets } = await import(
      "../widgets/register.js"
    );
    registerWorkflowButtonsWidgets();
    wbLogger.info("Workflow Buttons widgets registered locally");
  } catch (error) {
    wbLogger.warn("Failed to register Workflow Buttons widgets", {
      errorName: safeLogErrorName(error),
    });
  }
}

// Re-export tools module for direct access
export * from "../tools/index.js";
