import type { ProcessAPI } from "./interfaces";
import {
  NATIVE_EXECUTION_ERROR_CODES,
  NativeExecutionError,
  toNativeExecutionError,
} from "../security";

export interface ImageMatchResult {
  x: number;
  y: number;
  confidence?: number;
  targetWidth?: number;
  targetHeight?: number;
  sceneWidth?: number;
  sceneHeight?: number;
}

export type PythonImageMatchOutcome =
  | { status: "ok"; position: ImageMatchResult }
  | { status: "not_found" }
  | { status: "error"; message: string };

type ParsedResult = {
  status?: "ok" | "not_found" | "error";
  message?: string;
  position?: { x: number; y: number; confidence?: number };
  x?: number;
  y?: number;
  confidence?: number;
  targetWidth?: number;
  targetHeight?: number;
  sceneWidth?: number;
  sceneHeight?: number;
};

export interface PythonImageMatchRequestOptions {
  region?: { x: number; y: number; width: number; height: number };
  /** Preferred match confidence threshold in the range [0, 1]. */
  threshold?: number;
  /** Optional base64 PNG screenshot for the helper to operate on. */
  screenshot?: string;
  /** Optional repository-owned scene file; avoids desktop capture. */
  scene?: { kind: "file"; path: string };
  /** Bounded helper timeout in milliseconds. */
  timeoutMs?: number;
}

/**
 * Template-matching bridge to an optional Python helper.
 * - Stub mode (WB_PY_IMAGE_HELPER_STUB=1): returns a deterministic match for testing.
 * - Real mode: invokes WB_PY_IMAGE_HELPER if provided; otherwise returns a structured "not_found".
 * - When ProcessAPI.runCommandCapture is available, stdout is expected to be JSON describing
 *   either a match position or a status (see app SPEC for the full contract).
 */
export async function maybeRunPythonImageMatch(
  target: { kind: "snip"; data: string } | { kind: "file"; path: string },
  processApi?: ProcessAPI,
  options?: PythonImageMatchRequestOptions,
): Promise<PythonImageMatchOutcome> {
  const viteEnv =
    typeof import.meta !== "undefined" && "env" in import.meta
      ? (import.meta as unknown as {
          env?: Record<string, string | undefined>;
        }).env
      : undefined;
  const nodeEnv =
    typeof process !== "undefined"
      ? (process.env as Record<string, string | undefined>)
      : undefined;
  const env = { ...(nodeEnv ?? {}), ...(viteEnv ?? {}) };

  if (
    (env.VITE_WB_PY_IMAGE_HELPER_STUB ?? env.WB_PY_IMAGE_HELPER_STUB) === "1"
  ) {
    return { status: "ok", position: { x: 42, y: 24, confidence: 0.8 } };
  }

  const helperPath =
    env.VITE_WB_PY_IMAGE_HELPER ?? env.WB_PY_IMAGE_HELPER;
  if (!helperPath || !processApi) return { status: "not_found" };

  const hasOptions =
    !!options &&
    (options.region !== undefined ||
      options.threshold !== undefined ||
      options.screenshot !== undefined ||
      options.scene !== undefined ||
      options.timeoutMs !== undefined);
  const payload = hasOptions ? { target, ...options } : target;
  const args = [helperPath, "--mode", "cli", JSON.stringify(payload)];

  try {
    // Preferred: capture stdout so the helper can return structured match results.
    if (processApi.runCommandCapture) {
      const result = await processApi.runCommandCapture("python", args, {
        shell: false,
        timeoutMs: Math.max(1, Math.min(options?.timeoutMs ?? 15_000, 30_000)),
      });
      const stdout = (result.stdout ?? "").trim();

      if (result.exitCode !== 0) {
        return {
          status: "error",
          message: `python helper exited with code ${result.exitCode}`,
        };
      }

      if (!stdout) return { status: "not_found" };

      try {
        const parsed = JSON.parse(stdout) as ParsedResult;

        if (parsed && typeof parsed === "object") {
          if (parsed.status === "not_found") return { status: "not_found" };
          if (parsed.status === "error")
            return {
              status: "error",
              message: "python helper reported an error",
            };

          const position =
            parsed.position && typeof parsed.position === "object"
              ? parsed.position
              : parsed;

          if (
            typeof position.x === "number" &&
            typeof position.y === "number"
          ) {
            return {
              status: "ok",
              position: {
                x: position.x,
                y: position.y,
                confidence:
                  typeof position.confidence === "number"
                    ? position.confidence
                    : undefined,
                targetWidth:
                  typeof parsed.targetWidth === "number"
                    ? parsed.targetWidth
                    : undefined,
                targetHeight:
                  typeof parsed.targetHeight === "number"
                    ? parsed.targetHeight
                    : undefined,
                sceneWidth:
                  typeof parsed.sceneWidth === "number"
                    ? parsed.sceneWidth
                    : undefined,
                sceneHeight:
                  typeof parsed.sceneHeight === "number"
                    ? parsed.sceneHeight
                    : undefined,
              },
            };
          }
        }

        return { status: "not_found" };
      } catch {
        // If stdout isn't valid JSON, treat it as no match.
        return { status: "not_found" };
      }
    }

    // Legacy: fire-and-forget execution (no stdout contract).
    await processApi.runCommand("python", args, { shell: false });
    return { status: "not_found" };
  } catch (error) {
    if (
      error instanceof NativeExecutionError ||
      (error !== null &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string" &&
        NATIVE_EXECUTION_ERROR_CODES.includes(
          error.code as (typeof NATIVE_EXECUTION_ERROR_CODES)[number],
        ))
    ) {
      throw toNativeExecutionError(error);
    }
    return { status: "error", message: "python helper invocation failed" };
  }
}
