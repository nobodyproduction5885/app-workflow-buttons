import { describe, expect, it, vi } from "vitest";
import {
  logRuntimeFailure,
  resolveApprovedHotkeyMatch,
} from "../src/lib/runtime/useWorkflowButtonsRuntime";
import type { ButtonEngine } from "../src/lib/engine";
import type { Button } from "../src/lib/core";
import {
  NativeExecutionError,
  notifyAuthorizationInputsChanged,
  type NativeHotkeyTriggerResolution,
} from "../src/lib/security";
import { wbLogger } from "../src/lib/nw-bridge";

const REVISION = `wb1:${"a".repeat(64)}`;
const HOTKEY = "CTRL+ALT+H";

const button: Button = {
  id: "button",
  title: "Hotkey",
  icon: "default",
  triggers: [{ type: "hotkey", hotkey: HOTKEY }],
  context: { type: "global" },
  isEnabled: true,
  actions: [{ type: "delay", ms: 1 }],
};

function createEngine(
  status: "approved" | "approval_required",
  currentButton: Button = button,
) {
  const requiredCapabilities =
    currentButton.context.type === "global"
      ? (["hotkey.global"] as const)
      : (["window.inspect", "hotkey.global"] as const);
  const snapshot = {
    subjectType: "button-actions" as const,
    subjectId: currentButton.id,
    displayName: currentButton.title,
    revisionHash: REVISION,
    requiredCapabilities,
  };
  const authorization =
    status === "approved"
      ? {
          status,
          snapshot,
          grant: {
            schemaVersion: 1 as const,
            id: "grant",
            subjectType: snapshot.subjectType,
            subjectId: snapshot.subjectId,
            revisionHash: snapshot.revisionHash,
            capabilities: requiredCapabilities,
            approvedAt: "2026-07-25T00:00:00.000Z",
            source: "local-user" as const,
          },
        }
      : {
          status,
          code: "WORKFLOW_APPROVAL_REQUIRED" as const,
          reason: "missing" as const,
          snapshot,
          missingCapabilities: requiredCapabilities,
        };
  return {
    reload: vi.fn(async () => undefined),
    getCollections: vi.fn(async () => [
      {
        id: "collection",
        name: "Hotkeys",
        isSystem: false,
        buttons: [structuredClone(currentButton)],
      },
    ]),
    getLiveAuthorizationSelection: vi.fn(async () => ({
      button: structuredClone(currentButton),
      authorization: structuredClone(authorization),
    })),
  } as unknown as ButtonEngine;
}

function resolution(
  currentButton: Button = button,
): NativeHotkeyTriggerResolution {
  return {
    buttonId: currentButton.id,
    subjectType: "button-actions",
    subjectId: currentButton.id,
    revisionHash: REVISION,
    grantId: "grant",
    capabilities:
      currentButton.context.type === "global"
        ? ["hotkey.global"]
        : ["window.inspect", "hotkey.global"],
  };
}

describe("Rust-owned hotkey authorization resolution", () => {
  it("executes only the exact button returned by Rust", async () => {
    const engine = createEngine("approved");
    const resolveTrigger = vi.fn(async () => resolution());

    await expect(
      resolveApprovedHotkeyMatch(engine, HOTKEY, "hotkey", resolveTrigger),
    ).resolves.toMatchObject({ button: { id: "button" }, grantId: "grant" });
    expect(resolveTrigger).toHaveBeenCalledWith(HOTKEY);
    expect(engine.getLiveAuthorizationSelection).toHaveBeenCalledWith("button");
  });

  it.each([
    ["CONTEXT_MISMATCH", "no contextual match"],
    ["AMBIGUOUS_TRIGGER", "equally valid candidates"],
  ] as const)("denies %s without selecting or executing a button", async (code) => {
    const engine = createEngine("approved");
    const resolveTrigger = vi.fn(async () => {
      throw new NativeExecutionError(code);
    });

    await expect(
      resolveApprovedHotkeyMatch(
        engine,
        HOTKEY,
        "global_hotkey",
        resolveTrigger,
      ),
    ).rejects.toMatchObject({ code });
    expect(engine.getLiveAuthorizationSelection).not.toHaveBeenCalled();
  });

  it("accepts a Rust-selected global fallback without WebView candidate ordering", async () => {
    const engine = createEngine("approved");
    const resolveTrigger = vi.fn(async () => resolution());

    await expect(
      resolveApprovedHotkeyMatch(
        engine,
        HOTKEY,
        "global_hotkey",
        resolveTrigger,
      ),
    ).resolves.toMatchObject({ button: { context: { type: "global" } } });
    expect(engine.getCollections).not.toHaveBeenCalled();
  });

  it.each([
    ["buttonId", "different"],
    ["revisionHash", `wb1:${"b".repeat(64)}`],
    ["grantId", "different-grant"],
    ["capabilities", ["keyboard.input"]],
  ] as const)("fails closed when native %s mismatches the app snapshot", async (
    field,
    value,
  ) => {
    const engine = createEngine("approved");
    const mismatched = { ...resolution(), [field]: value };

    await expect(
      resolveApprovedHotkeyMatch(
        engine,
        HOTKEY,
        "hotkey",
        async () => mismatched as NativeHotkeyTriggerResolution,
      ),
    ).resolves.toBeUndefined();
  });

  it("denies a local authorization version race after native resolution", async () => {
    const engine = createEngine("approved");
    vi.mocked(engine.getLiveAuthorizationSelection).mockImplementation(
      async () => {
        queueMicrotask(() => notifyAuthorizationInputsChanged());
        return {
          button: structuredClone(button),
          authorization: {
            status: "approved",
            snapshot: {
              subjectType: "button-actions",
              subjectId: button.id,
              displayName: button.title,
              revisionHash: REVISION,
              requiredCapabilities: ["hotkey.global"],
            },
            grant: {
              schemaVersion: 1,
              id: "grant",
              subjectType: "button-actions",
              subjectId: button.id,
              revisionHash: REVISION,
              capabilities: ["hotkey.global"],
              approvedAt: "2026-07-25T00:00:00.000Z",
              source: "local-user",
            },
          },
        };
      },
    );

    await expect(
      resolveApprovedHotkeyMatch(
        engine,
        HOTKEY,
        "hotkey",
        async () => resolution(),
      ),
    ).resolves.toBeUndefined();
  });

  it("logs only stable metadata for unattended failures", () => {
    const secret = "sentinel-secret-command --token=private";
    const warn = vi.spyOn(wbLogger, "warn").mockImplementation(() => undefined);
    const failure = new Error(secret);
    failure.name = secret;
    try {
      logRuntimeFailure(
        "Global hotkey execution failed",
        "global_hotkey",
        failure,
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });
});
