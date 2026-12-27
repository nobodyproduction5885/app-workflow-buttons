export const EXECUTION_MODES = [
  "validate",
  "simulate",
  "step",
  "live",
] as const;

export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export interface ExecutionModeOptions {
  mode?: ExecutionMode;
  /** @deprecated Use mode: "simulate". */
  dryRun?: boolean;
}

export function normalizeExecutionMode(
  options?: ExecutionModeOptions,
): ExecutionMode {
  const mode = options?.mode;
  if (mode !== undefined && !EXECUTION_MODES.includes(mode)) {
    throw new Error(`Unknown execution mode: ${String(mode)}`);
  }

  const dryRun = options?.dryRun;
  if (dryRun !== undefined && typeof dryRun !== "boolean") {
    throw new Error(`Invalid dryRun option: ${String(dryRun)}`);
  }

  if (dryRun === true && mode !== undefined && mode !== "simulate") {
    throw new Error(
      `Contradictory execution options: mode "${mode}" conflicts with dryRun: true`,
    );
  }

  if (dryRun === false && mode !== undefined && mode !== "live") {
    throw new Error(
      `Contradictory execution options: mode "${mode}" conflicts with dryRun: false`,
    );
  }

  if (mode !== undefined) return mode;
  if (dryRun === true) return "simulate";
  return "live";
}
