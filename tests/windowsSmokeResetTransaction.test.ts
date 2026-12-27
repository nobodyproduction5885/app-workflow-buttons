import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WINDOWS_SMOKE_FIXTURE_IDS,
  WindowsSmokeFixtureService,
} from "../src/lib/acceptance/windows-smoke-fixtures";
import {
  WindowsSmokeFixtureResetError,
  resetWindowsSmokeFixturesTransaction,
  serializeWindowsSmokeFixtureMutation,
  type WindowsSmokeResetDb,
  type WindowsSmokeResetStage,
} from "../src/lib/acceptance/windows-smoke-reset";

const GRANTS_KEY = "workflow-buttons:v1:capability-grants";
const EXECUTIONS_KEY = "workflow-buttons:v1:executions";
const FIXTURE_JOB_IDS = [
  "fixture-job-1",
  "fixture-job-2",
  "fixture-job-3",
  "fixture-job-4",
] as const;
const FIXTURE_EXECUTION_IDS = [
  "fixture-execution-1",
  "fixture-execution-2",
  "fixture-execution-3",
  "fixture-execution-4",
] as const;

class SqliteResetDb implements WindowsSmokeResetDb {
  constructor(readonly native: Database.Database) {}

  async getSetting(key: string): Promise<unknown> {
    const row = this.native
      .prepare("SELECT value_json FROM settings WHERE key = ?")
      .get(key) as { value_json: string } | undefined;
    return row ? JSON.parse(row.value_json) : null;
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    this.native
      .prepare(
        `INSERT INTO settings (key, value_json)
         VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(key, JSON.stringify(value));
  }

  async execute(sql: string, params: unknown[] = []): Promise<void> {
    if (/^(?:BEGIN|COMMIT|ROLLBACK)\b/i.test(sql.trim())) {
      this.native.exec(sql);
      return;
    }
    this.native.prepare(sql).run(...params);
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return this.native.prepare(sql).all(...params) as T[];
  }
}

class FailingSqliteResetDb extends SqliteResetDb {
  private matches = 0;

  constructor(
    native: Database.Database,
    private readonly shouldFail: (sql: string, matchIndex: number) => boolean,
  ) {
    super(native);
  }

  override async execute(
    sql: string,
    params: unknown[] = [],
  ): Promise<void> {
    const matchIndex = this.matches + 1;
    if (this.shouldFail(sql.trim(), matchIndex)) {
      this.matches = matchIndex;
      throw new Error("injected persistence failure");
    }
    this.matches = matchIndex;
    await super.execute(sql, params);
  }
}

function createResetDb(options: { fixtureHotkey?: boolean } = {}): SqliteResetDb {
  const native = new Database(":memory:");
  native.pragma("foreign_keys = ON");
  native.exec(`
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );
    CREATE TABLE wb_collections (
      id TEXT PRIMARY KEY
    );
    CREATE TABLE wb_workflows (
      id TEXT PRIMARY KEY,
      collection_id TEXT
    );
    CREATE TABLE wb_workflow_ops (
      workflow_id TEXT NOT NULL,
      op_id TEXT NOT NULL,
      PRIMARY KEY (workflow_id, op_id),
      FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE CASCADE
    );
    CREATE TABLE wb_buttons (
      id TEXT PRIMARY KEY,
      collection_id TEXT,
      workflow_id TEXT,
      hotkey TEXT,
      FOREIGN KEY (collection_id) REFERENCES wb_collections(id) ON DELETE SET NULL,
      FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE SET NULL
    );
    CREATE TABLE jobs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      metadata_json TEXT
    );
    CREATE TABLE job_logs (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );
    CREATE TABLE wb_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT,
      button_id TEXT,
      job_id TEXT
    );
    CREATE TABLE wb_run_logs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES wb_runs(id) ON DELETE CASCADE
    );
  `);

  native
    .prepare("INSERT INTO wb_collections (id) VALUES (?)")
    .run(WINDOWS_SMOKE_FIXTURE_IDS.collection);
  native
    .prepare("INSERT INTO wb_collections (id) VALUES (?)")
    .run("unrelated-collection");

  const workflowInsert = native.prepare(
    "INSERT INTO wb_workflows (id, collection_id) VALUES (?, ?)",
  );
  const opInsert = native.prepare(
    "INSERT INTO wb_workflow_ops (workflow_id, op_id) VALUES (?, ?)",
  );
  for (const [index, workflowId] of WINDOWS_SMOKE_FIXTURE_IDS.workflows.entries()) {
    workflowInsert.run(workflowId, WINDOWS_SMOKE_FIXTURE_IDS.collection);
    opInsert.run(workflowId, `fixture-op-${index}`);
  }
  workflowInsert.run("unrelated-workflow", "unrelated-collection");
  opInsert.run("unrelated-workflow", "unrelated-op");

  const buttonInsert = native.prepare(
    "INSERT INTO wb_buttons (id, collection_id, workflow_id, hotkey) VALUES (?, ?, ?, ?)",
  );
  for (const [index, buttonId] of WINDOWS_SMOKE_FIXTURE_IDS.buttons.entries()) {
    buttonInsert.run(
      buttonId,
      WINDOWS_SMOKE_FIXTURE_IDS.collection,
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[index],
      options.fixtureHotkey && index === 0 ? "CTRL+ALT+SHIFT+F11" : null,
    );
  }
  buttonInsert.run(
    "unrelated-button",
    "unrelated-collection",
    "unrelated-workflow",
    "CTRL+ALT+SHIFT+F12",
  );

  const grants = [
    ...WINDOWS_SMOKE_FIXTURE_IDS.workflows.map((subjectId, index) => ({
      schemaVersion: 1 as const,
      id: `fixture-grant-${index}`,
      subjectType: "workflow" as const,
      subjectId,
      revisionHash: `wb1:${String(index + 1).repeat(64)}`,
      capabilities: [],
      approvedAt: "2026-07-30T00:00:00.000Z",
      source: "local-user" as const,
    })),
    {
      schemaVersion: 1 as const,
      id: "unrelated-grant",
      subjectType: "workflow" as const,
      subjectId: "unrelated-workflow",
      revisionHash: `wb1:${"f".repeat(64)}`,
      capabilities: [],
      approvedAt: "2026-07-30T00:00:00.000Z",
      source: "local-user" as const,
    },
  ];
  const executions = [
    ...FIXTURE_EXECUTION_IDS.map((instanceId, index) => ({
      instanceId,
      workflowId:
        WINDOWS_SMOKE_FIXTURE_IDS.workflows[
          Math.min(index, WINDOWS_SMOKE_FIXTURE_IDS.workflows.length - 1)
        ],
      variables: {},
      status: "failed",
    })),
    {
      instanceId: "unrelated-execution",
      workflowId: "unrelated-workflow",
      variables: {},
      status: "completed",
    },
  ];
  const db = new SqliteResetDb(native);
  void db.setSetting(GRANTS_KEY, { schemaVersion: 1, grants });
  void db.setSetting(EXECUTIONS_KEY, JSON.stringify(executions));

  const jobInsert = native.prepare(
    "INSERT INTO jobs (id, type, metadata_json) VALUES (?, 'workflow', ?)",
  );
  const jobLogInsert = native.prepare(
    "INSERT INTO job_logs (id, job_id) VALUES (?, ?)",
  );
  for (const [index, jobId] of FIXTURE_JOB_IDS.entries()) {
    const fixtureIndex = Math.min(
      index,
      WINDOWS_SMOKE_FIXTURE_IDS.workflows.length - 1,
    );
    jobInsert.run(
      jobId,
      JSON.stringify({
        workflowId: WINDOWS_SMOKE_FIXTURE_IDS.workflows[fixtureIndex],
        buttonId: WINDOWS_SMOKE_FIXTURE_IDS.buttons[fixtureIndex],
      }),
    );
    for (let logIndex = 0; logIndex < 4; logIndex += 1) {
      jobLogInsert.run(`fixture-job-log-${index}-${logIndex}`, jobId);
    }
  }
  jobInsert.run(
    "unrelated-job",
    JSON.stringify({
      workflowId: "unrelated-workflow",
      buttonId: "unrelated-button",
    }),
  );
  jobLogInsert.run("unrelated-job-log", "unrelated-job");

  native
    .prepare(
      "INSERT INTO wb_runs (id, workflow_id, button_id, job_id) VALUES (?, ?, ?, ?)",
    )
    .run(
      "fixture-run",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      FIXTURE_JOB_IDS[0],
    );
  native
    .prepare(
      "INSERT INTO wb_runs (id, workflow_id, button_id, job_id) VALUES (?, ?, ?, ?)",
    )
    .run(
      "unrelated-run",
      "unrelated-workflow",
      "unrelated-button",
      "unrelated-job",
    );
  native
    .prepare("INSERT INTO wb_run_logs (id, run_id) VALUES (?, ?)")
    .run("fixture-run-log", "fixture-run");
  native
    .prepare("INSERT INTO wb_run_logs (id, run_id) VALUES (?, ?)")
    .run("unrelated-run-log", "unrelated-run");
  return db;
}

function snapshot(db: SqliteResetDb): string {
  const tables = [
    "settings",
    "wb_collections",
    "wb_workflows",
    "wb_workflow_ops",
    "wb_buttons",
    "jobs",
    "job_logs",
    "wb_runs",
    "wb_run_logs",
  ];
  return JSON.stringify(
    Object.fromEntries(
      tables.map((table) => [
        table,
        db.native.prepare(`SELECT * FROM ${table} ORDER BY 1`).all(),
      ]),
    ),
  );
}

function unrelatedSnapshot(db: SqliteResetDb): string {
  const settings = db.native
    .prepare("SELECT key, value_json FROM settings ORDER BY key")
    .all()
    .map((row) => {
      const value = JSON.parse((row as { value_json: string }).value_json);
      if ((row as { key: string }).key === GRANTS_KEY) {
        return {
          key: GRANTS_KEY,
          value: {
            schemaVersion: 1,
            grants: value.grants.filter(
              (grant: { subjectId: string }) =>
                grant.subjectId === "unrelated-workflow",
            ),
          },
        };
      }
      const executions = JSON.parse(value);
      return {
        key: EXECUTIONS_KEY,
        value: executions.filter(
          (execution: { workflowId: string }) =>
            execution.workflowId === "unrelated-workflow",
        ),
      };
    });
  return JSON.stringify({
    settings,
    collections: db.native
      .prepare("SELECT * FROM wb_collections WHERE id = 'unrelated-collection'")
      .all(),
    workflows: db.native
      .prepare("SELECT * FROM wb_workflows WHERE id = 'unrelated-workflow'")
      .all(),
    buttons: db.native
      .prepare("SELECT * FROM wb_buttons WHERE id = 'unrelated-button'")
      .all(),
    jobs: db.native
      .prepare("SELECT * FROM jobs WHERE id = 'unrelated-job'")
      .all(),
    jobLogs: db.native
      .prepare("SELECT * FROM job_logs WHERE job_id = 'unrelated-job'")
      .all(),
    runs: db.native
      .prepare("SELECT * FROM wb_runs WHERE id = 'unrelated-run'")
      .all(),
    runLogs: db.native
      .prepare("SELECT * FROM wb_run_logs WHERE run_id = 'unrelated-run'")
      .all(),
  });
}

function updateFixtureRunIdentity(
  db: SqliteResetDb,
  workflowId: string | null,
  buttonId: string | null,
  jobId: string | null,
): void {
  db.native
    .prepare(
      `UPDATE wb_runs
       SET workflow_id = ?, button_id = ?, job_id = ?
       WHERE id = 'fixture-run'`,
    )
    .run(workflowId, buttonId, jobId);
}

function expectDatabaseSound(db: SqliteResetDb): void {
  expect(db.native.pragma("foreign_key_check")).toEqual([]);
  expect(db.native.pragma("integrity_check", { simple: true })).toBe("ok");
}

const rollbackStages: WindowsSmokeResetStage[] = [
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
];

const openDatabases: Database.Database[] = [];

afterEach(() => {
  while (openDatabases.length > 0) openDatabases.pop()?.close();
  vi.restoreAllMocks();
});

describe("Windows smoke atomic reset", () => {
  it.each(rollbackStages)(
    "rolls back the complete fixture snapshot when failure is injected at %s",
    async (failureStage) => {
      const db = createResetDb();
      openDatabases.push(db.native);
      const before = snapshot(db);

      await expect(
        resetWindowsSmokeFixturesTransaction(
          WINDOWS_SMOKE_FIXTURE_IDS,
          {
            db,
            injectFailure: (stage) => {
              if (stage === failureStage) throw new Error("injected");
            },
          },
        ),
      ).rejects.toMatchObject({
        name: "WindowsSmokeFixtureResetError",
        code: "FIXTURE_RESET_TRANSACTION_FAILED",
        committed: false,
      });
      expect(snapshot(db)).toBe(before);
    },
  );

  it("commits the complete deletion before reporting a hotkey cleanup failure", async () => {
    const db = createResetDb({ fixtureHotkey: true });
    openDatabases.push(db.native);
    const unrelatedBefore = unrelatedSnapshot(db);
    const syncHotkeys = vi.fn(async () => {
      throw new Error("injected hotkey failure");
    });
    const service = new WindowsSmokeFixtureService({
      db,
      syncHotkeys,
      refreshExecutionCache: async () => undefined,
    });

    await expect(service.reset()).rejects.toMatchObject({
      name: "WindowsSmokeFixtureResetError",
      code: "FIXTURE_RESET_HOTKEY_SYNC_FAILED",
      stage: "during_hotkey_cleanup",
      committed: true,
    });
    expect(syncHotkeys).toHaveBeenCalledOnce();
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
    expect(
      db.native
        .prepare(
          `SELECT id FROM wb_buttons WHERE id IN (${WINDOWS_SMOKE_FIXTURE_IDS.buttons.map(() => "?").join(", ")})`,
        )
        .all(...WINDOWS_SMOKE_FIXTURE_IDS.buttons),
    ).toEqual([]);
    expect(
      db.native
        .prepare(
          `SELECT id FROM wb_workflows WHERE id IN (${WINDOWS_SMOKE_FIXTURE_IDS.workflows.map(() => "?").join(", ")})`,
        )
        .all(...WINDOWS_SMOKE_FIXTURE_IDS.workflows),
    ).toEqual([]);
    expect(
      db.native
        .prepare(
          `SELECT id FROM jobs WHERE id IN (${FIXTURE_JOB_IDS.map(() => "?").join(", ")})`,
        )
        .all(...FIXTURE_JOB_IDS),
    ).toEqual([]);
  });

  it("recovers the legacy state where only null-parent fixture buttons and evidence remain", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    db.native
      .prepare(
        `DELETE FROM wb_collections WHERE id = ?`,
      )
      .run(WINDOWS_SMOKE_FIXTURE_IDS.collection);
    db.native
      .prepare(
        `DELETE FROM wb_workflows WHERE id IN (${WINDOWS_SMOKE_FIXTURE_IDS.workflows.map(() => "?").join(", ")})`,
      )
      .run(...WINDOWS_SMOKE_FIXTURE_IDS.workflows);
    const grantEnvelope = JSON.parse(
      db.native
        .prepare("SELECT value_json FROM settings WHERE key = ?")
        .pluck()
        .get(GRANTS_KEY) as string,
    );
    grantEnvelope.grants = grantEnvelope.grants.filter(
      (grant: { subjectId: string }) =>
        grant.subjectId === "unrelated-workflow",
    );
    db.native
      .prepare("UPDATE settings SET value_json = ? WHERE key = ?")
      .run(JSON.stringify(grantEnvelope), GRANTS_KEY);
    const executionString = JSON.parse(
      db.native
        .prepare("SELECT value_json FROM settings WHERE key = ?")
        .pluck()
        .get(EXECUTIONS_KEY) as string,
    );
    const executions = JSON.parse(executionString).filter(
      (execution: { workflowId: string }) =>
        execution.workflowId === "unrelated-workflow",
    );
    db.native
      .prepare("UPDATE settings SET value_json = ? WHERE key = ?")
      .run(JSON.stringify(JSON.stringify(executions)), EXECUTIONS_KEY);
    const unrelatedBefore = unrelatedSnapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).resolves.toMatchObject({
      collectionRemoved: false,
      workflowsRemoved: 0,
      buttonsRemoved: 4,
      grantsRemoved: 0,
      executionsRemoved: 0,
      jobsRemoved: 4,
      jobLogsRemoved: 16,
    });
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
    expect(
      db.native
        .prepare(
          `SELECT id FROM wb_buttons WHERE id IN (${WINDOWS_SMOKE_FIXTURE_IDS.buttons.map(() => "?").join(", ")})`,
        )
        .all(...WINDOWS_SMOKE_FIXTURE_IDS.buttons),
    ).toEqual([]);
  });

  it("is idempotent after complete deletion and preserves unrelated rows byte-for-byte", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    const unrelatedBefore = unrelatedSnapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).resolves.toMatchObject({
      collectionRemoved: true,
      workflowsRemoved: 4,
      buttonsRemoved: 4,
      grantsRemoved: 4,
      executionsRemoved: 4,
      jobsRemoved: 4,
    });
    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).resolves.toMatchObject({
      collectionRemoved: false,
      workflowsRemoved: 0,
      buttonsRemoved: 0,
      grantsRemoved: 0,
      executionsRemoved: 0,
      jobsRemoved: 0,
    });
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
  });

  it("reproduces and removes the exact residual four-job/sixteen-log state through the production service path", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    db.native
      .prepare("DELETE FROM wb_run_logs WHERE run_id = 'fixture-run'")
      .run();
    db.native.prepare("DELETE FROM wb_runs WHERE id = 'fixture-run'").run();
    db.native
      .prepare(
        `DELETE FROM wb_buttons WHERE id IN (${WINDOWS_SMOKE_FIXTURE_IDS.buttons.map(() => "?").join(", ")})`,
      )
      .run(...WINDOWS_SMOKE_FIXTURE_IDS.buttons);
    db.native
      .prepare(
        `DELETE FROM wb_workflow_ops WHERE workflow_id IN (${WINDOWS_SMOKE_FIXTURE_IDS.workflows.map(() => "?").join(", ")})`,
      )
      .run(...WINDOWS_SMOKE_FIXTURE_IDS.workflows);
    db.native
      .prepare(
        `DELETE FROM wb_workflows WHERE id IN (${WINDOWS_SMOKE_FIXTURE_IDS.workflows.map(() => "?").join(", ")})`,
      )
      .run(...WINDOWS_SMOKE_FIXTURE_IDS.workflows);
    db.native
      .prepare("DELETE FROM wb_collections WHERE id = ?")
      .run(WINDOWS_SMOKE_FIXTURE_IDS.collection);
    db.native
      .prepare("UPDATE settings SET value_json = ? WHERE key = ?")
      .run(
        JSON.stringify({
          schemaVersion: 1,
          grants: [
            {
              schemaVersion: 1,
              id: "unrelated-grant",
              subjectType: "workflow",
              subjectId: "unrelated-workflow",
              revisionHash: `wb1:${"f".repeat(64)}`,
              capabilities: [],
              approvedAt: "2026-07-30T00:00:00.000Z",
              source: "local-user",
            },
          ],
        }),
        GRANTS_KEY,
      );
    db.native
      .prepare("UPDATE settings SET value_json = ? WHERE key = ?")
      .run(
        JSON.stringify(
          JSON.stringify([
            {
              instanceId: "unrelated-execution",
              workflowId: "unrelated-workflow",
              variables: {},
              status: "completed",
            },
          ]),
        ),
        EXECUTIONS_KEY,
      );
    const unrelatedBefore = unrelatedSnapshot(db);
    const service = new WindowsSmokeFixtureService({
      db,
      refreshExecutionCache: async () => undefined,
      syncHotkeys: async () => undefined,
    });

    await expect(service.reset()).resolves.toMatchObject({
      collectionRemoved: false,
      workflowsRemoved: 0,
      buttonsRemoved: 0,
      grantsRemoved: 0,
      executionsRemoved: 0,
      jobsRemoved: 4,
      jobLogsRemoved: 16,
      runsRemoved: 0,
      runLogsRemoved: 0,
    });
    await expect(service.reset()).resolves.toMatchObject({
      jobsRemoved: 0,
      jobLogsRemoved: 0,
    });
    expect(
      db.native.prepare("SELECT id FROM jobs WHERE id LIKE 'fixture-job-%'").all(),
    ).toEqual([]);
    expect(
      db.native
        .prepare("SELECT id FROM job_logs WHERE id LIKE 'fixture-job-log-%'")
        .all(),
    ).toEqual([]);
    expect(db.native.pragma("foreign_key_check")).toEqual([]);
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
  });

  it("removes any exact-owned fixture job/log subset without a fixed count gate", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    db.native
      .prepare("DELETE FROM job_logs WHERE id = 'fixture-job-log-0-0'")
      .run();
    const unrelatedBefore = unrelatedSnapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).resolves.toMatchObject({
      jobsRemoved: 4,
      jobLogsRemoved: 15,
    });
    expect(
      db.native.prepare("SELECT id FROM jobs WHERE id LIKE 'fixture-job-%'").all(),
    ).toEqual([]);
    expect(
      db.native
        .prepare("SELECT id FROM job_logs WHERE id LIKE 'fixture-job-log-%'")
        .all(),
    ).toEqual([]);
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
  });

  it("removes more than four exact-owned fixture attempts and preserves unrelated rows", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    db.native
      .prepare("INSERT INTO jobs (id, type, metadata_json) VALUES (?, 'workflow', ?)")
      .run(
        "fixture-job-extra",
        JSON.stringify({
          workflowId: WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
          buttonId: WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
        }),
      );
    db.native
      .prepare("INSERT INTO job_logs (id, job_id) VALUES (?, ?)")
      .run("fixture-job-extra-log-1", "fixture-job-extra");
    db.native
      .prepare("INSERT INTO job_logs (id, job_id) VALUES (?, ?)")
      .run("fixture-job-extra-log-2", "fixture-job-extra");
    const unrelatedBefore = unrelatedSnapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).resolves.toMatchObject({
      jobsRemoved: 5,
      jobLogsRemoved: 18,
    });
    expect(
      db.native.prepare("SELECT id FROM jobs WHERE id LIKE 'fixture-job-%'").all(),
    ).toEqual([]);
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
  });

  it.each([
    [
      "complete tuple",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      FIXTURE_JOB_IDS[0],
    ],
    [
      "workflow/button with nullable job",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      null,
    ],
    [
      "workflow/job with nullable button",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      null,
      FIXTURE_JOB_IDS[0],
    ],
    [
      "button/job with nullable workflow",
      null,
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      FIXTURE_JOB_IDS[0],
    ],
    ["workflow only", WINDOWS_SMOKE_FIXTURE_IDS.workflows[0], null, null],
    ["button only", null, WINDOWS_SMOKE_FIXTURE_IDS.buttons[0], null],
    ["job only", null, null, FIXTURE_JOB_IDS[0]],
  ])(
    "removes an internally consistent fixture run with a supported %s shape",
    async (_label, workflowId, buttonId, jobId) => {
      const db = createResetDb();
      openDatabases.push(db.native);
      updateFixtureRunIdentity(db, workflowId, buttonId, jobId);
      const unrelatedBefore = unrelatedSnapshot(db);

      await expect(
        resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, {
          db,
        }),
      ).resolves.toMatchObject({ runsRemoved: 1, runLogsRemoved: 1 });
      expect(
        db.native
          .prepare("SELECT id FROM wb_runs WHERE id = 'fixture-run'")
          .all(),
      ).toEqual([]);
      expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
      expectDatabaseSound(db);
    },
  );

  it("leaves a fully detached nullable run and its log untouched", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    updateFixtureRunIdentity(db, null, null, null);
    const detachedBefore = db.native
      .prepare(
        `SELECT wb_runs.*, wb_run_logs.id AS log_id
         FROM wb_runs
         LEFT JOIN wb_run_logs ON wb_run_logs.run_id = wb_runs.id
         WHERE wb_runs.id = 'fixture-run'`,
      )
      .all();
    const unrelatedBefore = unrelatedSnapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).resolves.toMatchObject({ runsRemoved: 0, runLogsRemoved: 0 });
    expect(
      db.native
        .prepare(
          `SELECT wb_runs.*, wb_run_logs.id AS log_id
           FROM wb_runs
           LEFT JOIN wb_run_logs ON wb_run_logs.run_id = wb_runs.id
           WHERE wb_runs.id = 'fixture-run'`,
        )
        .all(),
    ).toEqual(detachedBefore);
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
    expectDatabaseSound(db);
  });

  it.each([
    [
      "fixture workflow mixed with unrelated button",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      "unrelated-button",
      null,
    ],
    [
      "fixture button mixed with unrelated workflow",
      "unrelated-workflow",
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      null,
    ],
    [
      "fixture job mixed with unrelated workflow",
      "unrelated-workflow",
      null,
      FIXTURE_JOB_IDS[0],
    ],
    [
      "fixture workflow mixed with unrelated job",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      null,
      "unrelated-job",
    ],
    [
      "fixture button mixed with unrelated job",
      null,
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      "unrelated-job",
    ],
    [
      "cross-fixture workflow/button mismatch",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[1],
      null,
    ],
    [
      "cross-fixture job contradiction",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      FIXTURE_JOB_IDS[1],
    ],
    [
      "fixture tuple mixed with unrelated job",
      WINDOWS_SMOKE_FIXTURE_IDS.workflows[0],
      WINDOWS_SMOKE_FIXTURE_IDS.buttons[0],
      "unrelated-job",
    ],
    [
      "unrelated tuple mixed with fixture job",
      "unrelated-workflow",
      "unrelated-button",
      FIXTURE_JOB_IDS[0],
    ],
  ])(
    "fails closed atomically for %s",
    async (_label, workflowId, buttonId, jobId) => {
      const db = createResetDb();
      openDatabases.push(db.native);
      updateFixtureRunIdentity(db, workflowId, buttonId, jobId);
      const before = snapshot(db);
      const unrelatedBefore = unrelatedSnapshot(db);

      await expect(
        resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, {
          db,
        }),
      ).rejects.toMatchObject({
        name: "WindowsSmokeFixtureResetError",
        code: "FIXTURE_RESET_PREFLIGHT_FAILED",
        stage: "preflight",
        committed: false,
        diagnostic: expect.objectContaining({ rollbackSucceeded: true }),
      });
      expect(snapshot(db)).toBe(before);
      expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
      expectDatabaseSound(db);
    },
  );

  it("fails closed atomically when a fixture run references malformed fixture job metadata", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    db.native
      .prepare("UPDATE jobs SET metadata_json = ? WHERE id = ?")
      .run("{", FIXTURE_JOB_IDS[0]);
    const before = snapshot(db);
    const unrelatedBefore = unrelatedSnapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).rejects.toMatchObject({
      name: "WindowsSmokeFixtureResetError",
      code: "FIXTURE_RESET_PREFLIGHT_FAILED",
      stage: "preflight",
      committed: false,
      diagnostic: expect.objectContaining({ rollbackSucceeded: true }),
    });
    expect(snapshot(db)).toBe(before);
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
    expectDatabaseSound(db);
  });

  it.each([
    ["first log", /^DELETE FROM job_logs\b/i, 1],
    ["after some logs", /^DELETE FROM job_logs\b/i, 3],
    ["first job", /^DELETE FROM jobs\b/i, 1],
    ["after some jobs", /^DELETE FROM jobs\b/i, 3],
    ["commit", /^COMMIT$/i, 1],
  ])(
    "restores the complete original state when persistence fails at %s",
    async (_label, pattern, targetMatch) => {
      const seeded = createResetDb();
      openDatabases.push(seeded.native);
      let relevantMatches = 0;
      const db = new FailingSqliteResetDb(seeded.native, (sql) => {
        if (!pattern.test(sql)) return false;
        relevantMatches += 1;
        return relevantMatches === targetMatch;
      });
      const before = snapshot(seeded);

      await expect(
        resetWindowsSmokeFixturesTransaction(
          WINDOWS_SMOKE_FIXTURE_IDS,
          { db },
        ),
      ).rejects.toMatchObject({
        name: "WindowsSmokeFixtureResetError",
        code: "FIXTURE_RESET_TRANSACTION_FAILED",
        committed: false,
        diagnostic: expect.objectContaining({
          rollbackSucceeded: true,
        }),
      });
      expect(snapshot(seeded)).toBe(before);
    },
  );

  it("rolls back when a foreign-key constraint rejects a fixture job deletion", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    db.native.exec(`
      CREATE TABLE fixture_job_restrict (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE RESTRICT
      );
      INSERT INTO fixture_job_restrict (id, job_id)
      VALUES ('restrict-fixture-job', 'fixture-job-1');
    `);
    const before = snapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).rejects.toMatchObject({
      name: "WindowsSmokeFixtureResetError",
      code: "FIXTURE_RESET_TRANSACTION_FAILED",
      committed: false,
    });
    expect(snapshot(db)).toBe(before);
  });

  it("reports a post-commit cache refresh failure without claiming rollback", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    const service = new WindowsSmokeFixtureService({
      db,
      refreshExecutionCache: async () => {
        throw new Error("injected refresh failure");
      },
    });

    await expect(service.reset()).rejects.toMatchObject({
      name: "WindowsSmokeFixtureResetError",
      code: "FIXTURE_RESET_REFRESH_FAILED",
      stage: "ui_refresh",
      committed: true,
      diagnostic: {
        rootCauseClass: "POST_COMMIT_REFRESH_FAILURE",
        operation: "post-commit-refresh",
        rollbackSucceeded: null,
      },
    });
    expect(
      db.native.prepare("SELECT id FROM jobs WHERE id LIKE 'fixture-job-%'").all(),
    ).toEqual([]);
  });

  it("removes stale fixture revisions by exact stable subject ID without logging payloads", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unrelatedBefore = unrelatedSnapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).resolves.toMatchObject({ grantsRemoved: 4 });
    expect(unrelatedSnapshot(db)).toBe(unrelatedBefore);
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("uses a stable typed preflight error for an unrelated stable-ID collision", async () => {
    const db = createResetDb();
    openDatabases.push(db.native);
    db.native
      .prepare("UPDATE wb_buttons SET collection_id = ? WHERE id = ?")
      .run("unrelated-collection", WINDOWS_SMOKE_FIXTURE_IDS.buttons[0]);
    const before = snapshot(db);

    await expect(
      resetWindowsSmokeFixturesTransaction(WINDOWS_SMOKE_FIXTURE_IDS, { db }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WindowsSmokeFixtureResetError>>({
        name: "WindowsSmokeFixtureResetError",
        code: "FIXTURE_RESET_PREFLIGHT_FAILED",
        stage: "preflight",
        committed: false,
      }),
    );
    expect(snapshot(db)).toBe(before);
  });

  it("serializes install and reset mutations without overlap", async () => {
    const events: string[] = [];
    let releaseInstall: (() => void) | undefined;
    const installGate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });

    const install = serializeWindowsSmokeFixtureMutation(async () => {
      events.push("install:start");
      await installGate;
      events.push("install:end");
    });
    const reset = serializeWindowsSmokeFixtureMutation(async () => {
      events.push("reset:start");
      events.push("reset:end");
    });

    await Promise.resolve();
    expect(events).toEqual(["install:start"]);
    releaseInstall?.();
    await Promise.all([install, reset]);
    expect(events).toEqual([
      "install:start",
      "install:end",
      "reset:start",
      "reset:end",
    ]);
  });

  it("serializes two reset mutations without overlap", async () => {
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = serializeWindowsSmokeFixtureMutation(async () => {
      events.push("first:start");
      await firstGate;
      events.push("first:end");
    });
    const second = serializeWindowsSmokeFixtureMutation(async () => {
      events.push("second:start");
      events.push("second:end");
    });

    await Promise.resolve();
    expect(events).toEqual(["first:start"]);
    releaseFirst?.();
    await Promise.all([first, second]);
    expect(events).toEqual([
      "first:start",
      "first:end",
      "second:start",
      "second:end",
    ]);
  });
});
