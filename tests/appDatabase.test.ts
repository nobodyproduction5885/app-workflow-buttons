import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLockManager } from "./helpers/webLocks";

describe("application-owned SQLite database", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    Object.defineProperty(navigator, "locks", { value: createTestLockManager(), configurable: true });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await (await import("../src/lib/storage/app-database")).closeWorkflowButtonsDatabase();
  });

  it("creates the product schema and round-trips integrity-protected settings", async () => {
    const { workflowButtonsDb } = await import(
      "../src/lib/storage/app-database"
    );

    await workflowButtonsDb.setSetting("workflow-buttons:test", {
      enabled: true,
    });

    await expect(
      workflowButtonsDb.getSetting("workflow-buttons:test"),
    ).resolves.toEqual({ enabled: true });
    const tables = await workflowButtonsDb.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "settings",
        "wb_buttons",
        "wb_collections",
        "wb_workflows",
        "jobs",
        "job_logs",
      ]),
    );
  });

  it("rejects a setting whose stored checksum no longer matches", async () => {
    const { workflowButtonsDb } = await import(
      "../src/lib/storage/app-database"
    );
    await workflowButtonsDb.setSetting("workflow-buttons:test", {
      enabled: true,
    });
    await workflowButtonsDb.execute(
      "UPDATE settings SET value_json = ? WHERE key = ?",
      ['{"enabled":false}', "workflow-buttons:test"],
    );

    await expect(
      workflowButtonsDb.getSetting("workflow-buttons:test"),
    ).rejects.toThrow("integrity validation");
  });

  it("persists the browser database across a fresh module instance", async () => {
    const first = await import("../src/lib/storage/app-database");
    await first.workflowButtonsDb.execute(
      `INSERT INTO wb_collections (id, name, is_system)
       VALUES (?, ?, ?)`,
      ["collection-1", "Persisted", 0],
    );

    await first.closeWorkflowButtonsDatabase();
    vi.resetModules();
    const second = await import("../src/lib/storage/app-database");
    await expect(
      second.workflowButtonsDb.query<{ id: string; name: string }>(
        "SELECT id, name FROM wb_collections WHERE id = ?",
        ["collection-1"],
      ),
    ).resolves.toEqual([{ id: "collection-1", name: "Persisted" }]);
  });

  it("keeps foreign keys enabled after snapshot writes and rolls back a rejected durable write", async () => {
    const { workflowButtonsDb: db } = await import("../src/lib/storage/app-database");
    await db.setSetting("first", { value: "preserved" });
    const before = localStorage.getItem("workflow-buttons:v1:sqlite");
    const rejected = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("synthetic quota failure", "QuotaExceededError");
    });
    await expect(db.setSetting("second", { value: "must-not-appear" })).rejects.toThrow("could not be persisted");
    rejected.mockRestore();
    expect(localStorage.getItem("workflow-buttons:v1:sqlite")).toBe(before);
    await expect(db.getSetting("second")).resolves.toBeUndefined();
    await expect(db.getSetting("first")).resolves.toEqual({ value: "preserved" });
    await expect(db.query("PRAGMA foreign_keys")).resolves.toEqual([{ foreign_keys: 1 }]);
    await expect(db.execute("INSERT INTO job_logs (id, job_id, message) VALUES (?, ?, ?)",
      ["orphan", "missing", "workflow_started"])).rejects.toThrow();
    await expect(db.query("SELECT id FROM job_logs")).resolves.toEqual([]);
    await expect(db.execute("BEGIN IMMEDIATE")).rejects.toThrow("connection-owned");
  });
});
