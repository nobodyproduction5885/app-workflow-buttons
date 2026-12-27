import { describe, expect, it, vi } from "vitest";
import { ButtonEngine } from "../src/lib/engine/engine";
import { normalizeExecutionMode } from "../src/lib/engine/execution-mode";
import type {
  IButtonStore,
  IEventLogger,
  IPatternMiner,
  PlatformAPI,
} from "../src/lib/engine/interfaces";
import type { ButtonCollection } from "../src/lib/core";

function createPlatform(): PlatformAPI {
  return {
    keyboard: { sendKeystrokes: vi.fn(async () => undefined) },
    mouse: {
      move: vi.fn(async () => undefined),
      click: vi.fn(async () => undefined),
    },
    window: {
      focusWindow: vi.fn(async () => undefined),
      snapWindow: vi.fn(async () => undefined),
      resizeWindow: vi.fn(async () => undefined),
      getActiveWindowContext: vi.fn(async () => ({ processName: "test.exe" })),
    },
    process: {
      launchApp: vi.fn(async () => undefined),
      runCommand: vi.fn(async () => undefined),
    },
    clipboard: {
      setText: vi.fn(async () => undefined),
      getText: vi.fn(async () => ""),
    },
    http: {
      request: vi.fn(async () => ({ status: 200, body: null, headers: {} })),
    },
  };
}

function createEngine(
  platform: PlatformAPI,
  collections?: ButtonCollection[],
): ButtonEngine {
  const store: IButtonStore = {
    getCollections: vi.fn(async () =>
      collections ?? [
        {
        id: "collection",
        name: "Test",
        isSystem: false,
        buttons: [
          {
            id: "button",
            title: "Type",
            icon: "keyboard",
            triggers: [],
            context: { type: "global" },
            isEnabled: true,
            actions: [{ type: "keystrokes", sequence: "hello" }],
          },
        ],
        },
      ],
    ),
    getCollection: vi.fn(async () => undefined),
    saveCollection: vi.fn(async () => undefined),
    deleteCollection: vi.fn(async () => undefined),
  };
  const eventLogger: IEventLogger = {
    log: vi.fn(async () => undefined),
    getRecentEvents: vi.fn(async () => []),
  };
  const patternMiner: IPatternMiner = {
    analyzeRecentEvents: vi.fn(async () => []),
  };
  return new ButtonEngine(platform, store, eventLogger, patternMiner);
}

describe("execution mode normalization", () => {
  it.each(["validate", "simulate", "step", "live"] as const)(
    "preserves %s mode",
    (mode) => expect(normalizeExecutionMode({ mode })).toBe(mode),
  );

  it("defaults existing callers to live", () => {
    expect(normalizeExecutionMode()).toBe("live");
  });

  it("normalizes dryRun: true to simulate", () => {
    expect(normalizeExecutionMode({ dryRun: true })).toBe("simulate");
  });

  it("normalizes dryRun: false to live", () => {
    expect(normalizeExecutionMode({ dryRun: false })).toBe("live");
  });

  it("rejects contradictory options", () => {
    expect(() =>
      normalizeExecutionMode({ mode: "live", dryRun: true }),
    ).toThrow(/Contradictory execution options/);
    expect(() =>
      normalizeExecutionMode({ mode: "validate", dryRun: false }),
    ).toThrow(/Contradictory execution options/);
  });

  it("rejects invalid dryRun values", () => {
    expect(() => normalizeExecutionMode({ dryRun: "yes" } as never)).toThrow(
      "Invalid dryRun option: yes",
    );
  });

  it("rejects unknown modes", () => {
    expect(() =>
      normalizeExecutionMode({ mode: "preview" } as never),
    ).toThrow("Unknown execution mode: preview");
  });
});

describe("non-side-effecting execution modes", () => {
  it.each(["validate", "simulate"] as const)(
    "%s does not invoke any native platform method",
    async (mode) => {
      const platform = createPlatform();
      const engine = createEngine(platform);
      await engine.load();

      const result = await engine.executeButton("button", { mode });

      expect(result).toEqual({
        mode,
        buttonId: "button",
        valid: true,
        requiredCapabilities: ["keyboard.input"],
        validationIssues: [],
        plannedOperations:
          mode === "simulate"
            ? [{ opId: "action:0", kind: "keystrokes", path: "definite" }]
            : [],
      });

      const platformMethods = [
        platform.keyboard.sendKeystrokes,
        platform.mouse.move,
        platform.mouse.click,
        platform.window.focusWindow,
        platform.window.snapWindow,
        platform.window.resizeWindow,
        platform.window.getActiveWindowContext,
        platform.process.launchApp,
        platform.process.runCommand,
        platform.clipboard.setText,
        platform.clipboard.getText,
        platform.http.request,
      ];
      for (const method of platformMethods) {
        expect(method).not.toHaveBeenCalled();
      }
    },
  );

  it("returns an honest deterministic plan for unresolved branches and loops", async () => {
    const platform = createPlatform();
    const engine = createEngine(platform, [
      {
        id: "collection",
        name: "Test",
        isSystem: false,
        workflows: [
          {
            id: "workflow",
            name: "Branch and loop",
            variables: [{ id: "runtime-count", name: "Runtime count", type: "number" }],
            entryOpId: "if",
            ops: [
              {
                id: "if",
                kind: "if",
                inputs: { condition: { type: "context", path: "window.title" } },
                nextTrue: "loop",
                nextFalse: "read",
              },
              {
                id: "loop",
                kind: "loop",
                inputs: { count: { type: "var", varId: "runtime-count" } },
                nextLoop: "keys",
                next: "read",
              },
              { id: "keys", kind: "key_sequence", next: "loop" },
              { id: "read", kind: "clipboard_get" },
            ],
          },
        ],
        buttons: [
          {
            id: "button",
            title: "Run workflow",
            icon: "default",
            triggers: [],
            context: { type: "global" },
            isEnabled: true,
            workflow: { id: "workflow" },
          },
        ],
      },
    ]);
    await engine.load();

    const result = await engine.executeButton("button", { mode: "simulate" });

    expect(result.valid).toBe(true);
    expect(result.requiredCapabilities).toEqual([
      "keyboard.input",
      "clipboard.read",
      "window.inspect",
    ]);
    expect(result.plannedOperations).toEqual([
      { opId: "if", kind: "if", path: "definite" },
      { opId: "loop", kind: "loop", path: "conditional" },
      { opId: "read", kind: "clipboard_get", path: "conditional" },
      { opId: "keys", kind: "key_sequence", path: "loop" },
    ]);
    expect(platform.window.getActiveWindowContext).not.toHaveBeenCalled();
  });

  it("returns structured workflow issues without platform side effects", async () => {
    const platform = createPlatform();
    const engine = createEngine(platform, [
      {
        id: "collection",
        name: "Test",
        isSystem: false,
        workflows: [
          {
            id: "workflow",
            name: "Invalid",
            variables: [],
            entryOpId: "unknown",
            ops: [{ id: "unknown", kind: "mystery" }],
          },
        ],
        buttons: [
          {
            id: "button",
            title: "Invalid workflow",
            icon: "default",
            triggers: [],
            context: { type: "global" },
            isEnabled: true,
            workflow: { id: "workflow" },
          },
        ],
      },
    ]);
    await engine.load();

    const result = await engine.executeButton("button", { mode: "validate" });

    expect(result.valid).toBe(false);
    expect(result.validationIssues).toEqual([
      {
        code: "workflow.unsupported_operation",
        message: "Unsupported op kind: mystery",
        opId: "unknown",
      },
    ]);
    expect(result.plannedOperations).toEqual([]);
    expect(platform.window.getActiveWindowContext).not.toHaveBeenCalled();
  });

  it("fails step mode clearly without invoking the platform", async () => {
    const platform = createPlatform();
    const engine = createEngine(platform);
    await engine.load();

    await expect(
      engine.executeButton("button", { mode: "step" }),
    ).rejects.toThrow('Execution mode "step" is not implemented yet');
    expect(platform.window.getActiveWindowContext).not.toHaveBeenCalled();
  });
});
