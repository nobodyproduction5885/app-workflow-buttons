import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXECUTION_TIMEOUT_MS,
  MAX_EXECUTION_TIMEOUT_MS,
  MIN_EXECUTION_TIMEOUT_MS,
  ExecutionTimeoutError,
  resolveExecutionCancelPollMs,
  resolveExecutionTimeoutMs,
} from "../src/lib/engine/execution-timeout";

describe("per-execution timeout contract", () => {
  it("uses the established default and accepts the documented inclusive bounds", () => {
    expect(DEFAULT_EXECUTION_TIMEOUT_MS).toBe(120_000);
    expect(resolveExecutionTimeoutMs()).toBe(DEFAULT_EXECUTION_TIMEOUT_MS);
    expect(resolveExecutionTimeoutMs(MIN_EXECUTION_TIMEOUT_MS)).toBe(
      MIN_EXECUTION_TIMEOUT_MS,
    );
    expect(resolveExecutionTimeoutMs(MAX_EXECUTION_TIMEOUT_MS)).toBe(
      MAX_EXECUTION_TIMEOUT_MS,
    );
  });

  it.each([
    0,
    -1,
    1.5,
    MAX_EXECUTION_TIMEOUT_MS + 1,
    Number.NaN,
    "5000",
    null,
  ])(
    "rejects malformed timeout %j rather than clamping it",
    (value) => {
      expect(() => resolveExecutionTimeoutMs(value as number)).toThrow(
        ExecutionTimeoutError,
      );
    },
  );

  it("keeps cancellation polling short and bounded", () => {
    expect(resolveExecutionCancelPollMs()).toBe(200);
    expect(resolveExecutionCancelPollMs(25)).toBe(25);
    expect(resolveExecutionCancelPollMs(1_000)).toBe(1_000);
    expect(resolveExecutionCancelPollMs(1)).toBe(25);
    expect(() => resolveExecutionCancelPollMs(0)).toThrow(ExecutionTimeoutError);
    expect(() => resolveExecutionCancelPollMs(1_001)).toThrow(
      ExecutionTimeoutError,
    );
  });
});
