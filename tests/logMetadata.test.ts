import { describe, expect, it } from "vitest";
import { safeLogErrorName } from "../src/lib/security/log-metadata";

describe("safe log error metadata", () => {
  it("preserves reviewed standard error names", () => {
    expect(safeLogErrorName(new TypeError("redacted"))).toBe("TypeError");
  });

  it("preserves reviewed application error names", () => {
    const error = new Error("redacted");
    error.name = "WorkflowAuthorizationError";

    expect(safeLogErrorName(error)).toBe("WorkflowAuthorizationError");
  });

  it("redacts caller-controlled error names", () => {
    const error = new Error("redacted");
    error.name = "sentinelSecretWorkflowInput";

    expect(safeLogErrorName(error)).toBe("Error");
  });

  it("uses a fixed label for non-errors", () => {
    expect(safeLogErrorName({ name: "sentinelSecretWorkflowInput" })).toBe(
      "Error",
    );
  });
});
