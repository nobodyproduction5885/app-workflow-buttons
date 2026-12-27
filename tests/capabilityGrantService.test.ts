import { describe, expect, it, vi } from "vitest";
import type { Capability } from "../src/lib/engine/capabilities";
import type { WorkflowCapabilityGrant } from "../src/lib/security/capability-grant-schema";
import {
  isAuthorizationInputsMutationInProgress,
  subscribeToAuthorizationInputChanges,
} from "../src/lib/security/authorization-change-events";
import {
  CAPABILITY_GRANTS_SETTING_KEY,
  CapabilityGrantService,
  type CapabilityGrantAuditEvent,
} from "../src/services/capabilityGrantService";

const REVISION_A = `wb1:${"a".repeat(64)}`;
const REVISION_B = `wb1:${"b".repeat(64)}`;
const APPROVED_AT = "2026-07-23T12:34:56.000Z";
const REVOKED_AT = "2026-07-23T13:00:00.000Z";

function clone<T>(value: T): T {
  return structuredClone(value);
}

class MemoryGrantDb {
  private value: unknown;
  readonly writes: unknown[] = [];

  constructor(initialValue?: unknown) {
    this.value = clone(initialValue);
  }

  async getSetting(key: string): Promise<unknown> {
    expect(key).toBe(CAPABILITY_GRANTS_SETTING_KEY);
    return clone(this.value);
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    expect(key).toBe(CAPABILITY_GRANTS_SETTING_KEY);
    this.value = clone(value);
    this.writes.push(clone(value));
  }

  persistedValue(): unknown {
    return clone(this.value);
  }
}

class DelayedMemoryGrantDb extends MemoryGrantDb {
  override async getSetting(key: string): Promise<unknown> {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return super.getSetting(key);
  }

  override async setSetting(key: string, value: unknown): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return super.setSetting(key, value);
  }
}

class TransientReadFailureGrantDb extends MemoryGrantDb {
  private shouldFail = true;

  override async getSetting(key: string): Promise<unknown> {
    if (this.shouldFail) {
      this.shouldFail = false;
      throw new Error("Core DB read failed");
    }
    return super.getSetting(key);
  }
}

class RejectingWriteGrantDb extends MemoryGrantDb {
  override async setSetting(): Promise<void> {
    throw new Error("Core DB write failed");
  }
}

function validGrant(
  overrides: Partial<WorkflowCapabilityGrant> = {},
): WorkflowCapabilityGrant {
  return {
    schemaVersion: 1,
    id: "grant-existing",
    subjectType: "workflow",
    subjectId: "workflow-1",
    revisionHash: REVISION_A,
    capabilities: ["keyboard.input", "process.execute"],
    approvedAt: APPROVED_AT,
    source: "local-user",
    ...overrides,
  };
}

function serviceFor(
  db: MemoryGrantDb,
  options: {
    createId?: () => string;
    now?: () => string;
    onAuditEvent?: (event: CapabilityGrantAuditEvent) => void;
  } = {},
): CapabilityGrantService {
  return new CapabilityGrantService({
    getDb: () => db,
    createId: options.createId ?? (() => "grant-deterministic"),
    now: options.now ?? (() => APPROVED_AT),
    onAuditEvent: options.onAuditEvent,
  });
}

function expectMalformedRead(raw: unknown): Promise<{
  db: MemoryGrantDb;
  rejection: Promise<void>;
}> {
  const db = new MemoryGrantDb(raw);
  const rejection = expect(serviceFor(db).listGrants())
    .rejects.toMatchObject({
      name: "WorkflowGrantMalformedError",
      code: "WORKFLOW_GRANT_MALFORMED",
    })
    .then(() => undefined);
  return Promise.resolve({ db, rejection });
}

describe("CapabilityGrantService persistence", () => {
  it("removes grants only for exact stable subject IDs and avoids no-op writes", async () => {
    const retained = validGrant({
      id: "grant-retained",
      subjectId: "workflow-unrelated",
    });
    const removedWorkflow = validGrant({
      id: "grant-workflow",
      subjectId: "wb-acceptance-notepad-v1",
    });
    const removedButton = validGrant({
      id: "grant-button",
      subjectType: "button-actions",
      subjectId: "wb-acceptance-notepad-button-v1",
    });
    const db = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [retained, removedWorkflow, removedButton],
    });
    const service = serviceFor(db);

    await expect(
      service.removeGrantsForSubjects([
        "wb-acceptance-notepad-v1",
        "wb-acceptance-notepad-button-v1",
      ]),
    ).resolves.toBe(2);
    expect(db.persistedValue()).toEqual({
      schemaVersion: 1,
      grants: [retained],
    });
    expect(db.writes).toHaveLength(1);

    await expect(
      service.removeGrantsForSubjects(["missing-subject"]),
    ).resolves.toBe(0);
    expect(db.writes).toHaveLength(1);
  });

  it("keeps authorization fail-closed while a grant write is in flight", async () => {
    let releaseWrite: (() => void) | undefined;
    let markWriteStarted: (() => void) | undefined;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const writeRelease = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    class BlockingWriteGrantDb extends MemoryGrantDb {
      override async setSetting(key: string, value: unknown): Promise<void> {
        markWriteStarted?.();
        await writeRelease;
        return super.setSetting(key, value);
      }
    }
    const db = new BlockingWriteGrantDb();
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);

    try {
      const approval = serviceFor(db).approveGrant({
        subjectType: "workflow",
        subjectId: "workflow-in-flight",
        revisionHash: REVISION_A,
        capabilities: [],
      });
      await writeStarted;

      expect(isAuthorizationInputsMutationInProgress()).toBe(true);
      expect(notify).not.toHaveBeenCalled();
      expect(db.writes).toEqual([]);

      releaseWrite?.();
      await approval;

      expect(isAuthorizationInputsMutationInProgress()).toBe(false);
      expect(notify).toHaveBeenCalledOnce();
    } finally {
      releaseWrite?.();
      unsubscribe();
    }
  });

  it("notifies only after a new approval has been persisted", async () => {
    const db = new MemoryGrantDb();
    const observedWriteCounts: number[] = [];
    const unsubscribe = subscribeToAuthorizationInputChanges(() => {
      observedWriteCounts.push(db.writes.length);
    });

    try {
      await serviceFor(db).approveGrant({
        subjectType: "workflow",
        subjectId: "workflow-notification",
        revisionHash: REVISION_A,
        capabilities: ["keyboard.input"],
      });

      expect(observedWriteCounts).toEqual([1]);
    } finally {
      unsubscribe();
    }
  });

  it("does not notify for a duplicate approval or a failed approval write", async () => {
    const existing = validGrant();
    const duplicateDb = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [existing],
    });
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);

    try {
      await expect(
        serviceFor(duplicateDb).approveGrant({
          subjectType: existing.subjectType,
          subjectId: existing.subjectId,
          revisionHash: existing.revisionHash,
          capabilities: [...existing.capabilities],
        }),
      ).resolves.toEqual(existing);

      await expect(
        serviceFor(new RejectingWriteGrantDb()).approveGrant({
          subjectType: "workflow",
          subjectId: "workflow-write-failure",
          revisionHash: REVISION_B,
          capabilities: ["process.execute"],
        }),
      ).rejects.toThrow("Core DB write failed");

      expect(notify).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it.each([undefined, null, ""])(
    "treats missing setting value %p as an empty grant set",
    async (raw) => {
      const db = new MemoryGrantDb(raw);

      await expect(serviceFor(db).listGrants()).resolves.toEqual([]);
      expect(db.writes).toEqual([]);
    },
  );

  it("round-trips a deterministic grant with canonical capability ordering", async () => {
    const db = new MemoryGrantDb();
    const createId = vi.fn(() => "grant-fixed-id");
    const now = vi.fn(() => APPROVED_AT);
    const service = serviceFor(db, { createId, now });

    const approved = await service.approveGrant({
      subjectType: "workflow",
      subjectId: "workflow-1",
      revisionHash: REVISION_A,
      capabilities: ["process.execute", "keyboard.input"],
    });

    expect(approved).toEqual({
      schemaVersion: 1,
      id: "grant-fixed-id",
      subjectType: "workflow",
      subjectId: "workflow-1",
      revisionHash: REVISION_A,
      capabilities: ["keyboard.input", "process.execute"],
      approvedAt: APPROVED_AT,
      source: "local-user",
    });
    expect(createId).toHaveBeenCalledTimes(1);
    expect(now).toHaveBeenCalledTimes(1);
    await expect(
      service.findActiveGrant("workflow-1", REVISION_A),
    ).resolves.toEqual(approved);
    await expect(service.listGrants()).resolves.toEqual([approved]);
    expect(db.persistedValue()).toEqual({
      schemaVersion: 1,
      grants: [approved],
    });
    expect(Object.keys(approved).sort()).toEqual(
      [
        "approvedAt",
        "capabilities",
        "id",
        "revisionHash",
        "schemaVersion",
        "source",
        "subjectId",
        "subjectType",
      ].sort(),
    );
  });

  it("returns an existing exact active grant instead of persisting a duplicate", async () => {
    const existing = validGrant();
    const db = new MemoryGrantDb({ schemaVersion: 1, grants: [existing] });
    const service = serviceFor(db);

    await expect(
      service.approveGrant({
        subjectType: existing.subjectType,
        subjectId: existing.subjectId,
        revisionHash: existing.revisionHash,
        capabilities: [...existing.capabilities].reverse(),
      }),
    ).resolves.toEqual(existing);
    expect(db.writes).toEqual([]);
  });

  it("reads a valid JSON-string envelope without rewriting it", async () => {
    const grant = validGrant();
    const raw = JSON.stringify({ schemaVersion: 1, grants: [grant] });
    const db = new MemoryGrantDb(raw);

    await expect(serviceFor(db).listGrants()).resolves.toEqual([grant]);
    expect(db.persistedValue()).toBe(raw);
    expect(db.writes).toEqual([]);
  });

  it.each([
    {
      name: "malformed JSON",
      raw: "{not-json",
    },
    {
      name: "unknown envelope version",
      raw: { schemaVersion: 2, grants: [] },
    },
    {
      name: "unknown capability",
      raw: {
        schemaVersion: 1,
        grants: [
          {
            ...validGrant(),
            capabilities: ["keyboard.input", "device.teleport"],
          },
        ],
      },
    },
    {
      name: "duplicate capability",
      raw: {
        schemaVersion: 1,
        grants: [
          {
            ...validGrant(),
            capabilities: ["keyboard.input", "keyboard.input"],
          },
        ],
      },
    },
    {
      name: "non-canonical capability order",
      raw: {
        schemaVersion: 1,
        grants: [
          {
            ...validGrant(),
            capabilities: ["process.execute", "keyboard.input"],
          },
        ],
      },
    },
  ])("rejects $name without silently replacing storage", async ({ raw }) => {
    const { db, rejection } = await expectMalformedRead(raw);

    await rejection;
    expect(db.writes).toEqual([]);
    expect(db.persistedValue()).toEqual(raw);
  });

  it.each([
    {
      name: "unknown",
      capabilities: ["device.teleport"] as unknown as Capability[],
    },
    {
      name: "duplicate",
      capabilities: ["keyboard.input", "keyboard.input"] as Capability[],
    },
  ])(
    "rejects $name capabilities at approval time",
    async ({ capabilities }) => {
      const db = new MemoryGrantDb();

      await expect(
        serviceFor(db).approveGrant({
          subjectType: "workflow",
          subjectId: "workflow-1",
          revisionHash: REVISION_A,
          capabilities,
        }),
      ).rejects.toMatchObject({
        name: "WorkflowGrantMalformedError",
        code: "WORKFLOW_GRANT_MALFORMED",
      });
      expect(db.writes).toEqual([]);
    },
  );

  it("marks a grant revoked and excludes it from active lookup", async () => {
    const approved = validGrant();
    const db = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [approved],
    });
    const service = serviceFor(db, { now: () => REVOKED_AT });

    await expect(service.revokeGrant(approved.id)).resolves.toBe(true);
    await expect(
      service.findActiveGrant(approved.subjectId, approved.revisionHash),
    ).resolves.toBeNull();
    await expect(service.listGrants()).resolves.toEqual([
      { ...approved, revokedAt: REVOKED_AT },
    ]);
    await expect(service.revokeGrant(approved.id)).resolves.toBe(false);
    await expect(service.revokeGrant("missing-grant")).resolves.toBe(false);
    expect(db.writes).toHaveLength(1);
  });

  it("notifies only for a successfully persisted revocation", async () => {
    const approved = validGrant();
    const db = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [approved],
    });
    const observedWriteCounts: number[] = [];
    const unsubscribe = subscribeToAuthorizationInputChanges(() => {
      observedWriteCounts.push(db.writes.length);
    });

    try {
      const service = serviceFor(db, { now: () => REVOKED_AT });
      await expect(service.revokeGrant(approved.id)).resolves.toBe(true);
      await expect(service.revokeGrant(approved.id)).resolves.toBe(false);
      await expect(service.revokeGrant("missing-grant")).resolves.toBe(false);

      expect(observedWriteCounts).toEqual([1]);
    } finally {
      unsubscribe();
    }
  });

  it("does not notify when a revocation write fails", async () => {
    const approved = validGrant();
    const db = new RejectingWriteGrantDb({
      schemaVersion: 1,
      grants: [approved],
    });
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);

    try {
      await expect(
        serviceFor(db, { now: () => REVOKED_AT }).revokeGrant(approved.id),
      ).rejects.toThrow("Core DB write failed");
      expect(notify).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("emits metadata-only approval, revocation, malformed, and caller audit events", async () => {
    const audit = vi.fn<(event: CapabilityGrantAuditEvent) => void>();
    const db = new MemoryGrantDb();
    const service = serviceFor(db, {
      createId: () => "grant-audited",
      now: () => APPROVED_AT,
      onAuditEvent: audit,
    });

    const approved = await service.approveGrant({
      subjectType: "workflow",
      subjectId: "workflow-audited",
      revisionHash: REVISION_A,
      capabilities: ["keyboard.input"],
    });
    service.recordAuditEvent({
      event: "denied",
      subjectId: approved.subjectId,
      revisionHash: approved.revisionHash,
      code: "WORKFLOW_APPROVAL_REQUIRED",
    });
    await service.revokeGrant(approved.id);

    const malformedAudit = vi.fn<(event: CapabilityGrantAuditEvent) => void>();
    await expect(
      serviceFor(new MemoryGrantDb("{bad-json"), {
        onAuditEvent: malformedAudit,
      }).listGrants(),
    ).rejects.toMatchObject({ code: "WORKFLOW_GRANT_MALFORMED" });

    expect(audit.mock.calls.map(([event]) => event)).toEqual([
      {
        event: "approved",
        grantId: approved.id,
        subjectId: approved.subjectId,
        revisionHash: approved.revisionHash,
      },
      {
        event: "denied",
        subjectId: approved.subjectId,
        revisionHash: approved.revisionHash,
        code: "WORKFLOW_APPROVAL_REQUIRED",
      },
      {
        event: "revoked",
        grantId: approved.id,
        subjectId: approved.subjectId,
        revisionHash: approved.revisionHash,
      },
    ]);
    expect(malformedAudit).toHaveBeenCalledOnce();
    expect(malformedAudit).toHaveBeenCalledWith({
      event: "malformed_storage",
    });
  });

  it("serializes concurrent local mutations without losing either grant", async () => {
    const db = new DelayedMemoryGrantDb();
    let id = 0;
    const service = serviceFor(db, {
      createId: () => `grant-${++id}`,
    });

    const [first, second] = await Promise.all([
      service.approveGrant({
        subjectType: "workflow",
        subjectId: "workflow-a",
        revisionHash: REVISION_A,
        capabilities: ["keyboard.input"],
      }),
      service.approveGrant({
        subjectType: "workflow",
        subjectId: "workflow-b",
        revisionHash: REVISION_B,
        capabilities: ["process.execute"],
      }),
    ]);

    await expect(service.listGrants()).resolves.toEqual([first, second]);
    expect(db.writes).toHaveLength(2);
    expect(db.writes).toEqual([
      { schemaVersion: 1, grants: [first] },
      { schemaVersion: 1, grants: [first, second] },
    ]);
  });

  it("persists grants across service instances and a module reload", async () => {
    const db = new MemoryGrantDb();
    const firstService = serviceFor(db);
    const approved = await firstService.approveGrant({
      subjectType: "button-actions",
      subjectId: "button-1",
      revisionHash: REVISION_A,
      capabilities: ["clipboard.write"],
    });

    const secondService = serviceFor(db);
    await expect(secondService.listGrants()).resolves.toEqual([approved]);

    vi.resetModules();
    const reloadedModule =
      await import("../src/services/capabilityGrantService");
    const reloadedService = new reloadedModule.CapabilityGrantService({
      getDb: () => db,
      createId: () => "unused",
      now: () => APPROVED_AT,
    });
    await expect(reloadedService.listGrants()).resolves.toEqual([approved]);
  });
});

describe("CapabilityGrantService explicit repair", () => {
  it("notifies only after destructive pruning has been persisted", async () => {
    const retained = validGrant();
    const invalid = {
      ...validGrant({ id: "grant-invalid-notification" }),
      capabilities: ["device.teleport"],
    };
    const db = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [retained, invalid],
    });
    const observedWriteCounts: number[] = [];
    const unsubscribe = subscribeToAuthorizationInputChanges(() => {
      observedWriteCounts.push(db.writes.length);
    });

    try {
      await expect(serviceFor(db).pruneInvalidGrants()).resolves.toBe(1);
      expect(observedWriteCounts).toEqual([1]);
    } finally {
      unsubscribe();
    }
  });

  it("does not notify for no-op pruning or a failed pruning write", async () => {
    const retained = validGrant();
    const validDb = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [retained],
    });
    const failedDb = new RejectingWriteGrantDb("{bad-json");
    const notify = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(notify);

    try {
      await expect(serviceFor(validDb).pruneInvalidGrants()).resolves.toBe(0);
      await expect(serviceFor(failedDb).pruneInvalidGrants()).rejects.toThrow(
        "Core DB write failed",
      );
      expect(notify).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("leaves a missing setting untouched during explicit pruning", async () => {
    const db = new MemoryGrantDb(null);

    await expect(serviceFor(db).pruneInvalidGrants()).resolves.toBe(0);
    expect(db.writes).toEqual([]);
  });

  it("propagates a Core DB read failure without replacing approvals", async () => {
    const retained = validGrant();
    const db = new TransientReadFailureGrantDb({
      schemaVersion: 1,
      grants: [retained],
    });
    const audit = vi.fn<(event: CapabilityGrantAuditEvent) => void>();
    const service = serviceFor(db, { onAuditEvent: audit });

    await expect(service.pruneInvalidGrants()).rejects.toThrow(
      "Core DB read failed",
    );
    expect(db.writes).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
    await expect(service.pruneInvalidGrants()).resolves.toBe(0);
    await expect(service.listGrants()).resolves.toEqual([retained]);
  });

  it("repairs an otherwise-valid envelope with extra top-level fields", async () => {
    const retained = validGrant();
    const db = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [retained],
      obsoleteMetadata: { migratedFrom: "prototype" },
    });
    const audit = vi.fn<(event: CapabilityGrantAuditEvent) => void>();
    const service = serviceFor(db, { onAuditEvent: audit });

    await expect(service.listGrants()).rejects.toMatchObject({
      code: "WORKFLOW_GRANT_MALFORMED",
    });
    expect(db.writes).toEqual([]);

    await expect(service.pruneInvalidGrants()).resolves.toBe(1);
    expect(db.persistedValue()).toEqual({
      schemaVersion: 1,
      grants: [retained],
    });
    expect(audit).toHaveBeenLastCalledWith({ event: "pruned", count: 1 });
  });

  it("repairs a structurally invalid envelope only after explicit pruning", async () => {
    const db = new MemoryGrantDb({ schemaVersion: 2, grants: [] });
    const audit = vi.fn<(event: CapabilityGrantAuditEvent) => void>();

    await expect(
      serviceFor(db, { onAuditEvent: audit }).pruneInvalidGrants(),
    ).resolves.toBe(1);
    expect(db.persistedValue()).toEqual({ schemaVersion: 1, grants: [] });
    expect(audit).toHaveBeenCalledWith({ event: "pruned", count: 1 });
  });

  it("does not repair malformed JSON during a normal read", async () => {
    const db = new MemoryGrantDb("{bad-json");
    const service = serviceFor(db);

    await expect(service.listGrants()).rejects.toMatchObject({
      code: "WORKFLOW_GRANT_MALFORMED",
    });
    expect(db.writes).toEqual([]);
  });

  it("repairs malformed JSON only after explicit pruning", async () => {
    const db = new MemoryGrantDb("{bad-json");
    const service = serviceFor(db);

    await expect(service.pruneInvalidGrants()).resolves.toBe(1);
    await expect(service.listGrants()).resolves.toEqual([]);
    expect(db.writes).toEqual([{ schemaVersion: 1, grants: [] }]);
  });

  it("prunes invalid records while preserving valid grants", async () => {
    const retained = validGrant();
    const invalid = {
      ...validGrant({ id: "grant-invalid" }),
      capabilities: ["device.teleport"],
    };
    const db = new MemoryGrantDb({
      schemaVersion: 1,
      grants: [retained, invalid],
    });
    const service = serviceFor(db);

    await expect(service.pruneInvalidGrants()).resolves.toBe(1);
    await expect(service.listGrants()).resolves.toEqual([retained]);
    expect(db.persistedValue()).toEqual({
      schemaVersion: 1,
      grants: [retained],
    });
  });

  it("does not rewrite already-valid storage during pruning", async () => {
    const grant = validGrant();
    const db = new MemoryGrantDb({ schemaVersion: 1, grants: [grant] });

    await expect(serviceFor(db).pruneInvalidGrants()).resolves.toBe(0);
    expect(db.writes).toEqual([]);
  });
});

describe("CapabilityGrantService default providers", () => {
  it("uses the Core DB, id, clock, singleton, and default audit providers", async () => {
    const db = new MemoryGrantDb();
    const randomUUID = vi.fn(() => "grant-from-web-crypto");
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubGlobal("crypto", { randomUUID });
    vi.doMock("../src/lib/platform-core", () => ({
      getCoreDb: () => db,
    }));
    vi.resetModules();

    try {
      const module = await import("../src/services/capabilityGrantService");
      const defaultOptionsService = new module.CapabilityGrantService();
      const approved = await defaultOptionsService.approveGrant({
        subjectType: "button-actions",
        subjectId: "button-defaults",
        revisionHash: REVISION_A,
        capabilities: [],
      });

      expect(approved.id).toBe("grant-from-web-crypto");
      expect(approved.approvedAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      expect(randomUUID).toHaveBeenCalledOnce();

      const singleton = module.getCapabilityGrantService();
      expect(module.getCapabilityGrantService()).toBe(singleton);
      singleton.recordAuditEvent({
        event: "stale",
        subjectId: "workflow-stale",
        revisionHash: REVISION_B,
      });
      expect(consoleInfo).toHaveBeenCalledWith("Workflow grant audit", {
        event: "stale",
        subjectId: "workflow-stale",
        revisionHash: REVISION_B,
      });
    } finally {
      consoleInfo.mockRestore();
      vi.unstubAllGlobals();
      vi.doUnmock("../src/lib/platform-core");
      vi.resetModules();
    }
  });

  it("falls back to a local grant id when randomUUID is unavailable", async () => {
    const db = new MemoryGrantDb();
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(1234567890);
    const random = vi.spyOn(Math, "random").mockReturnValue(0.25);
    vi.stubGlobal("crypto", {});
    vi.doMock("../src/lib/platform-core", () => ({
      getCoreDb: () => db,
    }));
    vi.resetModules();

    try {
      const module = await import("../src/services/capabilityGrantService");
      const approved = await new module.CapabilityGrantService().approveGrant({
        subjectType: "workflow",
        subjectId: "workflow-fallback-id",
        revisionHash: REVISION_B,
        capabilities: [],
      });

      expect(approved.id).toMatch(/^grant_1234567890_[a-z0-9]+$/);
    } finally {
      dateNow.mockRestore();
      random.mockRestore();
      vi.unstubAllGlobals();
      vi.doUnmock("../src/lib/platform-core");
      vi.resetModules();
    }
  });
});
