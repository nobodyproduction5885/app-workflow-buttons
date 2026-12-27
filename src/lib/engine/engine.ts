import type {
  PlatformAPI,
  IButtonStore,
  IEventLogger,
  IPatternMiner,
  IButtonEngine,
  RuntimeAppContext,
  ExecutionOptions,
  SuggestedButton,
} from "./interfaces";
import type { Button, ButtonCollection } from "../core";
import { WorkflowOpError, WorkflowRunner } from "./workflow-runner";
import type { Workflow } from "../core";
import {
  appendWorkflowLog,
  completeWorkflowJob,
  createWorkflowJob,
  generateWorkflowJobId,
  isWorkflowJobCancellationRequested,
  WorkflowExecutionIdentityError,
} from "../job-monitor-bridge";
import { WorkflowService } from "../../services/workflowService";
import type { WorkflowExecutionContext } from "../../types/workflow";
import { normalizeExecutionMode } from "./execution-mode";
import {
  buildExecutionPreflight,
  type ExecutionPreflightMode,
  type ExecutionPreflightResult,
} from "./preflight";
import type { ICapabilityGrantService } from "../../services/capabilityGrantService";
import { getCapabilityGrantService } from "../../services/capabilityGrantService";
import {
  WorkflowGrantMalformedError,
  authorizationResultError,
  deriveExecutableRevision,
  getAuthorizationInputsVersion,
  isAuthorizationInputsMutationInProgress,
  snapshotsMatch,
  subscribeToAuthorizationInputChanges,
  WorkflowRevisionChangedError,
  NativeExecutionError,
  nativeSessionResponseMatches,
  nativeSessionStatusMatches,
  type BeginNativeSessionRequest,
  type NativeExecutionAuthorization,
  type LiveAuthorizationResult,
  type LiveAuthorizationSnapshot,
  type WorkflowCapabilityGrant,
} from "../security";
import { matchesButtonContext } from "./context-match";
import {
  DEFAULT_EXECUTION_TIMEOUT_MS,
  resolveExecutionCancelPollMs,
  resolveExecutionTimeoutMs,
} from "./execution-timeout";
import { registerActiveExecution } from "./execution-control";
import { ExecutionPersistenceError } from "../storage/execution-record";

type WorkflowAttempt = {
  jobId: string;
  execution: WorkflowExecutionContext;
  workflow: Workflow | undefined;
};

type ExecutionDefaults = {
  timeoutMs: number;
  maxSteps: number;
  cancelPollMs: number;
};

const DEFAULT_EXECUTION_OPTIONS: ExecutionDefaults = {
  // Preserve the established omission behavior. Per-execution input is
  // validated below; no application-wide configuration silently changes a
  // live request that omitted its own timeout.
  timeoutMs: DEFAULT_EXECUTION_TIMEOUT_MS,
  maxSteps: 500,
  cancelPollMs: 200,
};

export class ButtonEngine implements IButtonEngine {
  private collections: ButtonCollection[] = [];

  constructor(
    private readonly platform: PlatformAPI,
    private readonly store: IButtonStore,
    private readonly eventLogger: IEventLogger,
    private readonly patternMiner: IPatternMiner,
    private readonly grantService: ICapabilityGrantService =
      getCapabilityGrantService(),
    private readonly executionDefaults: ExecutionDefaults =
      DEFAULT_EXECUTION_OPTIONS,
  ) {
  }

  async load(): Promise<void> {
    this.collections = await this.store.getCollections();
  }

  async reload(): Promise<void> {
    await this.load();
  }

  async getCollections(): Promise<ButtonCollection[]> {
    return this.collections;
  }

  async getActiveButtons(ctx: RuntimeAppContext): Promise<Button[]> {
    return this.collections
      .flatMap((c) => c.buttons ?? [])
      .filter(
        (btn) =>
          matchesButtonContext(btn.context, ctx) && (btn.isEnabled ?? true),
      );
  }

  async executeButton(
    buttonId: string,
    options: ExecutionOptions & { mode: ExecutionPreflightMode },
  ): Promise<ExecutionPreflightResult>;
  async executeButton(
    buttonId: string,
    options?: ExecutionOptions,
  ): Promise<ExecutionPreflightResult | void>;
  async executeButton(
    buttonId: string,
    options?: ExecutionOptions,
  ): Promise<ExecutionPreflightResult | void> {
    const mode = normalizeExecutionMode(options);
    if (mode === "validate" || mode === "simulate") {
      const button = this.findButton(buttonId);
      if (!button) throw new Error(`Button not found: ${buttonId}`);
      const workflow = button.workflow
        ? this.findWorkflow(button.workflow.id)
        : undefined;
      return buildExecutionPreflight(button, workflow, mode);
    }
    if (mode === "step") {
      throw new Error('Execution mode "step" is not implemented yet');
    }
    // Reject malformed input before authorization, persistence, or the native
    // prompt. The resolved value is the single budget for this live run.
    const requestedTimeoutMs = options?.timeoutMs;
    const executionTimeoutMs = resolveExecutionTimeoutMs(
      requestedTimeoutMs === undefined
        ? this.executionDefaults.timeoutMs
        : requestedTimeoutMs,
    );
    const requestedCancelPollMs = options?.cancelPollMs;
    const cancelPollMs = resolveExecutionCancelPollMs(
      requestedCancelPollMs === undefined
        ? this.executionDefaults.cancelPollMs
        : requestedCancelPollMs,
    );

    const initialSubject = await this.resolveStoredSubject(buttonId);
    const initialAuthorization = await this.authorizeSubject(
      initialSubject.button,
      initialSubject.workflow,
    );
    if (initialAuthorization.status !== "approved") {
      throw authorizationResultError(initialAuthorization);
    }

    // Resolve a second immutable store snapshot and authorize that exact pair
    // immediately before any live side effect. Concurrent reloads can replace
    // the engine cache, but cannot swap the objects selected for this run.
    const finalAuthorizationInputsVersion = getAuthorizationInputsVersion();
    const authorizationInputsAreUnstable = () =>
      isAuthorizationInputsMutationInProgress() ||
      getAuthorizationInputsVersion() !== finalAuthorizationInputsVersion;
    if (authorizationInputsAreUnstable()) {
      throw this.revisionChangedError(initialAuthorization.snapshot);
    }
    const currentSubject = await this.resolveStoredSubject(buttonId);
    const currentAuthorization = await this.authorizeSubject(
      currentSubject.button,
      currentSubject.workflow,
    );
    if (authorizationInputsAreUnstable()) {
      throw this.revisionChangedError(
        currentAuthorization.status === "invalid"
          ? initialAuthorization.snapshot
          : currentAuthorization.snapshot,
      );
    }
    if (currentAuthorization.status !== "approved") {
      throw authorizationResultError(currentAuthorization);
    }
    if (
      !snapshotsMatch(
        initialAuthorization.snapshot,
        currentAuthorization.snapshot,
      )
    ) {
      throw this.revisionChangedError(currentAuthorization.snapshot);
    }

    // Re-resolve after the asynchronous hash and grant reads above. The
    // version check covers every successful app-local persistence mutation,
    // while this third immutable read also catches stores that changed
    // without going through the notification boundary.
    const verifiedSubject = await this.resolveStoredSubject(buttonId);
    const verifiedAuthorization = await this.authorizeSubject(
      verifiedSubject.button,
      verifiedSubject.workflow,
    );
    if (authorizationInputsAreUnstable()) {
      throw this.revisionChangedError(
        verifiedAuthorization.status === "invalid"
          ? currentAuthorization.snapshot
          : verifiedAuthorization.snapshot,
      );
    }
    if (verifiedAuthorization.status === "invalid") {
      throw authorizationResultError(verifiedAuthorization);
    }
    if (
      !snapshotsMatch(
        currentAuthorization.snapshot,
        verifiedAuthorization.snapshot,
      )
    ) {
      throw this.revisionChangedError(verifiedAuthorization.snapshot);
    }
    if (verifiedAuthorization.status !== "approved") {
      throw authorizationResultError(verifiedAuthorization);
    }
    if (
      options?.expectedAuthorizationSnapshot &&
      !snapshotsMatch(
        options.expectedAuthorizationSnapshot,
        verifiedAuthorization.snapshot,
      )
    ) {
      throw this.revisionChangedError(verifiedAuthorization.snapshot);
    }
    if (
      options?.expectedGrantId &&
      options.expectedGrantId !== verifiedAuthorization.grant.id
    ) {
      throw this.revisionChangedError(verifiedAuthorization.snapshot);
    }
    if (authorizationInputsAreUnstable()) {
      throw this.revisionChangedError(verifiedAuthorization.snapshot);
    }

    const authorization = verifiedAuthorization;
    const executionButton = verifiedSubject.button;
    const executionWorkflow = verifiedSubject.workflow;
    const executionId = options?.executionId ?? generateWorkflowJobId();
    const nativeSessions = this.platform.nativeSessions;
    const bindNativeAuthorization = this.platform.withNativeAuthorization;
    if (!nativeSessions || !bindNativeAuthorization) {
      throw new NativeExecutionError(
        "AUTHORIZATION_REQUIRED",
        "The native authorization host is unavailable.",
      );
    }
    const nativeRequest: BeginNativeSessionRequest = {
      executionId,
      expectedButtonId: executionButton.id,
      subjectType: authorization.snapshot.subjectType,
      subjectId: authorization.snapshot.subjectId,
      expectedRevisionHash: authorization.snapshot.revisionHash,
      expectedGrantId: authorization.grant.id,
      expectedCapabilities: authorization.snapshot.requiredCapabilities,
      triggerSource: options?.triggerSource ?? "button-list",
      requestedTtlMs: executionTimeoutMs,
      requestedMaxNativeCalls: Math.max(
        1,
        Math.min(options?.maxSteps ?? this.executionDefaults.maxSteps, 1_000),
      ),
    };
    const workflowAttempt = await this.createWorkflowAttempt(
        executionId,
        executionButton,
        executionWorkflow,
        authorization,
        options,
        executionTimeoutMs,
      );
    let workflowAttemptTerminal = false;
    let nativeResponse;
    try {
      nativeResponse = await nativeSessions.begin(nativeRequest);
    } catch (error) {
      if (workflowAttempt) {
        await this.recordPreRunWorkflowFailure(workflowAttempt, error);
        workflowAttemptTerminal = true;
      }
      throw error;
    }
    const cleanupAuthorization: NativeExecutionAuthorization | undefined =
      typeof nativeResponse.executionId === "string" &&
      nativeResponse.executionId.length > 0 &&
      nativeResponse.executionId.length <= 128 &&
      typeof nativeResponse.sessionToken === "string" &&
      nativeResponse.sessionToken.length >= 43 &&
      nativeResponse.sessionToken.length <= 512
        ? {
            executionId: nativeResponse.executionId,
            sessionToken: nativeResponse.sessionToken,
          }
        : undefined;
    if (!nativeSessionResponseMatches(nativeResponse, nativeRequest)) {
      if (cleanupAuthorization) {
        await nativeSessions
          .cancel(cleanupAuthorization)
          .catch(() => undefined);
        await nativeSessions.close(cleanupAuthorization).catch(() => undefined);
      }
      const error = new NativeExecutionError(
        "REVISION_MISMATCH",
        "The native host returned a different authorization snapshot.",
      );
      if (workflowAttempt) {
        await this.recordPreRunWorkflowFailure(workflowAttempt, error);
        workflowAttemptTerminal = true;
      }
      throw error;
    }
    // The native session is the authority for the live-runtime clock. Its
    // accepted TTL must exactly match the reviewed request, then every local
    // step consumes from this one deadline rather than receiving a new budget.
    const executionDeadlineAt = Date.now() + nativeResponse.expiresInMs;
    const remainingExecutionTimeoutMs = (): number => {
      const remaining = Math.floor(executionDeadlineAt - Date.now());
      if (remaining <= 0) {
        throw new NativeExecutionError("TIMEOUT", "Workflow timed out.");
      }
      return remaining;
    };
    const nativeAuthorization = cleanupAuthorization!;
    let livePlatform: PlatformAPI;
    try {
      livePlatform = bindNativeAuthorization(nativeAuthorization);
    } catch (error) {
      await nativeSessions.cancel(nativeAuthorization).catch(() => undefined);
      await nativeSessions.close(nativeAuthorization).catch(() => undefined);
      if (workflowAttempt) {
        await this.recordPreRunWorkflowFailure(workflowAttempt, error);
        workflowAttemptTerminal = true;
      }
      throw error;
    }

    let nativeCancelled = false;
    // Set by the exact active-execution cancellation closure even if a
    // persistence write or native transport subsequently fails. This is the
    // local fail-closed guard that prevents later operations in this run.
    let cancellationRequested = false;
    let authorityFailure: unknown;
    let authorityRevalidation = Promise.resolve();
    let lastAuthorityRevalidationAt = 0;
    const revalidateAuthority = async (): Promise<void> => {
      if (authorityFailure) return;
      try {
        lastAuthorityRevalidationAt = Date.now();
        const status = await nativeSessions.revalidate(nativeAuthorization);
        if (
          !nativeSessionStatusMatches(
            status,
            nativeRequest,
            nativeResponse.maxNativeCalls,
          )
        ) {
          throw new NativeExecutionError(
            status.cancelled ? "SESSION_CANCELLED" : "REVISION_MISMATCH",
            "The native session no longer matches the approved execution.",
          );
        }
      } catch (error) {
        authorityFailure = error;
        if (!nativeCancelled) {
          nativeCancelled = true;
          await nativeSessions
            .cancel(nativeAuthorization)
            .catch(() => undefined);
        }
      }
    };
    const queueAuthorityRevalidation = (force = false): void => {
      if (
        !force &&
        Date.now() - lastAuthorityRevalidationAt < 250
      ) {
        return;
      }
      authorityRevalidation = authorityRevalidation.then(
        revalidateAuthority,
        revalidateAuthority,
      );
    };
    const unsubscribeAuthorizationChanges =
      subscribeToAuthorizationInputChanges(() =>
        queueAuthorityRevalidation(true),
      );
    const assertAuthorityCurrent = async (poll = false): Promise<void> => {
      if (poll) queueAuthorityRevalidation();
      await authorityRevalidation;
      if (authorityFailure) throw authorityFailure;
      if (cancellationRequested) {
        throw new NativeExecutionError("SESSION_CANCELLED", "Execution cancelled.");
      }
    };
    const assertAuthorityCurrentNow = async (): Promise<void> => {
      queueAuthorityRevalidation(true);
      await assertAuthorityCurrent();
    };
    let unregisterActiveExecution: (() => void) | undefined;

    try {
      // Close the gap between Rust's post-consent re-read and this local
      // subscription. This check consumes no native-call budget.
      await revalidateAuthority();
      await assertAuthorityCurrent();
      unregisterActiveExecution = registerActiveExecution({
          kind: workflowAttempt.workflow ? "workflow" : "button-actions",
          executionId,
          buttonId: executionButton.id,
          workflowId: workflowAttempt.workflow?.id,
          displayName: executionWorkflow?.name ?? executionButton.title,
          revisionHash: authorization.snapshot.revisionHash,
          grantId: authorization.grant.id,
          requiredCapabilities: authorization.snapshot.requiredCapabilities,
          timeoutMs: executionTimeoutMs,
          cancelNativeSession: async () => {
            cancellationRequested = true;
            try {
              await nativeSessions.cancel(nativeAuthorization);
              nativeCancelled = true;
            } catch (error) {
              if (
                error instanceof NativeExecutionError &&
                (error.code === "SESSION_CANCELLED" ||
                  error.code === "SESSION_NOT_FOUND")
              ) {
                nativeCancelled = true;
                return;
              }
              throw error;
            }
          },
        });
      options?.onLiveAuthorized?.(
        structuredClone(authorization.snapshot),
        structuredClone(authorization.grant),
      );
      await assertAuthorityCurrentNow();
      remainingExecutionTimeoutMs();

      const initialWindowContext: RuntimeAppContext =
        authorization.snapshot.requiredCapabilities.includes("window.inspect")
          ? await livePlatform.window.getActiveWindowContext()
          : { processName: "" };
      const ctx: RuntimeAppContext = {
        ...initialWindowContext,
        executionId,
      };
      await assertAuthorityCurrentNow();
      remainingExecutionTimeoutMs();

      await this.eventLogger.log({
        type: "button_executed",
        timestamp: new Date().toISOString(),
        context: { processName: "", executionId },
        data: {
          buttonId,
          revisionHash: authorization.snapshot.revisionHash,
          grantId: authorization.grant.id,
          requiredCapabilities: authorization.snapshot.requiredCapabilities,
          nativeExecutionId: executionId,
        },
      });
      await assertAuthorityCurrentNow();
      remainingExecutionTimeoutMs();

      if (workflowAttempt.workflow) {
        const { execution, jobId, workflow } = workflowAttempt;
        await assertAuthorityCurrentNow();

      try {
        await new WorkflowRunner(livePlatform).run(
          workflow,
          ctx,
          {
            onOpStart: async (op, inputs) => {
              await appendWorkflowLog(jobId, "info", "op_start", {
                op: op.kind,
                inputCount: Object.keys(inputs).length,
              });
              await WorkflowService.updateExecution(execution.instanceId, {
                currentOpId: op.id,
              });
            },
            onOpSuccess: async (op, outputs) => {
              const imageMatch = this.safeFileImageMatchMetadata(op, outputs);
              await appendWorkflowLog(jobId, "info", "op_success", {
                op: op.kind,
                outputCount: Object.keys(outputs ?? {}).length,
                ...(imageMatch ? { imageMatch } : {}),
              });
            },
            onOpError: async (op, opError) => {
              await appendWorkflowLog(jobId, "error", "op_error", {
                op: op.kind,
                errorType: "operation_failed",
                errorCode: this.safeWorkflowErrorCode(opError),
              });
              await WorkflowService.updateExecution(execution.instanceId, {
                currentOpId: op.id,
              });
            },
            shouldAbort: async () => {
              await assertAuthorityCurrent(true).catch(() => undefined);
              return (
                cancellationRequested ||
                Boolean(authorityFailure) ||
                isWorkflowJobCancellationRequested(jobId)
              );
            },
          },
          {
            timeoutMs: remainingExecutionTimeoutMs(),
            maxSteps: options?.maxSteps ?? this.executionDefaults.maxSteps,
            cancelPollMs,
          },
        );
        if (cancellationRequested || await isWorkflowJobCancellationRequested(jobId)) {
          throw new WorkflowOpError(
            execution.instanceId,
            "workflow",
            "Workflow cancelled",
            undefined,
            "CANCELLED",
          );
        }
        await assertAuthorityCurrentNow();
        const committedStatus = await completeWorkflowJob(jobId, "success");
        if (!committedStatus) throw new ExecutionPersistenceError();
        if (committedStatus === "cancelled") {
          await appendWorkflowLog(jobId, "warn", "workflow_cancelled", {
            errorType: "cancelled",
          });
          await WorkflowService.updateExecution(execution.instanceId, {
            status: "cancelled",
            errorMessage: "Workflow cancelled",
          });
          workflowAttemptTerminal = true;
          return;
        }
        await appendWorkflowLog(jobId, "info", "workflow_completed", {
          buttonId: executionButton.id,
          workflowId: workflow.id,
        });
        await WorkflowService.updateExecution(execution.instanceId, {
          status: committedStatus,
        });
        workflowAttemptTerminal = true;
      } catch (err) {
        await authorityRevalidation;
        const nativeError = this.nativeExecutionErrorFrom(err);
        if (nativeError && this.isAuthorityTerminalCode(nativeError.code)) {
          authorityFailure ??= nativeError;
        }
        const workflowErrorCode = this.safeWorkflowErrorCode(err);
        const authorityNativeError = this.nativeExecutionErrorFrom(
          authorityFailure,
        );
        const jobCancellationRequested = await isWorkflowJobCancellationRequested(
          jobId,
        );
        const timedOut =
          workflowErrorCode === "TIMEOUT" ||
          nativeError?.code === "TIMEOUT" ||
          nativeError?.code === "SESSION_EXPIRED" ||
          authorityNativeError?.code === "TIMEOUT" ||
          authorityNativeError?.code === "SESSION_EXPIRED";
        const cancelled =
          !timedOut &&
          (cancellationRequested ||
            Boolean(authorityFailure) ||
            workflowErrorCode === "CANCELLED" ||
            jobCancellationRequested);
        const requestedTerminalStatus = cancelled
          ? "cancelled"
          : timedOut
            ? "timed_out"
            : "failed";
        const committedStatus = await completeWorkflowJob(
          jobId,
          requestedTerminalStatus === "cancelled"
            ? "cancelled"
            : requestedTerminalStatus === "timed_out"
              ? "timeout"
              : "error",
          authorityNativeError?.code ?? nativeError?.code ?? workflowErrorCode,
        );
        if (!committedStatus) throw new ExecutionPersistenceError();
        const finalStatus = committedStatus;
        const finalCancelled = finalStatus === "cancelled";
        const finalTimedOut = finalStatus === "timed_out";
        if (finalCancelled) {
          nativeCancelled = true;
          await nativeSessions.cancel(nativeAuthorization).catch(() => undefined);
        }
        await appendWorkflowLog(
          jobId,
          finalCancelled ? "warn" : "error",
          finalCancelled
            ? "workflow_cancelled"
            : finalTimedOut
              ? "workflow_timed_out"
              : "workflow_failed",
          {
            errorType: finalTimedOut
              ? "timed_out"
              : authorityFailure
                ? "authorization_invalidated"
                : finalCancelled
                ? "cancelled"
                : "execution_failed",
            errorCode:
              (finalTimedOut
                ? authorityNativeError?.code ?? nativeError?.code
                : nativeError?.code) ??
              (workflowErrorCode !== "OPERATION_FAILED"
                ? workflowErrorCode
                : undefined),
            ...this.nativeErrorMetadata(authorityFailure),
          },
        );
        await WorkflowService.updateExecution(execution.instanceId, {
          status: finalStatus,
          errorMessage: finalCancelled
            ? "Workflow cancelled"
            : finalTimedOut
              ? "Workflow timed out"
              : `Workflow failed (${nativeError?.code ?? workflowErrorCode})`,
        });
        workflowAttemptTerminal = true;
        // Authority invalidation is surfaced to the caller unless the exact
        // durable job flag proves that this was a user-requested cancellation.
        // Both paths persist `cancelled`, but callers must still be able to
        // distinguish a revoked grant from an attended cancel action.
        if (authorityFailure && !cancellationRequested && !jobCancellationRequested) {
          throw authorityFailure;
        }
        if (nativeError && !cancellationRequested && !jobCancellationRequested) {
          throw nativeError;
        }
        if (!finalCancelled) throw err;
      }
        return;
      }

      if (executionButton.actions && executionButton.actions.length > 0) {
        const assertActionBoundary = async (): Promise<void> => {
          await assertAuthorityCurrent(true);
          remainingExecutionTimeoutMs();
        };
        for (const action of executionButton.actions) {
          await assertActionBoundary();
          await this.runAction(
            action,
            ctx,
            livePlatform,
            assertActionBoundary,
            remainingExecutionTimeoutMs,
            cancelPollMs,
          );
          await assertActionBoundary();
        }
        await assertActionBoundary();
      }
      const actionStatus = await completeWorkflowJob(workflowAttempt.jobId, "success");
      if (!actionStatus) throw new ExecutionPersistenceError();
      workflowAttemptTerminal = true;
      await appendWorkflowLog(workflowAttempt.jobId, "info",
        actionStatus === "completed" ? "workflow_completed" : "workflow_cancelled");
    } catch (error) {
      if (!nativeCancelled) {
        await nativeSessions.cancel(nativeAuthorization).catch(() => undefined);
      }
      if (workflowAttempt && !workflowAttemptTerminal) {
        await this.recordPreRunWorkflowFailure(
          workflowAttempt,
          error,
          cancellationRequested,
        );
        workflowAttemptTerminal = true;
      }
      throw error;
    } finally {
      unsubscribeAuthorizationChanges();
      unregisterActiveExecution?.();
      await authorityRevalidation.catch(() => undefined);
      await nativeSessions.close(nativeAuthorization).catch(() => undefined);
    }
  }

  async getSuggestions(limit = 10): Promise<SuggestedButton[]> {
    const events = await this.eventLogger.getRecentEvents(500);
    const suggestions = await this.patternMiner.analyzeRecentEvents(events);
    return suggestions.slice(0, limit);
  }

  async getLiveAuthorization(
    buttonId: string,
  ): Promise<LiveAuthorizationResult> {
    return (await this.getLiveAuthorizationSelection(buttonId)).authorization;
  }

  async getLiveAuthorizationSelection(buttonId: string): Promise<{
    button: Button;
    authorization: LiveAuthorizationResult;
  }> {
    const { button, workflow } = await this.resolveStoredSubject(buttonId);
    return {
      button,
      authorization: await this.authorizeSubject(button, workflow),
    };
  }

  private async authorizeSubject(
    button: Button,
    workflow: Workflow | undefined,
  ): Promise<LiveAuthorizationResult> {
    if (button.isEnabled === false) {
      return {
        status: "invalid",
        validationIssues: [
          {
            code: "button.disabled",
            message: "This button is disabled and cannot run live",
          },
        ],
      };
    }
    const preflight = buildExecutionPreflight(button, workflow, "validate");
    if (!preflight.valid) {
      return {
        status: "invalid",
        validationIssues: preflight.validationIssues,
      };
    }

    const revision = await deriveExecutableRevision(button, workflow);
    const snapshot: LiveAuthorizationSnapshot = {
      subjectType: revision.subjectType,
      subjectId: revision.subjectId,
      displayName: revision.displayName,
      revisionHash: revision.revisionHash,
      requiredCapabilities: preflight.requiredCapabilities,
    };

    let grants: WorkflowCapabilityGrant[];
    try {
      grants = await this.grantService.listGrants();
    } catch (error) {
      if (error instanceof WorkflowGrantMalformedError) {
        this.recordAuthorizationDenial(
          snapshot,
          "WORKFLOW_GRANT_MALFORMED",
          "denied",
        );
        return {
          status: "approval_required",
          code: "WORKFLOW_GRANT_MALFORMED",
          reason: "malformed",
          snapshot,
          missingCapabilities: [...snapshot.requiredCapabilities],
        };
      }
      throw error;
    }

    const exactRevision = grants.filter(
      (grant) =>
        grant.subjectType === snapshot.subjectType &&
        grant.subjectId === snapshot.subjectId &&
        grant.revisionHash === snapshot.revisionHash,
    );
    const activeGrants = exactRevision.filter((grant) => !grant.revokedAt);
    const activeGrant = activeGrants.find(
      (grant) =>
        grant.capabilities.length === snapshot.requiredCapabilities.length &&
        grant.capabilities.every(
          (capability, index) =>
            capability === snapshot.requiredCapabilities[index],
        ),
    );
    if (activeGrant) {
      return { status: "approved", snapshot, grant: activeGrant };
    }
    if (activeGrants.length > 0) {
      const candidate = activeGrants[0]!;
      const missingCapabilities = snapshot.requiredCapabilities.filter(
        (capability) => !candidate.capabilities.includes(capability),
      );
      const extraCapabilities = candidate.capabilities.filter(
        (capability) => !snapshot.requiredCapabilities.includes(capability),
      );
      if (missingCapabilities.length > 0) {
        this.recordAuthorizationDenial(
          snapshot,
          "WORKFLOW_APPROVAL_REQUIRED",
          "denied",
        );
        return {
          status: "approval_required",
          code: "WORKFLOW_APPROVAL_REQUIRED",
          reason: "scope_mismatch",
          snapshot,
          missingCapabilities,
        };
      }
      if (extraCapabilities.length > 0) {
        this.recordAuthorizationDenial(
          snapshot,
          "WORKFLOW_GRANT_STALE",
          "stale",
        );
        return {
          status: "approval_required",
          code: "WORKFLOW_GRANT_STALE",
          reason: "scope_mismatch",
          snapshot,
          missingCapabilities: [],
        };
      }
    }

    if (exactRevision.some((grant) => Boolean(grant.revokedAt))) {
      this.recordAuthorizationDenial(
        snapshot,
        "WORKFLOW_GRANT_REVOKED",
        "denied",
      );
      return {
        status: "approval_required",
        code: "WORKFLOW_GRANT_REVOKED",
        reason: "revoked",
        snapshot,
        missingCapabilities: [...snapshot.requiredCapabilities],
      };
    }
    if (
      grants.some(
        (grant) =>
          grant.subjectType === snapshot.subjectType &&
          grant.subjectId === snapshot.subjectId &&
          !grant.revokedAt,
      )
    ) {
      this.recordAuthorizationDenial(
        snapshot,
        "WORKFLOW_GRANT_STALE",
        "stale",
      );
      return {
        status: "approval_required",
        code: "WORKFLOW_GRANT_STALE",
        reason: "stale",
        snapshot,
        missingCapabilities: [...snapshot.requiredCapabilities],
      };
    }
    this.recordAuthorizationDenial(
      snapshot,
      "WORKFLOW_APPROVAL_REQUIRED",
      "denied",
    );
    return {
      status: "approval_required",
      code: "WORKFLOW_APPROVAL_REQUIRED",
      reason: "missing",
      snapshot,
      missingCapabilities: [...snapshot.requiredCapabilities],
    };
  }

  async approveLiveAuthorization(
    buttonId: string,
    reviewedSnapshot: LiveAuthorizationSnapshot,
  ): Promise<WorkflowCapabilityGrant> {
    await this.reload();
    const result = await this.getLiveAuthorization(buttonId);
    if (result.status === "invalid") throw authorizationResultError(result);
    const current = result.snapshot;
    if (!snapshotsMatch(reviewedSnapshot, current)) {
      throw this.revisionChangedError(current);
    }
    const grant = await this.grantService.approveGrant({
      subjectType: reviewedSnapshot.subjectType,
      subjectId: reviewedSnapshot.subjectId,
      revisionHash: reviewedSnapshot.revisionHash,
      capabilities: reviewedSnapshot.requiredCapabilities,
    });
    await this.reload();
    const postApproval = await this.getLiveAuthorization(buttonId);
    if (
      postApproval.status !== "approved" ||
      !snapshotsMatch(reviewedSnapshot, postApproval.snapshot)
    ) {
      throw this.revisionChangedError(
        postApproval.status === "invalid"
          ? reviewedSnapshot
          : postApproval.snapshot,
      );
    }
    return grant;
  }

  private async runAction(
    action: import("../core").ButtonAction,
    ctx: RuntimeAppContext,
    platform: PlatformAPI,
    assertActionBoundary: () => Promise<void>,
    remainingExecutionTimeoutMs: () => number,
    cancelPollMs: number,
  ): Promise<void> {
    void ctx;
    switch (action.type) {
      case "launch_app":
        return platform.process.launchApp(
          action.path,
          action.args,
          action.workingDirectory,
        );
      case "run_command":
        return platform.process.runCommand(action.command, action.args, {
          shell: action.shell,
        });
      case "focus_window":
        await platform.window.focusWindow(
          action.match,
          Math.min(action.timeoutMs ?? remainingExecutionTimeoutMs(), remainingExecutionTimeoutMs()),
        );
        await assertActionBoundary();
        return;
      case "keystrokes":
        return platform.keyboard.sendKeystrokes(action.sequence);
      case "mouse_move":
        return platform.mouse.move(
          action.x,
          action.y,
          action.relative ?? "screen",
        );
      case "mouse_click":
        return platform.mouse.click(action.button, {
          double: action.double,
        });
      case "delay":
        {
          const deadline = Math.min(
            Date.now() + action.ms,
            Date.now() + remainingExecutionTimeoutMs(),
          );
          while (Date.now() < deadline) {
            await assertActionBoundary();
            await new Promise((resolve) =>
              setTimeout(
                resolve,
                Math.min(
                  Math.max(20, cancelPollMs),
                  Math.max(
                    0,
                    Math.min(
                      deadline - Date.now(),
                      remainingExecutionTimeoutMs(),
                    ),
                  ),
                ),
              ),
            );
          }
          await assertActionBoundary();
          return;
        }
      case "clipboard_set":
        return platform.clipboard.setText(action.text);
      case "clipboard_get":
        await platform.clipboard.getText();
        return;
      case "http_request":
        await platform.http.request({
          method: action.method,
          url: action.url,
          headers: action.headers,
          body: action.body,
          timeoutMs: Math.min(
            action.timeoutMs ?? remainingExecutionTimeoutMs(),
            remainingExecutionTimeoutMs(),
          ),
        });
        await assertActionBoundary();
        return;
      case "window_snap":
        return platform.window.snapWindow(action.target, action.position);
      case "window_resize":
        return platform.window.resizeWindow(
          action.target,
          action.width,
          action.height,
        );
      case "click_region":
        if (action.target) {
          await platform.window.focusWindow({
            processName: action.target.processName,
            titleContains: action.target.titleContains,
          });
        }
        await platform.mouse.move(
          action.x,
          action.y,
          action.relativeTo ?? "window",
        );
        await platform.mouse.click(action.button ?? "left");
        return;
      default:
        throw new Error(
          `Unsupported action type: ${(action as { type: string }).type}`,
        );
    }
  }

  private async resolveStoredSubject(buttonId: string): Promise<{
    button: Button;
    workflow: Workflow | undefined;
  }> {
    const collections = await this.store.getCollections();
    const storedButton = collections
      .flatMap((collection) => collection.buttons ?? [])
      .find((button) => button.id === buttonId);
    if (!storedButton) throw new Error(`Button not found: ${buttonId}`);

    const button = structuredClone(storedButton);
    const storedWorkflow = button.workflow
      ? collections
          .flatMap((collection) => collection.workflows ?? [])
          .find((workflow) => workflow.id === button.workflow?.id)
      : undefined;
    return {
      button,
      workflow: storedWorkflow ? structuredClone(storedWorkflow) : undefined,
    };
  }

  private findWorkflow(id: string): Workflow | undefined {
    for (const collection of this.collections) {
      const wf = collection.workflows?.find((w) => w.id === id);
      if (wf) return wf;
    }
    return undefined;
  }

  private findButton(id: string): Button | undefined {
    return this.collections
      .flatMap((collection) => collection.buttons ?? [])
      .find((button) => button.id === id);
  }

  private recordAuthorizationDenial(
    snapshot: LiveAuthorizationSnapshot,
    code: string,
    event: "denied" | "stale",
  ): void {
    this.grantService.recordAuditEvent?.({
      event,
      code,
      subjectId: snapshot.subjectId,
      revisionHash: snapshot.revisionHash,
    });
  }

  private revisionChangedError(
    snapshot: LiveAuthorizationSnapshot,
  ): WorkflowRevisionChangedError {
    this.recordAuthorizationDenial(
      snapshot,
      "WORKFLOW_REVISION_CHANGED",
      "stale",
    );
    return new WorkflowRevisionChangedError(snapshot);
  }

  private nativeErrorMetadata(error: unknown): { nativeErrorCode?: string } {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string"
    ) {
      return { nativeErrorCode: error.code };
    }
    return {};
  }

  private nativeExecutionErrorFrom(error: unknown): NativeExecutionError | undefined {
    if (error instanceof NativeExecutionError) return error;
    if (
      error instanceof WorkflowOpError &&
      error.cause instanceof NativeExecutionError
    ) {
      return error.cause;
    }
    return undefined;
  }

  private async createWorkflowAttempt(
    executionId: string,
    button: Button,
    workflow: Workflow | undefined,
    authorization: Extract<LiveAuthorizationResult, { status: "approved" }>,
    options: ExecutionOptions | undefined,
    timeoutMs: number,
  ): Promise<WorkflowAttempt> {
    if (button.workflow && !workflow) {
      throw new Error(`Workflow not found: ${button.workflow?.id ?? button.id}`);
    }
    // Check the persisted execution trail before creating a Job Monitor row.
    // The job INSERT below remains the race guard for concurrent new attempts;
    // this preflight specifically prevents a repaired/missing job row from
    // being attached to an already-persisted execution identity.
    if (await WorkflowService.getExecution(executionId)) {
      throw new WorkflowExecutionIdentityError();
    }
    const jobId = await createWorkflowJob({
      jobId: executionId,
      buttonId: button.id,
      workflowId: workflow?.id,
      projectTagId: options?.projectTagId ?? options?.projectSlug ?? null,
      revisionHash: authorization.snapshot.revisionHash,
      grantId: authorization.grant.id,
      requiredCapabilities: authorization.snapshot.requiredCapabilities,
      timeoutMs,
    });
    if (!workflow) {
      return {
        jobId, workflow: undefined,
        execution: { instanceId: jobId, workflowId: button.id, variables: new Map(),
          startedAt: new Date().toISOString(), status: "running" },
      };
    }
    let execution: WorkflowExecutionContext;
    try {
      execution = await WorkflowService.startExecution(workflow.id, {
        instanceId: jobId,
        revisionHash: authorization.snapshot.revisionHash,
        grantId: authorization.grant.id,
        requiredCapabilities: authorization.snapshot.requiredCapabilities,
        timeoutMs,
      });
    } catch (error) {
      await appendWorkflowLog(jobId, "error", "workflow_start_failed", {
        errorType: "execution_identity",
      }).catch(() => undefined);
      await completeWorkflowJob(jobId, "error").catch(() => undefined);
      throw error;
    }
    return { jobId, execution, workflow };
  }

  private async recordPreRunWorkflowFailure(
    attempt: WorkflowAttempt,
    error: unknown,
    cancellationRequested = false,
  ): Promise<void> {
    const nativeError = this.nativeExecutionErrorFrom(error);
    const errorCode = nativeError?.code ?? this.safeWorkflowErrorCode(error);
    const nativeConsentDenied = errorCode === "NATIVE_CONSENT_DENIED";
    const timedOut = errorCode === "TIMEOUT" || errorCode === "SESSION_EXPIRED";
    // A local request is authoritative only for the exact active execution.
    // Keep an externally invalidated session distinct from an attended cancel.
    const cancelled = cancellationRequested && !timedOut;
    await appendWorkflowLog(
      attempt.jobId,
      "warn",
      cancelled
        ? "workflow_cancelled"
        : nativeConsentDenied
          ? "native_consent_denied"
          : timedOut
            ? "workflow_timed_out"
            : "native_authorization_failed",
      {
        errorType: cancelled
          ? "cancelled"
          : nativeConsentDenied
            ? "native_consent_denied"
            : timedOut
              ? "timed_out"
              : "native_authorization_failed",
        errorCode,
      },
    );
    const committedStatus = await completeWorkflowJob(
      attempt.jobId,
      cancelled ? "cancelled" : timedOut ? "timeout" : "error",
      errorCode,
    );
    if (!committedStatus) throw new ExecutionPersistenceError();
    const terminalStatus = committedStatus;
    await WorkflowService.updateExecution(attempt.execution.instanceId, {
      status: terminalStatus,
      errorMessage: terminalStatus === "cancelled"
        ? "Workflow cancelled"
        : terminalStatus === "timed_out"
        ? "Workflow timed out"
        : `Native authorization failed (${errorCode})`,
    });
  }

  private safeFileImageMatchMetadata(
    op: { kind: string },
    outputs: Record<string, unknown> | undefined,
  ):
    | {
      x: number;
      y: number;
      confidence: number;
      targetWidth: number;
      targetHeight: number;
      sceneWidth: number;
      sceneHeight: number;
    }
    | undefined {
    if (op.kind !== "find_image_in_file" || !outputs) return undefined;
    const position = outputs.position;
    if (!position || typeof position !== "object") return undefined;
    const readFinite = (value: unknown): number | undefined =>
      typeof value === "number" && Number.isFinite(value) ? value : undefined;
    const x = readFinite((position as { x?: unknown }).x);
    const y = readFinite((position as { y?: unknown }).y);
    const confidence = readFinite(outputs.confidence);
    const targetWidth = readFinite(outputs.targetWidth);
    const targetHeight = readFinite(outputs.targetHeight);
    const sceneWidth = readFinite(outputs.sceneWidth);
    const sceneHeight = readFinite(outputs.sceneHeight);
    if (
      x === undefined ||
      y === undefined ||
      confidence === undefined ||
      targetWidth === undefined ||
      targetHeight === undefined ||
      sceneWidth === undefined ||
      sceneHeight === undefined ||
      confidence < 0 ||
      confidence > 1 ||
      targetWidth <= 0 ||
      targetHeight <= 0 ||
      sceneWidth < targetWidth ||
      sceneHeight < targetHeight ||
      x < 0 ||
      y < 0 ||
      x + targetWidth > sceneWidth ||
      y + targetHeight > sceneHeight
    ) {
      return undefined;
    }
    return {
      x,
      y,
      confidence,
      targetWidth,
      targetHeight,
      sceneWidth,
      sceneHeight,
    };
  }

  private safeWorkflowErrorCode(error: unknown): string {
    if (
      error instanceof WorkflowOpError &&
      /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code)
    ) {
      return error.code;
    }
    return "OPERATION_FAILED";
  }

  private isAuthorityTerminalCode(
    code: NativeExecutionError["code"],
  ): boolean {
    return new Set([
      "AUTHORIZATION_REQUIRED",
      "SESSION_NOT_FOUND",
      "SESSION_EXPIRED",
      "SESSION_CANCELLED",
      "SESSION_WINDOW_MISMATCH",
      "SESSION_TOKEN_INVALID",
      "CAPABILITY_DENIED",
      "REVISION_MISMATCH",
      "GRANT_NOT_FOUND",
      "GRANT_REVOKED",
      "GRANT_MALFORMED",
      "SUBJECT_NOT_FOUND",
      "SUBJECT_DISABLED",
      "CONTEXT_MISMATCH",
    ]).has(code);
  }
}
