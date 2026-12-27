import { z } from "zod";
import { invoke } from "@tauri-apps/api/core";
import {
  beginAuthorizationInputsMutation,
  notifyAuthorizationInputsChanged,
} from "../security/authorization-change-events";
import { PersistedGrantEnvelopeSchema } from "../security/capability-grant-schema";

const CAPABILITY_GRANTS_SETTING_KEY =
  "workflow-buttons:v1:capability-grants";
const EXECUTIONS_SETTING_KEY = "workflow-buttons:v1:executions";

export type WindowsSmokeResetStage =
  | "before_any_deletion"
  | "before_first_job_log_deletion"
  | "after_some_job_logs"
  | "before_first_job_deletion"
  | "after_some_jobs"
  | "after_execution_deletion"
  | "after_grant_deletion"
  | "after_button_deletion"
  | "after_workflow_deletion"
  | "after_collection_deletion"
  | "before_commit"
  | "after_commit"
  | "during_hotkey_cleanup";

export type WindowsSmokeResetErrorCode =
  | "FIXTURE_RESET_PREFLIGHT_FAILED"
  | "FIXTURE_RESET_TRANSACTION_FAILED"
  | "FIXTURE_RESET_HOTKEY_SYNC_FAILED"
  | "FIXTURE_RESET_REFRESH_FAILED";

export type WindowsSmokeResetRootCauseClass =
  | "POOLED_CONNECTION_TRANSACTION_SPLIT"
  | "NATIVE_TRANSACTION_PREFLIGHT_FAILURE"
  | "NATIVE_TRANSACTION_PERSISTENCE_FAILURE"
  | "NATIVE_TRANSACTION_COMMIT_FAILURE"
  | "POST_COMMIT_REFRESH_FAILURE";

export interface WindowsSmokeResetDiagnostic {
  rootCauseClass: WindowsSmokeResetRootCauseClass;
  operation:
    | "preflight"
    | "dependent-log-delete"
    | "parent-job-delete"
    | "fixture-record-delete"
    | "commit"
    | "post-commit-refresh";
  rollbackSucceeded: boolean | null;
}

/**
 * Redacted development evidence for the first desktop reset defect.
 * This value is intentionally never written to the normal UI or logger.
 */
export const WINDOWS_SMOKE_RESET_CORRECTION_DIAGNOSTIC =
  Object.freeze<WindowsSmokeResetDiagnostic>({
    rootCauseClass: "POOLED_CONNECTION_TRANSACTION_SPLIT",
    operation: "dependent-log-delete",
    rollbackSucceeded: true,
  });

export class WindowsSmokeFixtureResetError extends Error {
  readonly name = "WindowsSmokeFixtureResetError";

  constructor(
    readonly code: WindowsSmokeResetErrorCode,
    readonly stage: WindowsSmokeResetStage | "preflight" | "ui_refresh",
    readonly committed: boolean,
    options?: ErrorOptions,
    readonly diagnostic?: WindowsSmokeResetDiagnostic,
  ) {
    super("The Windows smoke fixture reset did not complete normally.", options);
  }
}

export interface WindowsSmokeStableIds {
  collection: string;
  workflows: readonly string[];
  buttons: readonly string[];
}

export interface WindowsSmokeResetDb {
  getSetting(key: string): Promise<unknown>;
  setSetting(key: string, value: unknown): Promise<unknown>;
  execute(sql: string, params?: unknown[]): Promise<unknown>;
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]>;
}

export interface WindowsSmokeResetResult {
  collectionRemoved: boolean;
  workflowsRemoved: number;
  buttonsRemoved: number;
  grantsRemoved: number;
  executionsRemoved: number;
  jobsRemoved: number;
  jobLogsRemoved: number;
  runsRemoved: number;
  runLogsRemoved: number;
  hotkeySyncRequired: boolean;
}

export interface WindowsSmokeResetOptions {
  db?: WindowsSmokeResetDb;
  injectFailure?: (
    stage: WindowsSmokeResetStage,
  ) => void | Promise<void>;
  onDevelopmentDiagnostic?: (
    diagnostic: WindowsSmokeResetDiagnostic,
  ) => void;
}

type WorkflowExecutionRecord = {
  instanceId: string;
  workflowId: string;
  [key: string]: unknown;
};

type CollectionRow = { id: string };
type WorkflowRow = { id: string; collection_id: string | null };
type ButtonRow = {
  id: string;
  collection_id: string | null;
  workflow_id: string | null;
  hotkey: string | null;
};
type RunRow = {
  id: string;
  workflow_id: string | null;
  button_id: string | null;
  job_id: string | null;
};
type JobRow = {
  id: string;
  type: string;
  metadata_json: string | null;
};
type IdRow = { id: string };

type FixtureJobIdentity = {
  workflowId: string;
  buttonId: string;
};

const ExecutionArraySchema = z.array(
  z
    .object({
      instanceId: z.string().min(1),
      workflowId: z.string().min(1),
    })
    .passthrough(),
);

const ResetDiagnosticSchema = z
  .object({
    rootCauseClass: z.enum([
      "POOLED_CONNECTION_TRANSACTION_SPLIT",
      "NATIVE_TRANSACTION_PREFLIGHT_FAILURE",
      "NATIVE_TRANSACTION_PERSISTENCE_FAILURE",
      "NATIVE_TRANSACTION_COMMIT_FAILURE",
      "POST_COMMIT_REFRESH_FAILURE",
    ]),
    operation: z.enum([
      "preflight",
      "dependent-log-delete",
      "parent-job-delete",
      "fixture-record-delete",
      "commit",
      "post-commit-refresh",
    ]),
    rollbackSucceeded: z.boolean().nullable(),
  })
  .strict();

const NativeResetResultSchema = z
  .object({
    collectionRemoved: z.boolean(),
    workflowsRemoved: z.number().int().nonnegative(),
    buttonsRemoved: z.number().int().nonnegative(),
    grantsRemoved: z.number().int().nonnegative(),
    executionsRemoved: z.number().int().nonnegative(),
    jobsRemoved: z.number().int().nonnegative(),
    jobLogsRemoved: z.number().int().nonnegative(),
    runsRemoved: z.number().int().nonnegative(),
    runLogsRemoved: z.number().int().nonnegative(),
    hotkeySyncRequired: z.boolean(),
  })
  .strict();

const NativeResetErrorSchema = z
  .object({
    errorClass: z.literal("WindowsSmokeFixtureResetError"),
    code: z.enum([
      "FIXTURE_RESET_PREFLIGHT_FAILED",
      "FIXTURE_RESET_TRANSACTION_FAILED",
    ]),
    stage: z.enum([
      "preflight",
      "before_any_deletion",
      "before_first_job_log_deletion",
      "after_some_job_logs",
      "before_first_job_deletion",
      "after_some_jobs",
      "after_execution_deletion",
      "after_grant_deletion",
      "after_button_deletion",
      "after_workflow_deletion",
      "after_collection_deletion",
      "before_commit",
    ]),
    committed: z.literal(false),
    diagnostic: ResetDiagnosticSchema,
  })
  .strict();

function placeholders(values: readonly unknown[]): string {
  return values.map(() => "?").join(", ");
}

function parseMaybeJson(value: unknown): unknown {
  let parsed = value;
  for (let depth = 0; depth < 2 && typeof parsed === "string"; depth += 1) {
    parsed = JSON.parse(parsed);
  }
  return parsed;
}

function parseExecutions(value: unknown): WorkflowExecutionRecord[] {
  if (value === null || value === undefined || value === "") return [];
  return ExecutionArraySchema.parse(parseMaybeJson(value));
}

function parseJobMetadata(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function exactIdentityOrNull(
  value: string | null,
  expected: ReadonlySet<string>,
): boolean {
  return value === null || expected.has(value);
}

function isExactFixtureRun(
  run: RunRow,
  workflowIds: ReadonlySet<string>,
  buttonIds: ReadonlySet<string>,
  expectedButtonByWorkflow: ReadonlyMap<string, string>,
  fixtureJobIdentityById: ReadonlyMap<string, FixtureJobIdentity>,
): boolean {
  const hasFixtureWorkflow =
    run.workflow_id !== null && workflowIds.has(run.workflow_id);
  const hasFixtureButton =
    run.button_id !== null && buttonIds.has(run.button_id);
  const fixtureJobIdentity =
    run.job_id === null
      ? undefined
      : fixtureJobIdentityById.get(run.job_id);

  if (!hasFixtureWorkflow && !hasFixtureButton && !fixtureJobIdentity) {
    return false;
  }

  // All three references are nullable because their foreign keys use
  // ON DELETE SET NULL. A nullable subset remains fixture-owned only when
  // every identity that is still present belongs to the same exact fixture
  // workflow/button/job tuple.
  if (
    (run.workflow_id !== null && !hasFixtureWorkflow) ||
    (run.button_id !== null && !hasFixtureButton) ||
    (run.job_id !== null && !fixtureJobIdentity)
  ) {
    throw new Error(
      "Stable fixture run metadata collides with an unrelated run.",
    );
  }
  if (
    run.workflow_id !== null &&
    run.button_id !== null &&
    expectedButtonByWorkflow.get(run.workflow_id) !== run.button_id
  ) {
    throw new Error(
      "Stable fixture run metadata contains a contradictory fixture pair.",
    );
  }
  if (
    fixtureJobIdentity &&
    ((run.workflow_id !== null &&
      fixtureJobIdentity.workflowId !== run.workflow_id) ||
      (run.button_id !== null &&
        fixtureJobIdentity.buttonId !== run.button_id))
  ) {
    throw new Error(
      "Stable fixture run metadata contradicts its fixture job.",
    );
  }
  return true;
}

async function deleteIds(
  db: WindowsSmokeResetDb,
  table: string,
  column: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await db.execute(
    `DELETE FROM ${table} WHERE ${column} IN (${placeholders(ids)})`,
    [...ids],
  );
}

async function assertIdsAbsent(
  db: WindowsSmokeResetDb,
  table: string,
  column: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db.query<IdRow>(
    `SELECT ${column} AS id FROM ${table} WHERE ${column} IN (${placeholders(ids)})`,
    [...ids],
  );
  if (rows.length !== 0) {
    throw new Error("Exact fixture identifiers remain after deletion.");
  }
}

async function inject(
  options: WindowsSmokeResetOptions,
  stage: WindowsSmokeResetStage,
): Promise<void> {
  await options.injectFailure?.(stage);
}

function sameStableIds(
  actual: WindowsSmokeStableIds,
  expected: WindowsSmokeStableIds,
): boolean {
  return (
    actual.collection === expected.collection &&
    actual.workflows.length === expected.workflows.length &&
    actual.workflows.every((value, index) => value === expected.workflows[index]) &&
    actual.buttons.length === expected.buttons.length &&
    actual.buttons.every((value, index) => value === expected.buttons[index])
  );
}

function maybeParseNativeError(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

async function resetWindowsSmokeFixturesNative(
  ids: WindowsSmokeStableIds,
  options: WindowsSmokeResetOptions,
): Promise<WindowsSmokeResetResult> {
  const expectedIds: WindowsSmokeStableIds = {
    collection: "wb-acceptance-windows-smoke-v1",
    workflows: [
      "wb-acceptance-notepad-v1",
      "wb-acceptance-image-success-v1",
      "wb-acceptance-image-not-found-v1",
      "wb-acceptance-notepad-control-v1",
    ],
    buttons: [
      "wb-acceptance-notepad-button-v1",
      "wb-acceptance-image-success-button-v1",
      "wb-acceptance-image-not-found-button-v1",
      "wb-acceptance-notepad-control-button-v1",
    ],
  };
  if (!sameStableIds(ids, expectedIds)) {
    throw new WindowsSmokeFixtureResetError(
      "FIXTURE_RESET_PREFLIGHT_FAILED",
      "preflight",
      false,
    );
  }

  try {
    return NativeResetResultSchema.parse(
      await invoke<unknown>("reset_windows_smoke_fixtures"),
    );
  } catch (error) {
    const parsed = NativeResetErrorSchema.safeParse(
      maybeParseNativeError(error),
    );
    if (parsed.success) {
      options.onDevelopmentDiagnostic?.(parsed.data.diagnostic);
      throw new WindowsSmokeFixtureResetError(
        parsed.data.code,
        parsed.data.stage,
        false,
        { cause: error },
        parsed.data.diagnostic,
      );
    }
    const diagnostic: WindowsSmokeResetDiagnostic = {
      rootCauseClass: "NATIVE_TRANSACTION_PERSISTENCE_FAILURE",
      operation: "preflight",
      rollbackSucceeded: null,
    };
    options.onDevelopmentDiagnostic?.(diagnostic);
    throw new WindowsSmokeFixtureResetError(
      "FIXTURE_RESET_PREFLIGHT_FAILED",
      "preflight",
      false,
      { cause: error },
      diagnostic,
    );
  }
}

export async function resetWindowsSmokeFixturesTransaction(
  ids: WindowsSmokeStableIds,
  options: WindowsSmokeResetOptions = {},
): Promise<WindowsSmokeResetResult> {
  if (!options.db) {
    return resetWindowsSmokeFixturesNative(ids, options);
  }
  const db = options.db;
  const workflowIds = new Set(ids.workflows);
  const buttonIds = new Set(ids.buttons);
  const subjectIds = new Set([...ids.workflows, ...ids.buttons]);
  const finishAuthorizationMutation = beginAuthorizationInputsMutation();
  let authorizationMutationFinished = false;
  let transactionStarted = false;
  const finishAuthorizationMutationOnce = () => {
    if (authorizationMutationFinished) return;
    authorizationMutationFinished = true;
    finishAuthorizationMutation();
  };

  let collectionRows: CollectionRow[];
  let workflowRows: WorkflowRow[];
  let buttonRows: ButtonRow[];
  let runs: RunRow[];
  let jobs: JobRow[];
  let grantsRaw: unknown;
  let executionsRaw: unknown;
  let collectionWorkflowRows: IdRow[];
  let collectionButtonRows: IdRow[];

  try {
    await db.execute("BEGIN IMMEDIATE");
    transactionStarted = true;
    [
      collectionRows,
      workflowRows,
      buttonRows,
      runs,
      jobs,
      grantsRaw,
      executionsRaw,
      collectionWorkflowRows,
      collectionButtonRows,
    ] = await Promise.all([
      db.query<CollectionRow>(
        "SELECT id FROM wb_collections WHERE id = ?",
        [ids.collection],
      ),
      db.query<WorkflowRow>(
        `SELECT id, collection_id FROM wb_workflows WHERE id IN (${placeholders(ids.workflows)})`,
        [...ids.workflows],
      ),
      db.query<ButtonRow>(
        `SELECT id, collection_id, workflow_id, hotkey FROM wb_buttons WHERE id IN (${placeholders(ids.buttons)})`,
        [...ids.buttons],
      ),
      db.query<RunRow>(
        "SELECT id, workflow_id, button_id, job_id FROM wb_runs",
      ),
      db.query<JobRow>(
        "SELECT id, type, metadata_json FROM jobs",
      ),
      db.getSetting(CAPABILITY_GRANTS_SETTING_KEY),
      db.getSetting(EXECUTIONS_SETTING_KEY),
      db.query<IdRow>(
        "SELECT id FROM wb_workflows WHERE collection_id = ?",
        [ids.collection],
      ),
      db.query<IdRow>("SELECT id FROM wb_buttons WHERE collection_id = ?", [
        ids.collection,
      ]),
    ]);
  } catch (error) {
    let rollbackSucceeded: boolean | null = null;
    if (transactionStarted) {
      try {
        await db.execute("ROLLBACK");
        rollbackSucceeded = true;
      } catch {
        rollbackSucceeded = false;
      }
      transactionStarted = false;
    }
    const diagnostic: WindowsSmokeResetDiagnostic = {
      rootCauseClass: "NATIVE_TRANSACTION_PREFLIGHT_FAILURE",
      operation: "preflight",
      rollbackSucceeded,
    };
    options.onDevelopmentDiagnostic?.(diagnostic);
    finishAuthorizationMutationOnce();
    throw new WindowsSmokeFixtureResetError(
      "FIXTURE_RESET_PREFLIGHT_FAILED",
      "preflight",
      false,
      { cause: error },
      diagnostic,
    );
  }

  try {
    if (
      workflowRows.some(
        (row) =>
          !workflowIds.has(row.id) ||
          !exactIdentityOrNull(
            row.collection_id,
            new Set([ids.collection]),
          ),
      ) ||
      buttonRows.some(
        (row) =>
          !buttonIds.has(row.id) ||
          !exactIdentityOrNull(
            row.collection_id,
            new Set([ids.collection]),
          ) ||
          !exactIdentityOrNull(row.workflow_id, workflowIds),
      )
    ) {
      throw new Error("Stable fixture identifiers collide with unrelated rows.");
    }

    const grantEnvelope = PersistedGrantEnvelopeSchema.parse(
      grantsRaw === null || grantsRaw === undefined || grantsRaw === ""
        ? { schemaVersion: 1, grants: [] }
        : parseMaybeJson(grantsRaw),
    );
    const executions = parseExecutions(executionsRaw);
    const fixtureGrants = grantEnvelope.grants.filter((grant) =>
      subjectIds.has(grant.subjectId),
    );
    const retainedGrants = grantEnvelope.grants.filter(
      (grant) => !subjectIds.has(grant.subjectId),
    );
    const fixtureExecutions = executions.filter((execution) =>
      workflowIds.has(execution.workflowId),
    );
    const retainedExecutions = executions.filter(
      (execution) => !workflowIds.has(execution.workflowId),
    );
    const fixtureExecutionIds = new Set(
      fixtureExecutions.map((execution) => execution.instanceId),
    );

    const expectedButtonByWorkflow = new Map<string, string>(
      ids.workflows.map((workflowId, index) => [
        workflowId,
        ids.buttons[index]!,
      ]),
    );
    const fixtureJobs: JobRow[] = [];
    const fixtureJobIdentityById = new Map<string, FixtureJobIdentity>();
    for (const job of jobs) {
      const metadata = parseJobMetadata(job.metadata_json);
      const workflowId = String(metadata.workflowId ?? "");
      const buttonId = String(metadata.buttonId ?? "");
      const hasFixtureWorkflow = workflowIds.has(workflowId);
      const hasFixtureButton = buttonIds.has(buttonId);
      if (!hasFixtureWorkflow && !hasFixtureButton) continue;
      if (
        job.type !== "workflow" ||
        !hasFixtureWorkflow ||
        !hasFixtureButton ||
        expectedButtonByWorkflow.get(workflowId) !== buttonId
      ) {
        throw new Error(
          "Stable fixture job metadata collides with an unrelated job.",
        );
      }
      fixtureJobs.push(job);
      fixtureJobIdentityById.set(job.id, { workflowId, buttonId });
    }
    const fixtureJobIds = new Set(fixtureJobs.map((job) => job.id));
    const collidingExecutionJob = jobs.some(
      (job) =>
        fixtureExecutionIds.has(job.id) &&
        !fixtureJobIds.has(job.id),
    );
    if (collidingExecutionJob) {
      throw new Error("A fixture execution identifier collides with a job.");
    }

    const fixtureRuns = runs.filter((run) =>
      isExactFixtureRun(
        run,
        workflowIds,
        buttonIds,
        expectedButtonByWorkflow,
        fixtureJobIdentityById,
      ),
    );
    const fixtureRunIds = fixtureRuns.map((run) => run.id);
    const fixtureJobIdValues = [...fixtureJobIds];

    const [runLogRows, jobLogRows] = await Promise.all([
      fixtureRunIds.length === 0
        ? Promise.resolve([])
        : db.query<IdRow>(
            `SELECT id FROM wb_run_logs WHERE run_id IN (${placeholders(fixtureRunIds)})`,
            fixtureRunIds,
          ),
      fixtureJobIdValues.length === 0
        ? Promise.resolve([])
        : db.query<IdRow>(
            `SELECT id FROM job_logs WHERE job_id IN (${placeholders(fixtureJobIdValues)})`,
            fixtureJobIdValues,
          ),
    ]);

    // Any number of rows is safe only after every row has passed the exact
    // workflow/button pairing checks above. Real attended acceptance produces
    // a variable number of attempts; a fixed residual-count gate would either
    // leave owned data behind or encourage broad deletion.

    const hasUnrelatedCollectionChildren =
      collectionWorkflowRows.some((row) => !workflowIds.has(row.id)) ||
      collectionButtonRows.some((row) => !buttonIds.has(row.id));
    const collectionRemoved =
      collectionRows.length === 1 && !hasUnrelatedCollectionChildren;
    const hotkeySyncRequired = buttonRows.some(
      (row) => typeof row.hotkey === "string" && row.hotkey.length > 0,
    );

    let committed = false;
    let currentStage: WindowsSmokeResetStage = "before_any_deletion";
    try {
      await inject(options, currentStage);

      if (jobLogRows.length > 0) {
        currentStage = "before_first_job_log_deletion";
        await inject(options, currentStage);
        for (const [index, row] of [...jobLogRows]
          .sort((left, right) => left.id.localeCompare(right.id))
          .entries()) {
          await deleteIds(db, "job_logs", "id", [row.id]);
          if (index === 0 && jobLogRows.length > 1) {
            currentStage = "after_some_job_logs";
            await inject(options, currentStage);
          }
        }
      }
      if (fixtureJobs.length > 0) {
        currentStage = "before_first_job_deletion";
        await inject(options, currentStage);
        for (const [index, row] of [...fixtureJobs]
          .sort((left, right) => left.id.localeCompare(right.id))
          .entries()) {
          await deleteIds(db, "jobs", "id", [row.id]);
          if (index === 0 && fixtureJobs.length > 1) {
            currentStage = "after_some_jobs";
            await inject(options, currentStage);
          }
        }
      }
      await deleteIds(db, "wb_run_logs", "run_id", fixtureRunIds);
      await deleteIds(db, "wb_runs", "id", fixtureRunIds);
      if (fixtureExecutions.length > 0) {
        await db.setSetting(
          EXECUTIONS_SETTING_KEY,
          JSON.stringify(retainedExecutions),
        );
      }
      currentStage = "after_execution_deletion";
      await inject(options, currentStage);

      if (fixtureGrants.length > 0) {
        await db.setSetting(CAPABILITY_GRANTS_SETTING_KEY, {
          schemaVersion: 1,
          grants: retainedGrants,
        });
      }
      currentStage = "after_grant_deletion";
      await inject(options, currentStage);

      await deleteIds(db, "wb_buttons", "id", buttonRows.map((row) => row.id));
      currentStage = "after_button_deletion";
      await inject(options, currentStage);

      await deleteIds(
        db,
        "wb_workflow_ops",
        "workflow_id",
        workflowRows.map((row) => row.id),
      );
      await deleteIds(
        db,
        "wb_workflows",
        "id",
        workflowRows.map((row) => row.id),
      );
      currentStage = "after_workflow_deletion";
      await inject(options, currentStage);

      if (collectionRemoved) {
        await db.execute("DELETE FROM wb_collections WHERE id = ?", [
          ids.collection,
        ]);
      }
      currentStage = "after_collection_deletion";
      await inject(options, currentStage);

      await assertIdsAbsent(db, "wb_buttons", "id", ids.buttons);
      await assertIdsAbsent(db, "wb_workflows", "id", ids.workflows);
      if (collectionRemoved) {
        await assertIdsAbsent(db, "wb_collections", "id", [ids.collection]);
      }
      await assertIdsAbsent(db, "jobs", "id", fixtureJobIdValues);
      await assertIdsAbsent(
        db,
        "job_logs",
        "id",
        jobLogRows.map((row) => row.id),
      );
      await assertIdsAbsent(db, "wb_runs", "id", fixtureRunIds);
      await assertIdsAbsent(
        db,
        "wb_run_logs",
        "id",
        runLogRows.map((row) => row.id),
      );

      const persistedGrantsRaw = await db.getSetting(
        CAPABILITY_GRANTS_SETTING_KEY,
      );
      const persistedGrants = PersistedGrantEnvelopeSchema.parse(
        persistedGrantsRaw === null ||
          persistedGrantsRaw === undefined ||
          persistedGrantsRaw === ""
          ? { schemaVersion: 1, grants: [] }
          : parseMaybeJson(persistedGrantsRaw),
      );
      if (
        persistedGrants.grants.some((grant) =>
          subjectIds.has(grant.subjectId),
        )
      ) {
        throw new Error("Fixture grants remain after deletion.");
      }
      if (
        parseExecutions(await db.getSetting(EXECUTIONS_SETTING_KEY)).some(
          (execution) => workflowIds.has(execution.workflowId),
        )
      ) {
        throw new Error("Fixture executions remain after deletion.");
      }
      if ((await db.query("PRAGMA foreign_key_check")).length !== 0) {
        throw new Error("Foreign-key integrity failed after fixture deletion.");
      }

      currentStage = "before_commit";
      await inject(options, currentStage);
      await db.execute("COMMIT");
      committed = true;
      transactionStarted = false;
      finishAuthorizationMutationOnce();
      notifyAuthorizationInputsChanged();
    } catch (error) {
      let rollbackSucceeded: boolean | null = null;
      if (!committed) {
        try {
          await db.execute("ROLLBACK");
          rollbackSucceeded = true;
        } catch {
          rollbackSucceeded = false;
        }
        transactionStarted = false;
        finishAuthorizationMutationOnce();
      }
      const operation: WindowsSmokeResetDiagnostic["operation"] =
        currentStage === "before_first_job_log_deletion" ||
        currentStage === "after_some_job_logs"
          ? "dependent-log-delete"
          : currentStage === "before_first_job_deletion" ||
              currentStage === "after_some_jobs"
            ? "parent-job-delete"
            : currentStage === "before_commit"
              ? "commit"
              : "fixture-record-delete";
      const diagnostic: WindowsSmokeResetDiagnostic = {
        rootCauseClass:
          currentStage === "before_commit"
            ? "NATIVE_TRANSACTION_COMMIT_FAILURE"
            : "NATIVE_TRANSACTION_PERSISTENCE_FAILURE",
        operation,
        rollbackSucceeded,
      };
      options.onDevelopmentDiagnostic?.(diagnostic);
      throw new WindowsSmokeFixtureResetError(
        "FIXTURE_RESET_TRANSACTION_FAILED",
        currentStage,
        committed,
        { cause: error },
        diagnostic,
      );
    }

    return {
      collectionRemoved,
      workflowsRemoved: workflowRows.length,
      buttonsRemoved: buttonRows.length,
      grantsRemoved: fixtureGrants.length,
      executionsRemoved: fixtureExecutions.length,
      jobsRemoved: fixtureJobs.length,
      jobLogsRemoved: jobLogRows.length,
      runsRemoved: fixtureRuns.length,
      runLogsRemoved: runLogRows.length,
      hotkeySyncRequired,
    };
  } catch (error) {
    let rollbackSucceeded: boolean | null = null;
    if (transactionStarted) {
      try {
        await db.execute("ROLLBACK");
        rollbackSucceeded = true;
      } catch {
        rollbackSucceeded = false;
      }
      transactionStarted = false;
    }
    finishAuthorizationMutationOnce();
    if (error instanceof WindowsSmokeFixtureResetError) throw error;
    const diagnostic: WindowsSmokeResetDiagnostic = {
      rootCauseClass: "NATIVE_TRANSACTION_PREFLIGHT_FAILURE",
      operation: "preflight",
      rollbackSucceeded,
    };
    options.onDevelopmentDiagnostic?.(diagnostic);
    throw new WindowsSmokeFixtureResetError(
      "FIXTURE_RESET_PREFLIGHT_FAILED",
      "preflight",
      false,
      { cause: error },
      diagnostic,
    );
  }
}

let mutationTail: Promise<void> = Promise.resolve();

export function serializeWindowsSmokeFixtureMutation<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const result = mutationTail.then(operation, operation);
  mutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
