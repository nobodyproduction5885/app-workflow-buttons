import { getStorageRuntime, releaseStorageRuntime } from "../runtime/storage-runtime";

export interface DatabaseExecutionResult {
  readonly rowsAffected: number;
  readonly lastInsertId?: number;
}

export interface Document {
  readonly id: string;
  readonly title: string;
  readonly slug?: string;
  readonly project_tag_id?: string;
  readonly metadata_json?: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface DocSection {
  readonly id: string;
  readonly document_id: string;
  readonly section_index: number;
  readonly heading?: string;
  readonly content: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface DocumentSearchResult {
  readonly document_id: string;
  readonly section_id: string;
  readonly title: string;
  readonly heading?: string;
  readonly content: string;
  readonly rank?: number | null;
}

export interface WorkflowButtonsDatabase {
  query<T extends object = Record<string, unknown>>(
    sql: string,
    values?: readonly unknown[],
  ): Promise<T[]>;
  execute(
    sql: string,
    values?: readonly unknown[],
  ): Promise<DatabaseExecutionResult>;
  getSetting(key: string): Promise<unknown>;
  setSetting(key: string, value: unknown): Promise<void>;
  readonly documents: {
    getById(id: string): Promise<Document | null>;
    search(
      query: string,
      options?: { readonly projectTagId?: string; readonly limit?: number },
    ): Promise<DocumentSearchResult[]>;
  };
  readonly docSections: {
    getForDocument(documentId: string): Promise<DocSection[]>;
  };
}

interface DatabaseDriver {
  close?(): void;
  query<T extends object>(
    sql: string,
    values: readonly unknown[],
  ): Promise<T[]>;
  execute(
    sql: string,
    values: readonly unknown[],
  ): Promise<DatabaseExecutionResult>;
}

const BROWSER_DATABASE_KEY = "workflow-buttons:v1:sqlite";

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS wb_app_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT,
    integrity_checksum TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    slug TEXT,
    project_tag_id TEXT,
    metadata_json TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS doc_sections (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    section_index INTEGER NOT NULL,
    heading TEXT,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS wb_collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0,
    project_tag_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS wb_workflows (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    project_tag_id TEXT,
    collection_id TEXT,
    workflow_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (collection_id) REFERENCES wb_collections(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS wb_workflow_ops (
    workflow_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    op_json TEXT NOT NULL,
    PRIMARY KEY (workflow_id, op_id),
    FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS wb_buttons (
    id TEXT PRIMARY KEY,
    collection_id TEXT,
    title TEXT NOT NULL,
    description TEXT,
    icon TEXT,
    hotkey TEXT,
    triggers_json TEXT,
    context_json TEXT,
    workflow_id TEXT,
    actions_json TEXT,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    style_json TEXT,
    placement_json TEXT,
    switchboard_json TEXT,
    project_tag_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (collection_id) REFERENCES wb_collections(id) ON DELETE SET NULL,
    FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    project_tag_id TEXT,
    metadata_json TEXT,
    stop_requested INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TEXT,
    finished_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS job_logs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    timestamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    level TEXT,
    message TEXT NOT NULL,
    data_json TEXT,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS wb_runs (
    id TEXT PRIMARY KEY,
    workflow_id TEXT,
    button_id TEXT,
    job_id TEXT,
    status TEXT NOT NULL,
    context_json TEXT,
    result_json TEXT,
    error_text TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TEXT,
    finished_at TEXT,
    FOREIGN KEY (workflow_id) REFERENCES wb_workflows(id) ON DELETE SET NULL,
    FOREIGN KEY (button_id) REFERENCES wb_buttons(id) ON DELETE SET NULL,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE IF NOT EXISTS wb_run_logs (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    timestamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    level TEXT,
    message TEXT NOT NULL,
    data_json TEXT,
    FOREIGN KEY (run_id) REFERENCES wb_runs(id) ON DELETE CASCADE
  )`,
  "CREATE INDEX IF NOT EXISTS idx_settings_integrity_checksum ON settings(integrity_checksum)",
  "CREATE INDEX IF NOT EXISTS idx_documents_project_tag_id ON documents(project_tag_id)",
  "CREATE INDEX IF NOT EXISTS idx_doc_sections_document_id ON doc_sections(document_id, section_index)",
  "CREATE INDEX IF NOT EXISTS idx_wb_collections_project_tag_id ON wb_collections(project_tag_id)",
  "CREATE INDEX IF NOT EXISTS idx_wb_workflows_collection_id ON wb_workflows(collection_id)",
  "CREATE INDEX IF NOT EXISTS idx_wb_workflows_project_tag_id ON wb_workflows(project_tag_id)",
  "CREATE INDEX IF NOT EXISTS idx_wb_workflow_ops_workflow_id ON wb_workflow_ops(workflow_id)",
  "CREATE INDEX IF NOT EXISTS idx_wb_buttons_collection_id ON wb_buttons(collection_id)",
  "CREATE INDEX IF NOT EXISTS idx_wb_buttons_workflow_id ON wb_buttons(workflow_id)",
  "CREATE INDEX IF NOT EXISTS idx_wb_buttons_project_tag_id ON wb_buttons(project_tag_id)",
  "CREATE INDEX IF NOT EXISTS idx_jobs_status_created_at ON jobs(status, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_job_logs_job_id_timestamp ON job_logs(job_id, timestamp)",
  "CREATE INDEX IF NOT EXISTS idx_wb_runs_status_created_at ON wb_runs(status, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_wb_run_logs_run_id_timestamp ON wb_run_logs(run_id, timestamp)",
] as const;

function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const runtime = window as unknown as Record<string, unknown>;
  return "__TAURI__" in runtime || "__TAURI_INTERNALS__" in runtime;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function resolveWasmLocation(browserUrl: string): string {
  if (typeof process !== "undefined" && process.versions?.node) {
    const normalizedUrl = decodeURIComponent(browserUrl).replace(/\\/g, "/");
    if (normalizedUrl.startsWith("/")) {
      return `${process.cwd().replace(/\\/g, "/")}${normalizedUrl}`;
    }
  }
  return browserUrl;
}

async function createBrowserDriver(): Promise<DatabaseDriver> {
  await getStorageRuntime();
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
    import("sql.js"),
    import("sql.js/dist/sql-wasm.wasm?url"),
  ]);
  const SQL = await initSqlJs({ locateFile: () => resolveWasmLocation(wasmUrl) });
  const persisted = localStorage.getItem(BROWSER_DATABASE_KEY);
  let database = persisted
    ? new SQL.Database(base64ToBytes(persisted))
    : new SQL.Database();

  const snapshot = () => {
    // sql.js export closes/reopens its connection and resets PRAGMAs.
    const bytes = database.export();
    database.run("PRAGMA foreign_keys = ON");
    return bytes;
  };
  const persist = () => {
    localStorage.setItem(BROWSER_DATABASE_KEY, bytesToBase64(snapshot()));
  };

  return {
    close: () => database.close(),
    async query<T extends object>(
      sql: string,
      values: readonly unknown[],
    ): Promise<T[]> {
      const statement = database.prepare(sql);
      try {
        statement.bind(values);
        const rows: T[] = [];
        while (statement.step()) rows.push(statement.getAsObject() as T);
        return rows;
      } finally {
        statement.free();
      }
    },
    async execute(
      sql: string,
      values: readonly unknown[],
    ): Promise<DatabaseExecutionResult> {
      // One statement, one recoverable browser snapshot. Do not publish an
      // in-memory write if localStorage rejects its durable representation.
      if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql)) {
        throw new Error("A connection-owned transaction is required.");
      }
      const before = snapshot();
      try {
        database.run(sql, values);
        const rowsAffected = database.getRowsModified();
        persist();
        return { rowsAffected };
      } catch {
        database.close();
        database = new SQL.Database(before);
        database.run("PRAGMA foreign_keys = ON");
        throw new Error("Application database write could not be persisted.");
      }
    },
  };
}

async function createTauriDriver(): Promise<DatabaseDriver> {
  const runtime = await getStorageRuntime();
  if (!runtime.native || !runtime.databaseUrl) throw new Error("Native storage is unavailable.");
  const { default: Database } = await import("@tauri-apps/plugin-sql");
  const database = await Database.load(runtime.databaseUrl);
  return {
    query: <T extends object>(
      sql: string,
      values: readonly unknown[],
    ) => database.select<T[]>(sql, [...values]),
    async execute(
      sql: string,
      values: readonly unknown[],
    ): Promise<DatabaseExecutionResult> {
      const result = await database.execute(sql, [...values]);
      return {
        rowsAffected: result.rowsAffected,
        lastInsertId: result.lastInsertId,
      };
    },
  };
}

async function hasColumn(
  driver: DatabaseDriver,
  table: string,
  column: string,
): Promise<boolean> {
  const rows = await driver.query<{ name: string }>(
    `PRAGMA table_info('${table}')`,
    [],
  );
  return rows.some((row) => row.name === column);
}

async function initializeDriver(): Promise<DatabaseDriver> {
  const driver = isTauriRuntime()
    ? await createTauriDriver()
    : await createBrowserDriver();
  await driver.execute("PRAGMA foreign_keys = ON", []);
  for (const statement of SCHEMA_STATEMENTS) await driver.execute(statement, []);

  if (!(await hasColumn(driver, "settings", "integrity_checksum"))) {
    await driver.execute("ALTER TABLE settings ADD COLUMN integrity_checksum TEXT", []);
  }
  if (!(await hasColumn(driver, "wb_workflows", "collection_id"))) {
    await driver.execute("ALTER TABLE wb_workflows ADD COLUMN collection_id TEXT", []);
  }
  await driver.execute(
    `INSERT OR IGNORE INTO wb_app_migrations (id, name) VALUES (?, ?)`,
    [1, "standalone-workflow-buttons-schema"],
  );
  return driver;
}

let driverPromise: Promise<DatabaseDriver> | undefined;

function getDriver(): Promise<DatabaseDriver> {
  driverPromise ??= initializeDriver();
  return driverPromise;
}

async function sha256(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Settings integrity hashing is unavailable.");
  }
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export const workflowButtonsDb: WorkflowButtonsDatabase = {
  async query<T extends object = Record<string, unknown>>(
    sql: string,
    values: readonly unknown[] = [],
  ): Promise<T[]> {
    return (await getDriver()).query<T>(sql, values);
  },
  async execute(
    sql: string,
    values: readonly unknown[] = [],
  ): Promise<DatabaseExecutionResult> {
    return (await getDriver()).execute(sql, values);
  },
  async getSetting(key: string): Promise<unknown> {
    const rows = await workflowButtonsDb.query<{
      value_json?: string | null;
      integrity_checksum?: string | null;
    }>("SELECT value_json, integrity_checksum FROM settings WHERE key = ? LIMIT 1", [key]);
    const raw = rows[0]?.value_json;
    if (raw === undefined || raw === null) return undefined;
    const expected = rows[0]?.integrity_checksum;
    if (expected && (await sha256(raw)) !== expected) {
      throw new Error("Stored application setting failed integrity validation.");
    }
    return JSON.parse(raw) as unknown;
  },
  async setSetting(key: string, value: unknown): Promise<void> {
    const valueJson = JSON.stringify(value);
    const checksum = await sha256(valueJson);
    await workflowButtonsDb.execute(
      `INSERT INTO settings (key, value_json, integrity_checksum, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         integrity_checksum = excluded.integrity_checksum,
         updated_at = CURRENT_TIMESTAMP`,
      [key, valueJson, checksum],
    );
  },
  documents: {
    async getById(id: string): Promise<Document | null> {
      const rows = await workflowButtonsDb.query<Document>(
        "SELECT * FROM documents WHERE id = ? LIMIT 1",
        [id],
      );
      return rows[0] ?? null;
    },
    async search(
      query: string,
      options?: { readonly projectTagId?: string; readonly limit?: number },
    ): Promise<DocumentSearchResult[]> {
      const normalized = query.trim().replace(/[-]+/g, " ").replace(/\s+/g, " ");
      const limit = Math.max(1, Math.min(options?.limit ?? 50, 250));
      const pattern = `%${normalized}%`;
      let sql = `SELECT d.id AS document_id,
                        ds.id AS section_id,
                        d.title,
                        ds.heading,
                        ds.content,
                        NULL AS rank
                   FROM documents d
                   JOIN doc_sections ds ON ds.document_id = d.id
                  WHERE (d.title LIKE ? OR ds.heading LIKE ? OR ds.content LIKE ?)`;
      const values: unknown[] = [pattern, pattern, pattern];
      if (options?.projectTagId) {
        sql += " AND d.project_tag_id = ?";
        values.push(options.projectTagId);
      }
      sql += " ORDER BY d.updated_at DESC, ds.section_index ASC LIMIT ?";
      values.push(limit);
      return workflowButtonsDb.query<DocumentSearchResult>(sql, values);
    },
  },
  docSections: {
    getForDocument(documentId: string): Promise<DocSection[]> {
      return workflowButtonsDb.query<DocSection>(
        "SELECT * FROM doc_sections WHERE document_id = ? ORDER BY section_index",
        [documentId],
      );
    },
  },
};

export function getWorkflowButtonsDb(): WorkflowButtonsDatabase {
  return workflowButtonsDb;
}

/** Explicit lifecycle helper; callers must stop using the database first. */
export async function closeWorkflowButtonsDatabase(): Promise<void> {
  if (driverPromise) (await driverPromise).close?.();
  driverPromise = undefined;
  await releaseStorageRuntime();
}
