import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Button } from "../src/lib/core";
import type { ButtonEngine } from "../src/lib/engine";
import type {
  LiveAuthorizationResult,
  LiveAuthorizationSnapshot,
} from "../src/lib/security";

type GlobalHotkeyEvent = { payload: unknown };
type GlobalHotkeyHandler = (event: GlobalHotkeyEvent) => void;
type ProjectContextHandler = (
  projectTag: string | number | null | undefined,
) => void;

const mocks = vi.hoisted(() => ({
  initializeWorkflowButtonsIntegrations: vi.fn(),
  createButtonEngine: vi.fn(),
  getActiveWindowContext: vi.fn(),
  subscribeToProjectContext: vi.fn(),
  resolveAuthorizedHotkeyTrigger: vi.fn(),
  syncAuthorizedGlobalHotkeys: vi.fn(),
  invoke: vi.fn(),
  listen: vi.fn(),
  globalHotkeyHandlers: [] as GlobalHotkeyHandler[],
  globalUnlisteners: [] as Array<ReturnType<typeof vi.fn>>,
  projectContextHandlers: [] as ProjectContextHandler[],
  projectUnlisteners: [] as Array<ReturnType<typeof vi.fn>>,
  wbLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../src/lib/nw-bridge", () => ({
  createButtonEngine: mocks.createButtonEngine,
  getActiveWindowContext: mocks.getActiveWindowContext,
  initializeWorkflowButtonsIntegrations:
    mocks.initializeWorkflowButtonsIntegrations,
  resolveAuthorizedHotkeyTrigger: mocks.resolveAuthorizedHotkeyTrigger,
  syncAuthorizedGlobalHotkeys: mocks.syncAuthorizedGlobalHotkeys,
  subscribeToProjectContext: mocks.subscribeToProjectContext,
  wbLogger: mocks.wbLogger,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

import {
  notifyAuthorizationInputsChanged,
} from "../src/lib/security/authorization-change-events";
import { WorkflowAuthorizationError } from "../src/lib/security";
import { useWorkflowButtonsRuntime } from "../src/lib/runtime/useWorkflowButtonsRuntime";
import { CapabilityGrantService } from "../src/services/capabilityGrantService";

const REVISION_A = `wb1:${"a".repeat(64)}`;
const REVISION_B = `wb1:${"b".repeat(64)}`;
const HOTKEY_A = "CTRL+ALT+H";
const HOTKEY_B = "CTRL+ALT+J";

type AuthorizationState =
  | "approved"
  | "missing"
  | "revoked"
  | "stale"
  | "malformed";

interface MutableEngineState {
  button?: Button;
  subjectType?: LiveAuthorizationSnapshot["subjectType"];
  subjectId?: string;
  revisionHash: string;
  authorization: AuthorizationState;
  requiredCapabilities: LiveAuthorizationSnapshot["requiredCapabilities"];
  selectionError?: Error;
}

interface EngineHarness {
  state: MutableEngineState;
  engine: ButtonEngine;
  load: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  getCollections: ReturnType<typeof vi.fn>;
  getLiveAuthorizationSelection: ReturnType<typeof vi.fn>;
  executeButton: ReturnType<typeof vi.fn>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function createButton(
  hotkey = HOTKEY_A,
  context: Button["context"] = { type: "global" },
): Button {
  return {
    id: "button-hotkey",
    title: "Harmless hotkey",
    icon: "default",
    triggers: [{ type: "hotkey", hotkey }],
    context,
    isEnabled: true,
    actions: [{ type: "delay", ms: 1 }],
  };
}

function snapshotFor(
  state: MutableEngineState,
  button: Button,
): LiveAuthorizationSnapshot {
  return {
    subjectType: state.subjectType ?? "button-actions",
    subjectId: state.subjectId ?? button.id,
    displayName: button.title,
    revisionHash: state.revisionHash,
    requiredCapabilities: [...state.requiredCapabilities],
  };
}

function authorizationFor(
  state: MutableEngineState,
  button: Button,
): LiveAuthorizationResult {
  const snapshot = snapshotFor(state, button);
  if (state.authorization === "approved") {
    return {
      status: "approved",
      snapshot,
      grant: {
        schemaVersion: 1,
        id: `grant-${state.revisionHash.slice(-4)}`,
        subjectType: snapshot.subjectType,
        subjectId: snapshot.subjectId,
        revisionHash: snapshot.revisionHash,
        capabilities: [...snapshot.requiredCapabilities],
        approvedAt: "2026-07-23T12:00:00.000Z",
        source: "local-user",
      },
    };
  }

  const details = {
    missing: {
      code: "WORKFLOW_APPROVAL_REQUIRED" as const,
      reason: "missing" as const,
    },
    revoked: {
      code: "WORKFLOW_GRANT_REVOKED" as const,
      reason: "revoked" as const,
    },
    stale: {
      code: "WORKFLOW_GRANT_STALE" as const,
      reason: "stale" as const,
    },
    malformed: {
      code: "WORKFLOW_GRANT_MALFORMED" as const,
      reason: "malformed" as const,
    },
  }[state.authorization];

  return {
    status: "approval_required",
    ...details,
    snapshot,
    missingCapabilities: [...snapshot.requiredCapabilities],
  };
}

function createEngineHarness(
  overrides: Partial<MutableEngineState> = {},
): EngineHarness {
  const state: MutableEngineState = {
    button: createButton(),
    revisionHash: REVISION_A,
    authorization: "approved",
    requiredCapabilities: ["hotkey.global"],
    ...overrides,
  };
  const load = vi.fn(async () => undefined);
  const reload = vi.fn(async () => undefined);
  const getCollections = vi.fn(async () => [
    {
      id: "collection-hotkeys",
      name: "Hotkeys",
      isSystem: false,
      workflows: [],
      buttons: state.button ? [structuredClone(state.button)] : [],
    },
  ]);
  const getLiveAuthorizationSelection = vi.fn(async (buttonId: string) => {
    if (state.selectionError) throw state.selectionError;
    if (!state.button || state.button.id !== buttonId) {
      throw new Error(`Button not found: ${buttonId}`);
    }
    const button = structuredClone(state.button);
    return {
      button,
      authorization: authorizationFor(state, button),
    };
  });
  const executeButton = vi.fn(async () => undefined);
  const engine = {
    load,
    reload,
    getCollections,
    getLiveAuthorizationSelection,
    executeButton,
  } as unknown as ButtonEngine;

  return {
    state,
    engine,
    load,
    reload,
    getCollections,
    getLiveAuthorizationSelection,
    executeButton,
  };
}

function RuntimeHarness(): null {
  useWorkflowButtonsRuntime();
  return null;
}

function mountRuntime(harness: EngineHarness) {
  mocks.createButtonEngine.mockReturnValue(harness.engine);
  mocks.resolveAuthorizedHotkeyTrigger.mockImplementation(async () => {
    const button = harness.state.button;
    if (!button) throw { code: "CONTEXT_MISMATCH" };
    const authorization = authorizationFor(harness.state, button);
    if (authorization.status !== "approved") {
      throw { code: authorization.code };
    }
    return {
      buttonId: button.id,
      subjectType: authorization.snapshot.subjectType,
      subjectId: authorization.snapshot.subjectId,
      revisionHash: authorization.snapshot.revisionHash,
      grantId: authorization.grant.id,
      capabilities: [...authorization.snapshot.requiredCapabilities],
    };
  });
  return render(<RuntimeHarness />);
}

function mountRuntimeStrict(harness: EngineHarness) {
  mocks.createButtonEngine.mockReturnValue(harness.engine);
  mocks.resolveAuthorizedHotkeyTrigger.mockImplementation(async () => {
    const button = harness.state.button;
    if (!button) throw { code: "CONTEXT_MISMATCH" };
    const authorization = authorizationFor(harness.state, button);
    if (authorization.status !== "approved") {
      throw { code: authorization.code };
    }
    return {
      buttonId: button.id,
      subjectType: authorization.snapshot.subjectType,
      subjectId: authorization.snapshot.subjectId,
      revisionHash: authorization.snapshot.revisionHash,
      grantId: authorization.grant.id,
      capabilities: [...authorization.snapshot.requiredCapabilities],
    };
  });
  return render(
    <StrictMode>
      <RuntimeHarness />
    </StrictMode>,
  );
}

async function flushPromiseTurns(turns = 40): Promise<void> {
  await act(async () => {
    for (let index = 0; index < turns; index += 1) {
      await Promise.resolve();
    }
  });
}

async function expectNativeHotkeys(
  _hotkeys: string[],
  expectedCallCount = 1,
): Promise<void> {
  await waitFor(() => {
    expect(mocks.invoke).toHaveBeenCalledTimes(expectedCallCount);
    expect(mocks.invoke).toHaveBeenLastCalledWith(
      "sync_authorized_global_hotkeys",
    );
  });
}

async function settleListenerCount(expectedCallCount: number): Promise<void> {
  await waitFor(() => {
    expect(mocks.listen).toHaveBeenCalledTimes(expectedCallCount);
  });
}

function signalAuthorizationChange(): void {
  act(() => {
    notifyAuthorizationInputsChanged();
  });
}

let testClock = 0;
let dateNowSpy: ReturnType<typeof vi.spyOn> | undefined;

describe("Workflow Buttons runtime global-hotkey lifecycle", () => {
  beforeEach(() => {
    testClock += 61_001;
    dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(testClock);
    vi.stubEnv("WB_ALLOW_GLOBAL_HOTKEYS", "1");
    vi.stubEnv("VITE_WB_ALLOW_GLOBAL_HOTKEYS", "1");

    mocks.globalHotkeyHandlers.length = 0;
    mocks.globalUnlisteners.length = 0;
    mocks.projectContextHandlers.length = 0;
    mocks.projectUnlisteners.length = 0;

    mocks.initializeWorkflowButtonsIntegrations
      .mockReset()
      .mockResolvedValue(undefined);
    mocks.createButtonEngine.mockReset();
    mocks.getActiveWindowContext
      .mockReset()
      .mockResolvedValue({ processName: "target.exe" });
    mocks.invoke.mockReset().mockResolvedValue(undefined);
    mocks.resolveAuthorizedHotkeyTrigger.mockReset();
    mocks.syncAuthorizedGlobalHotkeys
      .mockReset()
      .mockImplementation(() => mocks.invoke("sync_authorized_global_hotkeys"));
    mocks.listen.mockReset().mockImplementation(
      async (_eventName: string, handler: GlobalHotkeyHandler) => {
        const unlisten = vi.fn();
        mocks.globalHotkeyHandlers.push(handler);
        mocks.globalUnlisteners.push(unlisten);
        return unlisten;
      },
    );
    mocks.subscribeToProjectContext
      .mockReset()
      .mockImplementation((handler: ProjectContextHandler) => {
        const unsubscribe = vi.fn();
        mocks.projectContextHandlers.push(handler);
        mocks.projectUnlisteners.push(unsubscribe);
        return unsubscribe;
      });
    for (const method of Object.values(mocks.wbLogger)) method.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    dateNowSpy?.mockRestore();
    dateNowSpy = undefined;
    vi.unstubAllEnvs();
  });

  it("waits for engine readiness before registering native hotkeys", async () => {
    const load = deferred<void>();
    const harness = createEngineHarness();
    harness.load.mockImplementationOnce(() => load.promise);

    mountRuntime(harness);

    await waitFor(() => expect(harness.load).toHaveBeenCalledOnce());
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.listen).not.toHaveBeenCalled();

    await act(async () => {
      load.resolve(undefined);
      await load.promise;
    });

    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);
  });

  it("creates one engine and one effective native listener under Strict Mode", async () => {
    const harness = createEngineHarness();
    const view = mountRuntimeStrict(harness);

    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);
    expect(
      mocks.initializeWorkflowButtonsIntegrations,
    ).toHaveBeenCalledOnce();
    expect(mocks.createButtonEngine).toHaveBeenCalledOnce();
    expect(harness.load).toHaveBeenCalledOnce();

    act(() => {
      for (const handler of mocks.globalHotkeyHandlers) {
        handler({ payload: HOTKEY_A });
      }
    });
    await waitFor(() => expect(harness.executeButton).toHaveBeenCalledOnce());

    view.unmount();
    expect(mocks.globalUnlisteners[0]).toHaveBeenCalledOnce();
  });

  it("synchronizes an exact empty array when no revision is approved", async () => {
    const harness = createEngineHarness({ authorization: "missing" });

    mountRuntime(harness);

    await expectNativeHotkeys([]);
    await settleListenerCount(1);
    expect(harness.executeButton).not.toHaveBeenCalled();
  });

  it("refreshes registration after an exact grant is approved", async () => {
    const harness = createEngineHarness({ authorization: "missing" });
    mountRuntime(harness);
    await expectNativeHotkeys([]);
    await settleListenerCount(1);

    harness.state.authorization = "approved";
    signalAuthorizationChange();

    await expectNativeHotkeys([HOTKEY_A], 2);
    await settleListenerCount(2);
    expect(mocks.globalUnlisteners[0]).toHaveBeenCalledOnce();
  });

  it("clears registration after revocation and denies the revoked trigger", async () => {
    const harness = createEngineHarness();
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);

    harness.state.authorization = "revoked";
    signalAuthorizationChange();

    await expectNativeHotkeys([], 2);
    await settleListenerCount(2);
    const resolverCalls = mocks.resolveAuthorizedHotkeyTrigger.mock.calls.length;
    act(() => {
      mocks.globalHotkeyHandlers.at(-1)?.({ payload: HOTKEY_A });
    });
    await waitFor(() =>
      expect(mocks.resolveAuthorizedHotkeyTrigger.mock.calls.length).toBeGreaterThan(
        resolverCalls,
      ),
    );
    expect(harness.executeButton).not.toHaveBeenCalled();
    expect(mocks.getActiveWindowContext).not.toHaveBeenCalled();
  });

  it("clears an edited hotkey until the new revision is approved", async () => {
    const harness = createEngineHarness();
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);

    harness.state.button = createButton(HOTKEY_B);
    harness.state.revisionHash = REVISION_B;
    harness.state.authorization = "stale";
    signalAuthorizationChange();
    await expectNativeHotkeys([], 2);

    harness.state.authorization = "approved";
    signalAuthorizationChange();
    await expectNativeHotkeys([HOTKEY_B], 3);
  });

  it("keeps layout-only approval valid but clears after a material edit", async () => {
    const harness = createEngineHarness({
      button: {
        ...createButton(),
        workflow: { id: "workflow-hotkey" },
        actions: [{ type: "delay", ms: 99 }],
      },
      subjectType: "workflow",
      subjectId: "workflow-hotkey",
    });
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);

    harness.state.button = {
      ...harness.state.button!,
      style: { color: "#334155" },
    };
    signalAuthorizationChange();
    await settleListenerCount(2);
    // Rust owns unchanged-set detection; a layout-only refresh still asks it
    // to rederive the set without giving the WebView authority.
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    act(() => {
      mocks.globalHotkeyHandlers.at(-1)?.({ payload: HOTKEY_A });
    });
    await waitFor(() =>
      expect(harness.executeButton).toHaveBeenCalledOnce(),
    );
    expect(harness.executeButton).toHaveBeenCalledWith(
      "button-hotkey",
      expect.objectContaining({
        expectedAuthorizationSnapshot: expect.objectContaining({
          revisionHash: REVISION_A,
        }),
      }),
    );

    harness.state.revisionHash = REVISION_B;
    harness.state.requiredCapabilities = [
      "clipboard.write",
      "hotkey.global",
    ];
    harness.state.authorization = "stale";
    signalAuthorizationChange();
    await expectNativeHotkeys([], 2);
  });

  it("removes native and change listeners on unmount", async () => {
    const harness = createEngineHarness();
    const view = mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);

    view.unmount();

    expect(mocks.globalUnlisteners[0]).toHaveBeenCalledOnce();
    expect(mocks.projectUnlisteners[0]).toHaveBeenCalledOnce();
    signalAuthorizationChange();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.listen).toHaveBeenCalledTimes(1);
  });

  it("immediately cleans up a listener that resolves after unmount", async () => {
    const lateListen = deferred<() => void>();
    const lateUnlisten = vi.fn();
    mocks.listen.mockImplementationOnce(
      (_eventName: string, handler: GlobalHotkeyHandler) => {
        mocks.globalHotkeyHandlers.push(handler);
        return lateListen.promise;
      },
    );
    const harness = createEngineHarness();
    const view = mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);

    view.unmount();
    expect(lateUnlisten).not.toHaveBeenCalled();

    await act(async () => {
      lateListen.resolve(lateUnlisten);
      await lateListen.promise;
    });

    await waitFor(() => expect(lateUnlisten).toHaveBeenCalledOnce());
  });

  it("does not let a replaced pending listener block or execute after a newer refresh", async () => {
    const lateListen = deferred<() => void>();
    const lateUnlisten = vi.fn();
    mocks.listen.mockImplementationOnce(
      (_eventName: string, handler: GlobalHotkeyHandler) => {
        mocks.globalHotkeyHandlers.push(handler);
        return lateListen.promise;
      },
    );
    const harness = createEngineHarness();
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);

    harness.state.button = createButton(HOTKEY_B);
    harness.state.revisionHash = REVISION_B;
    signalAuthorizationChange();

    await expectNativeHotkeys([HOTKEY_B], 2);
    await settleListenerCount(2);
    act(() => {
      mocks.globalHotkeyHandlers[0]?.({ payload: HOTKEY_A });
    });
    expect(harness.executeButton).not.toHaveBeenCalled();

    await act(async () => {
      lateListen.resolve(lateUnlisten);
      await lateListen.promise;
    });
    await waitFor(() => expect(lateUnlisten).toHaveBeenCalledOnce());
  });

  it("serializes overlapping native writes so the newest registration wins", async () => {
    const firstWrite = deferred<unknown>();
    mocks.invoke
      .mockImplementationOnce(() => firstWrite.promise)
      .mockResolvedValue(undefined);
    const harness = createEngineHarness();
    mountRuntime(harness);

    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
    harness.state.button = createButton(HOTKEY_B);
    harness.state.revisionHash = REVISION_B;
    signalAuthorizationChange();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstWrite.resolve(undefined);
      await firstWrite.promise;
    });

    await expectNativeHotkeys([HOTKEY_B], 2);
    expect(mocks.invoke.mock.calls.every((call) => call.length === 1)).toBe(true);
  });

  it("reapplies the prior desired set after a superseded native write completes", async () => {
    const harness = createEngineHarness();
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);

    const staleWrite = deferred<unknown>();
    mocks.invoke
      .mockImplementationOnce(() => staleWrite.promise)
      .mockResolvedValue(undefined);

    harness.state.button = createButton(HOTKEY_B);
    harness.state.revisionHash = REVISION_B;
    signalAuthorizationChange();
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
    expect(mocks.invoke).toHaveBeenLastCalledWith(
      "sync_authorized_global_hotkeys",
    );

    harness.state.button = createButton(HOTKEY_A);
    harness.state.revisionHash = REVISION_A;
    signalAuthorizationChange();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(2);

    await act(async () => {
      staleWrite.resolve(undefined);
      await staleWrite.promise;
    });

    await expectNativeHotkeys([HOTKEY_A], 3);
    expect(mocks.invoke.mock.calls.every((call) => call.length === 1)).toBe(true);
  });

  it("delegates registration without WebView candidate computation", async () => {
    const harness = createEngineHarness();
    mountRuntime(harness);

    await expectNativeHotkeys([HOTKEY_A]);
    expect(harness.reload).not.toHaveBeenCalled();
    expect(harness.getCollections).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("retries the latest full set after both limiter and opaque native rejection", async () => {
    const harness = createEngineHarness();
    const view = mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);

    const intermediateHotkeys = [
      "CTRL+ALT+B",
      "CTRL+ALT+C",
      "CTRL+ALT+D",
      "CTRL+ALT+E",
    ];
    for (const [index, hotkey] of intermediateHotkeys.entries()) {
      harness.state.button = createButton(hotkey);
      harness.state.revisionHash =
        `wb1:${(index + 11).toString(16).repeat(64)}`;
      signalAuthorizationChange();
      await expectNativeHotkeys([hotkey], index + 2);
    }
    expect(mocks.invoke).toHaveBeenCalledTimes(5);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    dateNowSpy?.mockImplementation(() => testClock);

    const finalHotkey = "CTRL+ALT+F";
    const nativeSecret = "sentinel native bridge detail";
    mocks.invoke
      .mockRejectedValueOnce(new Error(nativeSecret))
      .mockResolvedValue(undefined);
    harness.state.button = createButton(finalHotkey);
    harness.state.revisionHash = `wb1:${"f".repeat(64)}`;
    signalAuthorizationChange();
    await flushPromiseTurns();

    // Rust owns rate limiting; the frontend makes the attempt and retries only
    // the opaque bridge failure with bounded backoff.
    expect(mocks.invoke).toHaveBeenCalledTimes(6);
    expect(vi.getTimerCount()).toBe(1);

    testClock += 1_000;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flushPromiseTurns();

    expect(mocks.invoke).toHaveBeenCalledTimes(7);
    expect(JSON.stringify(mocks.wbLogger.warn.mock.calls)).not.toContain(
      nativeSecret,
    );
    expect(mocks.invoke).toHaveBeenLastCalledWith(
      "sync_authorized_global_hotkeys",
    );
    expect(vi.getTimerCount()).toBe(0);

    view.unmount();
    vi.useRealTimers();
  });

  it("uses the latest project tag for a stable local hotkey listener", async () => {
    const harness = createEngineHarness();
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);
    await waitFor(() =>
      expect(mocks.projectContextHandlers).toHaveLength(1),
    );

    act(() => {
      mocks.projectContextHandlers[0]?.("project-42");
    });
    fireEvent.keyDown(window, {
      key: "h",
      ctrlKey: true,
      altKey: true,
    });

    await waitFor(() => expect(harness.executeButton).toHaveBeenCalledOnce());
    expect(harness.executeButton).toHaveBeenCalledWith(
      "button-hotkey",
      expect.objectContaining({
        projectTagId: "project-42",
        expectedAuthorizationSnapshot: expect.objectContaining({
          revisionHash: REVISION_A,
        }),
      }),
    );
  });

  it("denies missing approval before active-window inspection or execution", async () => {
    const contextualButton = createButton(HOTKEY_A, {
      type: "app",
      match: { processName: "target.exe" },
    });
    const harness = createEngineHarness({
      button: contextualButton,
      authorization: "missing",
      requiredCapabilities: ["window.inspect", "hotkey.global"],
    });
    mountRuntime(harness);
    await expectNativeHotkeys([]);
    await settleListenerCount(1);

    const resolverCalls = mocks.resolveAuthorizedHotkeyTrigger.mock.calls.length;
    act(() => {
      mocks.globalHotkeyHandlers[0]?.({ payload: HOTKEY_A });
    });

    await waitFor(() =>
      expect(mocks.resolveAuthorizedHotkeyTrigger.mock.calls.length).toBeGreaterThan(
        resolverCalls,
      ),
    );
    expect(mocks.getActiveWindowContext).not.toHaveBeenCalled();
    expect(harness.executeButton).not.toHaveBeenCalled();
    expect(mocks.wbLogger.warn).toHaveBeenCalledWith(
      "Global hotkey execution failed",
      expect.objectContaining({
        source: "global_hotkey",
        code: "WORKFLOW_APPROVAL_REQUIRED",
      }),
    );
  });

  it("logs only stable metadata when a global-hotkey authorization fails", async () => {
    const harness = createEngineHarness();
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);
    await settleListenerCount(1);

    const secret = "sentinel-secret workflow payload";
    harness.state.selectionError = new WorkflowAuthorizationError(
      "WORKFLOW_GRANT_REVOKED",
      secret,
    );
    act(() => {
      mocks.globalHotkeyHandlers[0]?.({ payload: HOTKEY_A });
    });

    await waitFor(() =>
      expect(mocks.wbLogger.warn).toHaveBeenCalledWith(
        "Global hotkey execution failed",
        {
          source: "global_hotkey",
          errorName: "WorkflowAuthorizationError",
          code: "WORKFLOW_GRANT_REVOKED",
        },
      ),
    );
    expect(JSON.stringify(mocks.wbLogger.warn.mock.calls)).not.toContain(secret);
    expect(harness.executeButton).not.toHaveBeenCalled();
  });

  it("does not refresh when a persisted approval mutation fails", async () => {
    const harness = createEngineHarness();
    mountRuntime(harness);
    await expectNativeHotkeys([HOTKEY_A]);

    const service = new CapabilityGrantService({
      getDb: () => ({
        getSetting: async () => null,
        setSetting: async () => {
          throw new Error("Core DB write failed");
        },
      }),
      createId: () => "grant-failed",
      now: () => "2026-07-23T12:00:00.000Z",
    });

    await expect(
      service.approveGrant({
        subjectType: "button-actions",
        subjectId: "button-hotkey",
        revisionHash: REVISION_A,
        capabilities: ["hotkey.global"],
      }),
    ).rejects.toThrow("Core DB write failed");
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.listen).toHaveBeenCalledTimes(1);
  });

  it.each([
    "HOTKEY_REGISTRATION_DENIED",
    "HOTKEY_REGISTRATION_AMBIGUOUS",
  ] as const)(
    "does not retry the stable native %s decision until authorization changes",
    async (code) => {
      const harness = createEngineHarness();
      mocks.syncAuthorizedGlobalHotkeys.mockRejectedValueOnce({
        code,
        message: "sentinel native detail",
      });
      mountRuntime(harness);

      await settleListenerCount(1);
      await flushPromiseTurns();
      expect(mocks.syncAuthorizedGlobalHotkeys).toHaveBeenCalledOnce();
      expect(JSON.stringify(mocks.wbLogger.warn.mock.calls)).not.toContain(
        "sentinel native detail",
      );

      signalAuthorizationChange();
      await waitFor(() =>
        expect(mocks.syncAuthorizedGlobalHotkeys).toHaveBeenCalledTimes(2),
      );
    },
  );
});
