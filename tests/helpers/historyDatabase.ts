import Sqlite from "better-sqlite3";
import { createHash } from "node:crypto";
import type { WorkflowButtonsDatabase } from "../../src/lib/storage/app-database";

/** Real SQLite with synthetic, isolated data; no application/user data path. */
export function createHistoryDatabase(filename = ":memory:") {
  const sqlite = new Sqlite(filename);
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(`
    CREATE TABLE jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT,
      status TEXT NOT NULL, project_tag_id TEXT, metadata_json TEXT,
      stop_requested INTEGER DEFAULT 0, created_at TEXT, started_at TEXT, finished_at TEXT);
    CREATE TABLE job_logs (id TEXT PRIMARY KEY, job_id TEXT NOT NULL,
      timestamp TEXT, level TEXT, message TEXT, data_json TEXT,
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT, integrity_checksum TEXT);
  `);
  const database: WorkflowButtonsDatabase = {
    async query<T extends object>(sql: string, values: readonly unknown[] = []) {
      return sqlite.prepare(sql).all(...values) as T[];
    },
    async execute(sql: string, values: readonly unknown[] = []) {
      const result = sqlite.prepare(sql).run(...values);
      return { rowsAffected: result.changes };
    },
    async getSetting(key: string) {
      const row = sqlite.prepare("SELECT value_json, integrity_checksum FROM settings WHERE key = ?").get(key) as
        { value_json: string; integrity_checksum: string } | undefined;
      if (!row) return undefined;
      if (createHash("sha256").update(row.value_json).digest("hex") !== row.integrity_checksum) throw new Error("integrity validation");
      return JSON.parse(row.value_json) as unknown;
    },
    async setSetting(key: string, value: unknown) {
      const raw = JSON.stringify(value);
      sqlite.prepare("INSERT OR REPLACE INTO settings VALUES (?, ?, ?)").run(key, raw, createHash("sha256").update(raw).digest("hex"));
    },
    documents: { async getById() { return null; }, async search() { return []; } },
    docSections: { async getForDocument() { return []; } },
  };
  return { sqlite, database };
}
