import { z } from "zod";

const LogLevelSchema = z.enum(["debug", "info", "warn", "error"]);

export const WorkflowButtonsConfigSchema = z.object({
  appId: z.literal("workflow-buttons"),
  logLevel: LogLevelSchema.default("info"),
  /** Optional URL for an image recognition service (HTTP). */
  imageRecognizerUrl: z.string().min(1).optional(),
  execution: z
    .object({
      timeoutMs: z.number().int().positive().default(5 * 60_000),
      maxSteps: z.number().int().positive().default(500),
      cancelPollMs: z.number().int().positive().default(100),
    })
    .prefault({}),
  features: z
    .object({
      pythonImageHelper: z.boolean().default(false),
    })
    .prefault({}),
});

export type WorkflowButtonsConfig = {
  appId: "workflow-buttons";
  logLevel: "debug" | "info" | "warn" | "error";
  imageRecognizerUrl?: string;
  execution?: {
    timeoutMs: number;
    maxSteps: number;
    cancelPollMs: number;
  };
  features?: {
    pythonImageHelper: boolean;
  };
};

function normaliseLogLevel(value: unknown): WorkflowButtonsConfig["logLevel"] {
  const raw = String(value ?? "").toLowerCase();
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  return "info";
}

export function getWorkflowButtonsConfig(
  overrides: Partial<WorkflowButtonsConfig> = {},
): WorkflowButtonsConfig {
  const metaEnv =
    typeof import.meta !== "undefined"
      ? (import.meta as unknown as { env?: Record<string, unknown> }).env
      : undefined;
  const nodeEnv =
    typeof process !== "undefined"
      ? (process.env as Record<string, unknown>)
      : undefined;
  const env = { ...(nodeEnv ?? {}), ...(metaEnv ?? {}) };
  const imageRecognizerUrlCandidate =
    env.VITE_WB_IMAGE_RECOGNIZER_URL ?? env.WB_IMAGE_RECOGNIZER_URL;

  const readInt = (value: unknown): number | undefined => {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };

  const executionTimeoutMs =
    readInt(env.VITE_WB_EXECUTION_TIMEOUT_MS ?? env.WB_EXECUTION_TIMEOUT_MS) ??
    undefined;
  const executionMaxSteps =
    readInt(env.VITE_WB_EXECUTION_MAX_STEPS ?? env.WB_EXECUTION_MAX_STEPS) ??
    undefined;
  const cancelPollMs =
    readInt(env.VITE_WB_CANCEL_POLL_MS ?? env.WB_CANCEL_POLL_MS) ?? undefined;

  const pythonImageHelperFlag =
    env.VITE_WB_PY_IMAGE_HELPER_STUB ?? env.WB_PY_IMAGE_HELPER_STUB;
  const pythonImageHelper = String(pythonImageHelperFlag ?? "") === "1";

  const candidate: WorkflowButtonsConfig = {
    appId: "workflow-buttons",
    logLevel: normaliseLogLevel(
      env.VITE_LOG_LEVEL ?? env.WORKFLOW_BUTTONS_LOG_LEVEL ?? env.LOG_LEVEL,
    ),
    imageRecognizerUrl:
      typeof imageRecognizerUrlCandidate === "string"
        ? imageRecognizerUrlCandidate
        : undefined,
    execution: {
      timeoutMs: executionTimeoutMs ?? 5 * 60_000,
      maxSteps: executionMaxSteps ?? 500,
      cancelPollMs: cancelPollMs ?? 100,
    },
    features: {
      pythonImageHelper,
    },
    ...overrides,
  };

  const parsed = WorkflowButtonsConfigSchema.safeParse(candidate);
  return parsed.success ? (parsed.data as WorkflowButtonsConfig) : candidate;
}
