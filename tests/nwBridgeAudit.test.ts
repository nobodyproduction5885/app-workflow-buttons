import { describe, expect, it, vi } from "vitest";
import {
  emitWorkflowEvent,
  sanitizeRequiredCapabilities,
  wbLogger,
} from "../src/lib/nw-bridge";

describe("NW bridge audit metadata", () => {
  it("accepts only known capability names and returns canonical ordering", () => {
    expect(
      sanitizeRequiredCapabilities([
        "http.request",
        "keyboard.input",
        "http.request",
      ]),
    ).toEqual(["keyboard.input", "http.request"]);
    expect(
      sanitizeRequiredCapabilities(["keyboard.input", "unknown.capability"]),
    ).toBeUndefined();
    expect(sanitizeRequiredCapabilities("keyboard.input")).toBeUndefined();
  });

  it("does not log raw workflow error text", () => {
    const secret = "sentinel-secret-command-output";
    const debug = vi.spyOn(wbLogger, "debug").mockImplementation(() => undefined);

    try {
      emitWorkflowEvent("wb:workflow_failed", {
        buttonId: "button",
        workflowId: "workflow",
        error: secret,
      });

      expect(JSON.stringify(debug.mock.calls)).not.toContain(secret);
      expect(debug).toHaveBeenCalledWith("Emitting workflow event", {
        type: "wb:workflow_failed",
        buttonId: "button",
        workflowId: "workflow",
        failed: true,
      });
    } finally {
      debug.mockRestore();
    }
  });
});
