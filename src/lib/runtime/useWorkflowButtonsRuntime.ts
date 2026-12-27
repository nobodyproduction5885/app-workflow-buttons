import { useEffect, useRef, useState } from "react";
import type { Button } from "../core";
import {
  createButtonEngine,
  initializeWorkflowButtonsIntegrations,
  resolveAuthorizedHotkeyTrigger as resolveNativeHotkeyTrigger,
  syncAuthorizedGlobalHotkeys as syncNativeGlobalHotkeys,
  subscribeToProjectContext,
  wbLogger,
} from "../nw-bridge";
import type { ButtonEngine } from "../engine/engine";
import {
  getAuthorizationInputsVersion,
  isAuthorizationInputsMutationInProgress,
  NATIVE_EXECUTION_ERROR_CODES,
  safeLogErrorName,
  snapshotsMatch,
  subscribeToAuthorizationInputChanges,
  type LiveAuthorizationResult,
  type LiveAuthorizationSnapshot,
} from "../security";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

const LIVE_AUTHORIZATION_ERROR_CODES = new Set([
  "WORKFLOW_APPROVAL_REQUIRED",
  "WORKFLOW_GRANT_STALE",
  "WORKFLOW_GRANT_REVOKED",
  "WORKFLOW_GRANT_MALFORMED",
  "WORKFLOW_REVISION_CHANGED",
  ...NATIVE_EXECUTION_ERROR_CODES,
]);

export function runtimeErrorMetadata(error: unknown): {
  errorName: string;
  code?: string;
} {
  const candidateName = safeLogErrorName(error);
  const candidateCode =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    LIVE_AUTHORIZATION_ERROR_CODES.has(error.code)
      ? error.code
      : undefined;
  return candidateCode
    ? { errorName: candidateName, code: candidateCode }
    : { errorName: candidateName };
}

export function logRuntimeFailure(
  message: string,
  source: "runtime_init" | "hotkey" | "global_hotkey" | "global_hotkey_init",
  error: unknown,
): void {
  wbLogger.warn(message, {
    source,
    ...runtimeErrorMetadata(error),
  });
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || !(target as HTMLElement).closest) return false;
  const el = (target as HTMLElement).closest(
    "input, textarea, [contenteditable='true']",
  );
  return Boolean(el);
}

function normalizeHotkey(ev: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (ev.ctrlKey) parts.push("Ctrl");
  if (ev.altKey) parts.push("Alt");
  if (ev.metaKey) parts.push("Meta");
  if (ev.shiftKey) parts.push("Shift");

  const key = ev.key?.length === 1 ? ev.key.toUpperCase() : ev.key;
  if (!key) return null;

  // Skip pure modifier presses
  if (["Control", "Shift", "Alt", "Meta"].includes(key)) return null;

  parts.push(key);
  return parts.join("+");
}

function logAuthorizationDenial(
  source: "hotkey" | "global_hotkey",
  buttonId: string,
  authorization: Exclude<LiveAuthorizationResult, { status: "approved" }>,
): void {
  if (authorization.status === "invalid") {
    wbLogger.warn("Workflow trigger denied", {
      source,
      buttonId,
      code: "WORKFLOW_INVALID",
    });
    return;
  }
  wbLogger.warn("Workflow trigger denied", {
    source,
    buttonId,
    code: authorization.code,
    subjectId: authorization.snapshot.subjectId,
    revisionHash: authorization.snapshot.revisionHash,
    missingCapabilities: authorization.missingCapabilities,
  });
}

type ApprovedHotkeySelection = {
  button: Button;
  snapshot: LiveAuthorizationSnapshot;
  grantId: string;
};

function logHotkeyRevisionChange(
  source: "hotkey" | "global_hotkey",
  buttonId: string,
  snapshot: LiveAuthorizationSnapshot,
): void {
  wbLogger.warn("Workflow trigger denied", {
    source,
    buttonId,
    code: "WORKFLOW_REVISION_CHANGED",
    subjectId: snapshot.subjectId,
    revisionHash: snapshot.revisionHash,
  });
}

async function getFreshApprovedHotkeySelection(
  engine: ButtonEngine,
  buttonId: string,
  source: "hotkey" | "global_hotkey",
  expectedSnapshot?: LiveAuthorizationSnapshot,
): Promise<ApprovedHotkeySelection | undefined> {
  const initial = await engine.getLiveAuthorizationSelection(buttonId);
  if (initial.authorization.status !== "approved") {
    logAuthorizationDenial(source, buttonId, initial.authorization);
    return undefined;
  }

  // Re-resolve the immutable stored subject immediately before returning a
  // candidate that can trigger context inspection or native registration.
  const current = await engine.getLiveAuthorizationSelection(buttonId);
  if (current.authorization.status !== "approved") {
    logAuthorizationDenial(source, buttonId, current.authorization);
    return undefined;
  }
  if (
    !snapshotsMatch(
      initial.authorization.snapshot,
      current.authorization.snapshot,
    ) ||
    (expectedSnapshot &&
      !snapshotsMatch(expectedSnapshot, current.authorization.snapshot))
  ) {
    logHotkeyRevisionChange(
      source,
      buttonId,
      current.authorization.snapshot,
    );
    return undefined;
  }

  return {
    button: current.button,
    snapshot: current.authorization.snapshot,
    grantId: current.authorization.grant.id,
  };
}

export async function resolveApprovedHotkeyMatch(
  engine: ButtonEngine,
  combo: string,
  source: "hotkey" | "global_hotkey",
  resolveTrigger = resolveNativeHotkeyTrigger,
): Promise<ApprovedHotkeySelection | undefined> {
  const authorizationInputsVersion = getAuthorizationInputsVersion();
  const authorizationInputsAreUnstable = () =>
    isAuthorizationInputsMutationInProgress() ||
    getAuthorizationInputsVersion() !== authorizationInputsVersion;
  const denyUnstableCandidates = (
    candidates: ApprovedHotkeySelection[],
  ): boolean => {
    if (!authorizationInputsAreUnstable()) return false;
    for (const candidate of candidates) {
      logHotkeyRevisionChange(source, candidate.button.id, candidate.snapshot);
    }
    return true;
  };

  const resolved = await resolveTrigger(combo);
  const current = await getFreshApprovedHotkeySelection(
    engine,
    resolved.buttonId,
    source,
  );
  if (!current || denyUnstableCandidates([current])) return undefined;
  const capabilitiesMatch =
    current.snapshot.requiredCapabilities.length ===
      resolved.capabilities.length &&
    current.snapshot.requiredCapabilities.every(
      (capability, index) => capability === resolved.capabilities[index],
    );
  if (
    current.button.id !== resolved.buttonId ||
    current.snapshot.subjectType !== resolved.subjectType ||
    current.snapshot.subjectId !== resolved.subjectId ||
    current.snapshot.revisionHash !== resolved.revisionHash ||
    current.grantId !== resolved.grantId ||
    !capabilitiesMatch
  ) {
    logHotkeyRevisionChange(source, current.button.id, current.snapshot);
    return undefined;
  }
  return current;
}

const GLOBAL_HOTKEY_RETRY_BASE_MS = 1_000;
const GLOBAL_HOTKEY_RETRY_MAX_MS = 60_000;

export function useWorkflowButtonsRuntime(): void {
  const engineRef = useRef<ButtonEngine | null>(null);
  const projectTagIdRef = useRef<string | null>(null);
  const engineLoadPromiseRef = useRef<Promise<ButtonEngine> | null>(null);
  const registrationGenerationRef = useRef(0);
  const registrationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const registrationRetryTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const registrationRetryAttemptRef = useRef(0);
  const [engineReady, setEngineReady] = useState(false);
  const [authorizationRegistrationEpoch, setAuthorizationRegistrationEpoch] =
    useState(0);
  const [projectTagId, setProjectTagId] = useState<string | null>(null);

  // Boot orchestrator/widgets registration and load engine once
  useEffect(() => {
    let active = true;
    let initializedEngine: ButtonEngine | null = null;

    engineLoadPromiseRef.current ??= (async () => {
      await initializeWorkflowButtonsIntegrations();
      const engine = createButtonEngine();
      await engine.load();
      return engine;
    })();

    void engineLoadPromiseRef.current
      .then((engine) => {
        if (active) {
          initializedEngine = engine;
          engineRef.current = engine;
          setEngineReady(true);
          wbLogger.info("Workflow Buttons runtime initialized");
        }
      })
      .catch((error: unknown) => {
        if (active) {
          logRuntimeFailure(
            "Failed to initialize Workflow Buttons runtime",
            "runtime_init",
            error,
          );
        }
      });

    return () => {
      active = false;
      if (engineRef.current === initializedEngine) {
        engineRef.current = null;
      }
    };
  }, []);

  useEffect(
    () =>
      subscribeToAuthorizationInputChanges(() => {
        setAuthorizationRegistrationEpoch((epoch) => epoch + 1);
      }),
    [],
  );

  // Track project context from Hub
  useEffect(() => {
    const unsubscribe = subscribeToProjectContext((projectTag) => {
      const nextProjectTagId = projectTag != null ? String(projectTag) : null;
      projectTagIdRef.current = nextProjectTagId;
      setProjectTagId(nextProjectTagId);
    });
    return () => unsubscribe();
  }, []);

  // Hotkey listener
  useEffect(() => {
    const handler = (ev: KeyboardEvent) => {
      // Ignore when typing into inputs to avoid hijacking shortcuts
      if (isTypingTarget(ev.target)) return;

      const combo = normalizeHotkey(ev);
      if (!combo) return;

      const engine = engineRef.current;
      if (!engine) return;

      void (async () => {
        try {
          const match = await resolveApprovedHotkeyMatch(
            engine,
            combo,
            "hotkey",
          );
          if (!match) return;

          wbLogger.info("Hotkey matched, executing button", {
            buttonId: match.button.id,
            combo,
          });
          await engine.executeButton(match.button.id, {
            projectTagId: projectTagIdRef.current ?? undefined,
            expectedAuthorizationSnapshot: match.snapshot,
            expectedGrantId: match.grantId,
            triggerSource: "hotkey",
          });
        } catch (error) {
          logRuntimeFailure("Hotkey execution failed", "hotkey", error);
        }
      })();
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // OS-global hotkeys (Tauri) — emits even when app is not focused.
  useEffect(() => {
    if (!engineReady) return;

    const generation = ++registrationGenerationRef.current;
    let cancelled = false;
    let unlisten: UnlistenFn | null = null;

    const isCurrent = () =>
      !cancelled && registrationGenerationRef.current === generation;

    const scheduleRetry = (delayMs: number): void => {
      if (!isCurrent()) return;
      if (registrationRetryTimerRef.current !== null) {
        clearTimeout(registrationRetryTimerRef.current);
      }
      registrationRetryTimerRef.current = setTimeout(() => {
        registrationRetryTimerRef.current = null;
        setAuthorizationRegistrationEpoch((epoch) => epoch + 1);
      }, Math.max(1, delayMs));
    };

    const scheduleBackoffRetry = (): void => {
      const exponent = Math.min(registrationRetryAttemptRef.current, 6);
      registrationRetryAttemptRef.current += 1;
      scheduleRetry(
        Math.min(
          GLOBAL_HOTKEY_RETRY_BASE_MS * 2 ** exponent,
          GLOBAL_HOTKEY_RETRY_MAX_MS,
        ),
      );
    };

    const synchronizeNative = async (): Promise<boolean> => {
      if (!isCurrent()) return false;

      try {
        if (isAuthorizationInputsMutationInProgress()) {
          scheduleBackoffRetry();
          return false;
        }
        const authorizationInputsVersion = getAuthorizationInputsVersion();
        await syncNativeGlobalHotkeys();
        if (
          !isCurrent() ||
          isAuthorizationInputsMutationInProgress() ||
          getAuthorizationInputsVersion() !== authorizationInputsVersion
        ) {
          if (isCurrent()) scheduleBackoffRetry();
          return false;
        }
        return isCurrent();
      } catch (error) {
        const code =
          error &&
          typeof error === "object" &&
          "code" in error &&
          typeof error.code === "string"
            ? error.code
            : undefined;
        const stableNativeDecision =
          code === "HOTKEY_REGISTRATION_DENIED" ||
          code === "HOTKEY_REGISTRATION_AMBIGUOUS";
        if (isCurrent()) {
          if (!stableNativeDecision) {
            scheduleBackoffRetry();
          }
          logRuntimeFailure(
            stableNativeDecision
              ? "Global hotkey registration was not expanded"
              : "Global hotkey bridge unavailable",
            "global_hotkey_init",
            error,
          );
        }
        // Denial or ambiguity still leaves Rust's safely reduced registration
        // set active, so the event listener must remain installed.
        return stableNativeDecision && isCurrent();
      }
    };

    const queued = registrationQueueRef.current.then(
      synchronizeNative,
      synchronizeNative,
    );
    registrationQueueRef.current = queued.then(
      () => undefined,
      () => undefined,
    );
    void queued.then(async (synchronized) => {
      if (!synchronized || !isCurrent()) return;

      try {
        const nextUnlisten = await listen<string>(
          "wb:global_hotkey",
          (event) => {
            if (!isCurrent()) return;

            const raw = String(event.payload ?? "").trim();
            if (!raw) return;
            const combo = raw.toUpperCase();

            const currentEngine = engineRef.current;
            if (!currentEngine) return;

            void (async () => {
              try {
                const match = await resolveApprovedHotkeyMatch(
                  currentEngine,
                  combo,
                  "global_hotkey",
                );
                if (!match) return;

                wbLogger.info("Global hotkey matched, executing button", {
                  buttonId: match.button.id,
                  combo,
                });
                await currentEngine.executeButton(match.button.id, {
                  projectTagId: projectTagIdRef.current ?? undefined,
                  expectedAuthorizationSnapshot: match.snapshot,
                  expectedGrantId: match.grantId,
                  triggerSource: "hotkey",
                });
              } catch (error) {
                logRuntimeFailure(
                  "Global hotkey execution failed",
                  "global_hotkey",
                  error,
                );
              }
            })();
          },
        );

        if (!isCurrent()) {
          nextUnlisten();
          return;
        }
        unlisten = nextUnlisten;
        registrationRetryAttemptRef.current = 0;
      } catch (error) {
        if (isCurrent()) {
          scheduleBackoffRetry();
          logRuntimeFailure(
            "Global hotkey bridge unavailable",
            "global_hotkey_init",
            error,
          );
        }
      }
    });

    return () => {
      cancelled = true;
      if (registrationGenerationRef.current === generation) {
        registrationGenerationRef.current += 1;
      }
      if (registrationRetryTimerRef.current !== null) {
        clearTimeout(registrationRetryTimerRef.current);
        registrationRetryTimerRef.current = null;
      }
      if (unlisten) {
        const stopListening = unlisten;
        unlisten = null;
        void stopListening();
      }
    };
  }, [authorizationRegistrationEpoch, engineReady, projectTagId]);
}
