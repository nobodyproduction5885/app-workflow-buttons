import { describe, expect, it, vi } from "vitest";
import type {
  PlatformAPI,
  RuntimeAppContext,
} from "../src/lib/engine/interfaces";
import {
  WorkflowOpError,
  WorkflowRunner,
} from "../src/lib/engine/workflow-runner";
import { NativeExecutionError } from "../src/lib/security";
import { loadWindowsSmokeFixtureDefinition } from "../src/lib/acceptance/windows-smoke-fixtures";

const context: RuntimeAppContext = {
  processName: "Workflow Buttons.exe",
  executionId: "execution-smoke-123",
};

function platformFixture(): PlatformAPI {
  return {
    keyboard: {
      sendKeystrokes: vi.fn(async () => undefined),
      sendKeyChord: vi.fn(async () => undefined),
    },
    mouse: {
      move: vi.fn(async () => undefined),
      click: vi.fn(async () => undefined),
    },
    window: {
      focusWindow: vi.fn(async () => undefined),
      snapWindow: vi.fn(async () => undefined),
      resizeWindow: vi.fn(async () => undefined),
      getActiveWindowContext: vi.fn(async () => context),
      assertBoundTarget: vi.fn(async () => undefined),
    },
    process: {
      launchApp: vi.fn(async () => undefined),
      launchWindowTarget: vi.fn(async () => ({ processId: 4242 })),
      runCommand: vi.fn(async () => undefined),
    },
    clipboard: {
      setText: vi.fn(async () => undefined),
      getText: vi.fn(async () => ""),
    },
    http: {
      request: vi.fn(async () => ({ status: 200, body: null, headers: {} })),
    },
    image: {
      findTemplate: vi.fn(async () => null),
      findTemplateInFiles: vi.fn(async () => ({
        status: "ok",
        position: { x: 76, y: 64, confidence: 1 },
        targetWidth: 24,
        targetHeight: 24,
        sceneWidth: 128,
        sceneHeight: 96,
      })),
    },
  };
}

async function fixtureWorkflow(name: string) {
  const fixture = await loadWindowsSmokeFixtureDefinition();
  return fixture.records.find((record) => record.file === name)!.workflow;
}

describe("Notepad smoke runner behavior", () => {
  it("binds the launched process, types the exact execution marker, and verifies exact clipboard equality", async () => {
    const platform = platformFixture();
    let marker = "";
    vi.mocked(platform.keyboard.sendKeystrokes).mockImplementation(
      async (value) => {
        marker = value;
      },
    );
    vi.mocked(platform.clipboard.getText).mockImplementation(async () => marker);

    await new WorkflowRunner(platform).run(
      await fixtureWorkflow("notepad.json"),
      context,
    );

    expect(platform.process.launchWindowTarget).toHaveBeenCalledWith(
      "notepad.exe",
      undefined,
      { processName: "notepad.exe" },
      30_000,
    );
    expect(marker).toBe("WB-SMOKE:execution-smoke-123");
    expect(platform.keyboard.sendKeyChord).toHaveBeenNthCalledWith(
      1,
      "CTRL+A",
    );
    expect(platform.keyboard.sendKeyChord).toHaveBeenNthCalledWith(
      2,
      "CTRL+C",
    );
    expect(platform.window.focusWindow).not.toHaveBeenCalled();
    expect(platform.process.launchApp).not.toHaveBeenCalled();
  });

  it.each([
    ["stale", "WB-SMOKE:another-execution"],
    ["partial", "WB-SMOKE:execution-smoke"],
    ["whitespace", "WB-SMOKE:execution-smoke-123\r\n"],
    ["case", "wb-smoke:execution-smoke-123"],
  ])("rejects %s clipboard content with one stable code", async (_name, value) => {
    const platform = platformFixture();
    vi.mocked(platform.clipboard.getText).mockResolvedValue(value);

    await expect(
      new WorkflowRunner(platform).run(
        await fixtureWorkflow("notepad.json"),
        context,
      ),
    ).rejects.toMatchObject({ code: "ASSERTION_FAILED" });
  });

  it("denies target mismatch before input with no arbitrary-foreground fallback", async () => {
    const platform = platformFixture();
    vi.mocked(platform.process.launchWindowTarget!).mockRejectedValue(
      new NativeExecutionError(
        "TARGET_AMBIGUOUS",
        "More than one launched target window matched.",
      ),
    );

    await expect(
      new WorkflowRunner(platform).run(
        await fixtureWorkflow("notepad.json"),
        context,
      ),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "TARGET_AMBIGUOUS" }),
    });
    expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(platform.keyboard.sendKeyChord).not.toHaveBeenCalled();
    expect(platform.window.focusWindow).not.toHaveBeenCalled();
  });

  it("stops when the exact target is lost during input", async () => {
    const platform = platformFixture();
    vi.mocked(platform.keyboard.sendKeyChord!).mockRejectedValueOnce(
      new NativeExecutionError(
        "CONTEXT_MISMATCH",
        "The bound target was lost.",
      ),
    );

    await expect(
      new WorkflowRunner(platform).run(
        await fixtureWorkflow("notepad.json"),
        context,
      ),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "CONTEXT_MISMATCH" }),
    });
    expect(platform.clipboard.getText).not.toHaveBeenCalled();
  });

  it("cancels before input and before verification", async () => {
    const workflow = await fixtureWorkflow("notepad.json");
    for (const opKind of ["key_sequence", "assert_equal"]) {
      const platform = platformFixture();
      await expect(
        new WorkflowRunner(platform).run(workflow, context, {
          shouldAbort: (operation) => operation.kind === opKind,
        }),
      ).rejects.toMatchObject({ code: "CANCELLED" });
      if (opKind === "key_sequence") {
        expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
      }
    }
  });

  it("returns a typed bounded timeout", async () => {
    const platform = platformFixture();
    await expect(
      new WorkflowRunner(platform).run(
        await fixtureWorkflow("notepad.json"),
        context,
        undefined,
        { timeoutMs: 5, cancelPollMs: 1 },
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("logs only comparison metadata on mismatch", async () => {
    const platform = platformFixture();
    const privateClipboard = "private-clipboard-sentinel";
    vi.mocked(platform.clipboard.getText).mockResolvedValue(privateClipboard);
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const consoleWarn = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    try {
      await expect(
        new WorkflowRunner(platform).run(
          await fixtureWorkflow("notepad.json"),
          context,
        ),
      ).rejects.toBeInstanceOf(WorkflowOpError);
      expect(JSON.stringify(consoleLog.mock.calls)).not.toContain(
        privateClipboard,
      );
      expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain(
        privateClipboard,
      );
      expect(consoleLog).toHaveBeenCalledWith(
        "[WARN] workflow_assertion_failed",
        expect.objectContaining({
          meta: expect.objectContaining({
            equal: false,
            actualLength: privateClipboard.length,
            mismatchCode: "ASSERTION_FAILED",
          }),
        }),
      );
    } finally {
      consoleLog.mockRestore();
      consoleWarn.mockRestore();
    }
  });
});

describe("Notepad cancellation control fixture", () => {
  it("fails closed on a lost bound target before its terminal noop or any input", async () => {
    const platform = platformFixture();
    const started: string[] = [];
    const workflow = structuredClone(await fixtureWorkflow("notepad-control.json"));
    const wait = workflow.ops.find((operation) => operation.kind === "wait");
    wait!.inputs = { ms: { type: "literal", value: 0 } };
    vi.mocked(platform.window.assertBoundTarget!).mockRejectedValue(
      new NativeExecutionError(
        "CONTEXT_MISMATCH",
        "The exact bound target is no longer foreground.",
      ),
    );

    await expect(
      new WorkflowRunner(platform).run(workflow, context, {
        onOpStart: (operation) => started.push(operation.id),
      }),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "CONTEXT_MISMATCH" }),
    });

    expect(platform.window.assertBoundTarget).toHaveBeenCalledOnce();
    expect(started).toEqual([
      "notepad-control-launch-bind",
      "notepad-control-wait",
      "notepad-control-assert-bound-target",
    ]);
    expect(started).not.toContain("notepad-control-final-noop");
    expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(platform.keyboard.sendKeyChord).not.toHaveBeenCalled();
    expect(platform.mouse.move).not.toHaveBeenCalled();
    expect(platform.mouse.click).not.toHaveBeenCalled();
    expect(platform.clipboard.getText).not.toHaveBeenCalled();
  });

  it("binds only its direct launch and cancels during the persisted wait before its terminal noop", async () => {
    const platform = platformFixture();
    const started: string[] = [];
    let waitChecks = 0;

    await expect(
      new WorkflowRunner(platform).run(
        await fixtureWorkflow("notepad-control.json"),
        context,
        {
          onOpStart: (operation) => {
            started.push(operation.id);
          },
          shouldAbort: (operation) => {
            if (operation.kind !== "wait") return false;
            waitChecks += 1;
            return waitChecks >= 2;
          },
        },
        { timeoutMs: 30_000, cancelPollMs: 25 },
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });

    expect(platform.process.launchWindowTarget).toHaveBeenCalledWith(
      "notepad.exe",
      undefined,
      { processName: "notepad.exe" },
      10_000,
      { terminateOnSessionEnd: true },
    );
    expect(started).toEqual([
      "notepad-control-launch-bind",
      "notepad-control-wait",
    ]);
    expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(platform.keyboard.sendKeyChord).not.toHaveBeenCalled();
    expect(platform.clipboard.getText).not.toHaveBeenCalled();
  });

  it("reaches a typed timeout during the bounded wait before the terminal noop", async () => {
    const platform = platformFixture();
    const started: string[] = [];
    const workflow = await fixtureWorkflow("notepad-control.json");
    let signalWait!: () => void;
    const waitStarted = new Promise<void>((resolve) => { signalWait = resolve; });
    vi.useFakeTimers();
    try {
      const execution = new WorkflowRunner(platform).run(
        workflow,
        context,
        { onOpStart: (operation) => {
          started.push(operation.id);
          if (operation.kind === "wait") signalWait();
        } },
        { timeoutMs: 5, cancelPollMs: 1 },
      );
      const timedOut = expect(execution).rejects.toMatchObject({ code: "TIMEOUT" });
      await waitStarted;
      // Keep the real 5 ms contract, advancing just past its strict deadline
      // only after the bounded wait begins. Host scheduling is not the subject.
      await vi.advanceTimersByTimeAsync(6);
      await timedOut;

      expect(started).toContain("notepad-control-launch-bind");
      expect(started).toContain("notepad-control-wait");
      expect(started).not.toContain("notepad-control-final-noop");
      expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
      expect(platform.clipboard.getText).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("file-backed image smoke runner behavior", () => {
  it("returns deterministic success metadata without input fallback", async () => {
    const platform = platformFixture();
    await new WorkflowRunner(platform).run(
      await fixtureWorkflow("image-success.json"),
      context,
    );

    expect(platform.image?.findTemplateInFiles).toHaveBeenCalledWith(
      "tests/fixtures/windows-smoke-v1/assets/target.png",
      "tests/fixtures/windows-smoke-v1/assets/scene.png",
      { threshold: 0.99, timeoutMs: 30_000 },
    );
    expect(platform.mouse.move).not.toHaveBeenCalled();
    expect(platform.mouse.click).not.toHaveBeenCalled();
    expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("clamps the attended image window to the exact execution deadline", async () => {
    const platform = platformFixture();
    const workflow = structuredClone(
      await fixtureWorkflow("image-success.json"),
    );
    const started: string[] = [];
    const imageOperation = workflow.ops.find(
      (operation) => operation.id === "image-success-match",
    )!;
    imageOperation.next = "image-success-later-noop";
    workflow.ops.push({
      id: "image-success-later-noop",
      kind: "noop",
      next: null,
    });
    vi.mocked(platform.image!.findTemplateInFiles!).mockImplementation(
      async (_targetPath, _scenePath, options) => {
        expect(options.timeoutMs).toBeGreaterThan(0);
        expect(options.timeoutMs).toBeLessThanOrEqual(5_000);
        expect(options.timeoutMs).toBeLessThan(30_000);
        throw new NativeExecutionError("TIMEOUT");
      },
    );

    await expect(
      new WorkflowRunner(platform).run(
        workflow,
        context,
        { onOpStart: (operation) => started.push(operation.id) },
        { timeoutMs: 5_000 },
      ),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "TIMEOUT" }),
    });

    expect(platform.image?.findTemplateInFiles).toHaveBeenCalledOnce();
    expect(started).toEqual(["image-success-match"]);
    expect(started).not.toContain("image-success-later-noop");
  });

  it("returns typed not-found without click, input, or coordinate fallback", async () => {
    const platform = platformFixture();
    vi.mocked(platform.image!.findTemplateInFiles!).mockResolvedValue({
      status: "not_found",
    });

    await expect(
      new WorkflowRunner(platform).run(
        await fixtureWorkflow("image-not-found.json"),
        context,
      ),
    ).rejects.toMatchObject({ code: "IMAGE_NOT_FOUND" });
    expect(platform.mouse.move).not.toHaveBeenCalled();
    expect(platform.mouse.click).not.toHaveBeenCalled();
    expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
  });

  it("preserves typed helper timeout and cancellation cleanup errors", async () => {
    for (const code of ["TIMEOUT", "SESSION_CANCELLED"] as const) {
      const platform = platformFixture();
      vi.mocked(platform.image!.findTemplateInFiles!).mockRejectedValue(
        new NativeExecutionError(code),
      );
      await expect(
        new WorkflowRunner(platform).run(
          await fixtureWorkflow("image-success.json"),
          context,
        ),
      ).rejects.toMatchObject({
        cause: expect.objectContaining({ code }),
      });
    }
  });
});
