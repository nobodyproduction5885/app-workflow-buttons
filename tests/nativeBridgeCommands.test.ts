import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  createPlatformApi,
  resolveAuthorizedHotkeyTrigger,
  syncAuthorizedGlobalHotkeys,
} from "../src/lib/nw-bridge";
import type {
  BeginNativeSessionRequest,
  NativeExecutionAuthorization,
} from "../src/lib/security";

const request: BeginNativeSessionRequest = {
  executionId: "execution-bridge",
  expectedButtonId: "button-bridge",
  subjectType: "button-actions",
  subjectId: "button-bridge",
  expectedRevisionHash: `wb1:${"a".repeat(64)}`,
  expectedGrantId: "grant-bridge",
  expectedCapabilities: ["window.inspect"],
  triggerSource: "tool",
};

const authorization: NativeExecutionAuthorization = {
  executionId: request.executionId,
  sessionToken: "t".repeat(43),
};

beforeEach(() => {
  invoke.mockReset();
});

afterEach(() => {
  delete process.env.WB_ALLOW_PROCESS_EXEC;
  delete process.env.WB_ALLOW_WINDOW_AUTOMATION;
  delete process.env.WB_ALLOWED_LAUNCH_APPS;
  delete process.env.WB_ALLOWED_COMMANDS;
  delete process.env.WB_PY_IMAGE_HELPER;
});

describe("native bridge command envelopes", () => {
  it("uses Rust-owned hotkey resolution and caller-list-free synchronization", async () => {
    invoke
      .mockResolvedValueOnce({
        buttonId: request.expectedButtonId,
        subjectType: request.subjectType,
        subjectId: request.subjectId,
        revisionHash: request.expectedRevisionHash,
        grantId: request.expectedGrantId,
        capabilities: request.expectedCapabilities,
      })
      .mockResolvedValueOnce(["CTRL+ALT+F23"]);

    await resolveAuthorizedHotkeyTrigger("CTRL+ALT+F23");
    await syncAuthorizedGlobalHotkeys();

    expect(invoke).toHaveBeenNthCalledWith(
      1,
      "resolve_authorized_hotkey_trigger",
      { combination: "CTRL+ALT+F23" },
    );
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      "sync_authorized_global_hotkeys",
      undefined,
    );
  });

  it("passes one session envelope through lifecycle and native wrappers", async () => {
    const platform = createPlatformApi();
    const response = {
      executionId: request.executionId,
      buttonId: request.expectedButtonId,
      sessionToken: authorization.sessionToken,
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      revisionHash: request.expectedRevisionHash,
      grantId: request.expectedGrantId,
      capabilities: request.expectedCapabilities,
      expiresInMs: 120_000,
      maxNativeCalls: 500,
    };
    const status = {
      ...response,
      sessionToken: undefined,
      triggerSource: request.triggerSource,
      createdAgoMs: 1,
      remainingNativeCalls: 499,
      cancelled: false,
    };
    invoke
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({
        process_name: "Code.exe",
        window_title: "Issue #6",
      });

    await platform.nativeSessions!.begin(request);
    await platform.nativeSessions!.status(authorization);
    await platform.nativeSessions!.revalidate(authorization);
    await platform.nativeSessions!.cancel(authorization);
    await platform.nativeSessions!.close(authorization);
    const bound = platform.withNativeAuthorization!(authorization);
    await expect(bound.window.getActiveWindowContext()).resolves.toMatchObject({
      processName: "Code.exe",
      windowTitle: "Issue #6",
    });

    for (const [command, args] of [
      ["begin_authorized_execution_session", { request }],
      ["get_authorized_execution_session_status", { authorization }],
      ["revalidate_authorized_execution_session", { authorization }],
      ["cancel_authorized_execution_session", { authorization }],
      ["close_authorized_execution_session", { authorization }],
      ["get_active_window_context", { authorization }],
    ] as const) {
      expect(invoke).toHaveBeenCalledWith(command, args);
    }
  });

  it("uses exact launch/bind and key-chord command envelopes", async () => {
    process.env.WB_ALLOW_PROCESS_EXEC = "1";
    process.env.WB_ALLOW_WINDOW_AUTOMATION = "1";
    process.env.WB_ALLOWED_LAUNCH_APPS = "notepad.exe";
    const bound = createPlatformApi(authorization);
    invoke
      .mockResolvedValueOnce({ process_id: 4242 })
      .mockResolvedValueOnce(undefined);

    await expect(
      bound.process.launchWindowTarget!(
        "notepad.exe",
        [],
        { processName: "notepad.exe" },
        10_000,
      ),
    ).resolves.toEqual({ processId: 4242 });
    await bound.keyboard.sendKeyChord!("CTRL+C");

    expect(invoke).toHaveBeenNthCalledWith(1, "launch_window_target", {
      authorization,
      payload: {
        path: "notepad.exe",
        args: [],
        match_window: {
          process_name: "notepad.exe",
          title_contains: undefined,
          class_name_contains: undefined,
        },
        timeout_ms: 10_000,
      },
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "send_key_chord", {
      authorization,
      chord: "CTRL+C",
    });
  });

  it("sends owned-child cleanup only when the exact workflow opts in", async () => {
    process.env.WB_ALLOW_PROCESS_EXEC = "1";
    process.env.WB_ALLOW_WINDOW_AUTOMATION = "1";
    process.env.WB_ALLOWED_LAUNCH_APPS = "notepad.exe";
    const bound = createPlatformApi(authorization);
    invoke.mockResolvedValueOnce({ process_id: 4242 });

    await expect(
      bound.process.launchWindowTarget!(
        "notepad.exe",
        ["/new"],
        { processName: "notepad.exe", titleContains: "Untitled" },
        10_000,
        { terminateOnSessionEnd: true },
      ),
    ).resolves.toEqual({ processId: 4242 });

    expect(invoke).toHaveBeenCalledWith("launch_window_target", {
      authorization,
      payload: {
        path: "notepad.exe",
        args: ["/new"],
        match_window: {
          process_name: "notepad.exe",
          title_contains: "Untitled",
          class_name_contains: undefined,
        },
        timeout_ms: 10_000,
        terminate_on_session_end: true,
      },
    });
  });

  it("asserts the exact bound target without requesting target metadata", async () => {
    const bound = createPlatformApi(authorization);
    invoke.mockResolvedValueOnce(undefined);

    await expect(bound.window.assertBoundTarget!()).resolves.toBeUndefined();

    expect(invoke).toHaveBeenCalledWith("assert_bound_target", {
      authorization,
    });
  });

  it("matches repository files through the bounded helper without screen capture", async () => {
    process.env.WB_ALLOW_PROCESS_EXEC = "1";
    process.env.WB_ALLOWED_COMMANDS = "python";
    process.env.WB_PY_IMAGE_HELPER = "scripts/image_recognizer.py";
    const bound = createPlatformApi(authorization);
    invoke.mockResolvedValueOnce({
      stdout: JSON.stringify({
        status: "ok",
        x: 76,
        y: 64,
        confidence: 1,
        targetWidth: 24,
        targetHeight: 24,
        sceneWidth: 128,
        sceneHeight: 96,
      }),
      stderr: "",
      exit_code: 0,
    });

    await expect(
      bound.image!.findTemplateInFiles!(
        "tests/fixtures/windows-smoke-v1/assets/target.png",
        "tests/fixtures/windows-smoke-v1/assets/scene.png",
        { threshold: 0.99, timeoutMs: 5000 },
      ),
    ).resolves.toMatchObject({
      status: "ok",
      position: { x: 76, y: 64, confidence: 1 },
      targetWidth: 24,
      sceneWidth: 128,
    });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      "run_command_capture",
      expect.objectContaining({
        authorization,
        payload: expect.objectContaining({
          command: "python",
          args: [
            "scripts/image_recognizer.py",
            "--mode",
            "cli",
            expect.stringContaining(
              '"scene":{"kind":"file","path":"tests/fixtures/windows-smoke-v1/assets/scene.png"}',
            ),
          ],
          shell: false,
          timeout_ms: 5000,
        }),
      }),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "capture_screen",
      expect.anything(),
    );
  });
});
