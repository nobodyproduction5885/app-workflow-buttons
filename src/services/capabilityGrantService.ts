import { getCoreDb } from "../lib/platform-core";
import {
  CAPABILITIES,
  canonicalizeCapabilities,
  type Capability,
} from "../lib/engine/capabilities";
import {
  PersistedGrantEnvelopeSchema,
  WorkflowCapabilityGrantSchema,
  WorkflowGrantMalformedError,
  type ApproveCapabilityGrantInput,
  type PersistedGrantEnvelope,
  type WorkflowCapabilityGrant,
} from "../lib/security/capability-grant-schema";
import {
  beginAuthorizationInputsMutation,
  notifyAuthorizationInputsChanged,
} from "../lib/security/authorization-change-events";

export const CAPABILITY_GRANTS_SETTING_KEY =
  "workflow-buttons:v1:capability-grants";

export interface CapabilityGrantAuditEvent {
  event:
    | "approved"
    | "denied"
    | "stale"
    | "revoked"
    | "malformed_storage"
    | "pruned";
  grantId?: string;
  subjectId?: string;
  revisionHash?: string;
  count?: number;
  code?: string;
}

export interface ICapabilityGrantService {
  listGrants(): Promise<WorkflowCapabilityGrant[]>;
  findActiveGrant(
    subjectId: string,
    revisionHash: string,
  ): Promise<WorkflowCapabilityGrant | null>;
  approveGrant(
    input: ApproveCapabilityGrantInput,
  ): Promise<WorkflowCapabilityGrant>;
  revokeGrant(grantId: string): Promise<boolean>;
  pruneInvalidGrants(): Promise<number>;
  removeGrantsForSubjects?(subjectIds: readonly string[]): Promise<number>;
  recordAuditEvent?(event: CapabilityGrantAuditEvent): void;
}

interface GrantDb {
  getSetting(key: string): Promise<unknown>;
  setSetting(key: string, value: unknown): Promise<unknown>;
}

export interface CapabilityGrantServiceOptions {
  getDb?: () => GrantDb;
  createId?: () => string;
  now?: () => string;
  onAuditEvent?: (event: CapabilityGrantAuditEvent) => void;
}

function emptyEnvelope(): PersistedGrantEnvelope {
  return { schemaVersion: 1, grants: [] };
}

function validateRequestedCapabilities(values: Capability[]): Capability[] {
  const known = new Set<string>(CAPABILITIES);
  if (
    values.some((value) => !known.has(value)) ||
    new Set(values).size !== values.length
  ) {
    throw new WorkflowGrantMalformedError(
      "Approval capabilities must be known and unique",
    );
  }
  return canonicalizeCapabilities(values);
}

export class CapabilityGrantService implements ICapabilityGrantService {
  private mutationTail: Promise<void> = Promise.resolve();
  private readonly getDb: () => GrantDb;
  private readonly createId: () => string;
  private readonly now: () => string;
  private readonly onAuditEvent?: (event: CapabilityGrantAuditEvent) => void;

  constructor(options: CapabilityGrantServiceOptions = {}) {
    this.getDb = options.getDb ?? (() => getCoreDb() as GrantDb);
    this.createId =
      options.createId ??
      (() =>
        globalThis.crypto?.randomUUID?.() ??
        `grant_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
    this.now = options.now ?? (() => new Date().toISOString());
    this.onAuditEvent = options.onAuditEvent;
  }

  async listGrants(): Promise<WorkflowCapabilityGrant[]> {
    const envelope = await this.readStrict();
    return envelope.grants.map((grant) => ({
      ...grant,
      capabilities: [...grant.capabilities],
    }));
  }

  async findActiveGrant(
    subjectId: string,
    revisionHash: string,
  ): Promise<WorkflowCapabilityGrant | null> {
    const grants = await this.listGrants();
    return (
      grants.find(
        (grant) =>
          grant.subjectId === subjectId &&
          grant.revisionHash === revisionHash &&
          !grant.revokedAt,
      ) ?? null
    );
  }

  async approveGrant(
    input: ApproveCapabilityGrantInput,
  ): Promise<WorkflowCapabilityGrant> {
    return this.enqueueMutation(async () => {
      const capabilities = validateRequestedCapabilities(input.capabilities);
      const candidate = WorkflowCapabilityGrantSchema.parse({
        schemaVersion: 1,
        id: this.createId(),
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        revisionHash: input.revisionHash,
        capabilities,
        approvedAt: this.now(),
        source: "local-user",
      });
      const envelope = await this.readStrict();
      const existing = envelope.grants.find(
        (grant) =>
          !grant.revokedAt &&
          grant.subjectType === candidate.subjectType &&
          grant.subjectId === candidate.subjectId &&
          grant.revisionHash === candidate.revisionHash &&
          grant.capabilities.length === candidate.capabilities.length &&
          grant.capabilities.every(
            (capability, index) => capability === candidate.capabilities[index],
          ),
      );
      if (existing) return existing;

      envelope.grants.push(candidate);
      await this.write(envelope);
      this.onAuditEvent?.({
        event: "approved",
        grantId: candidate.id,
        subjectId: candidate.subjectId,
        revisionHash: candidate.revisionHash,
      });
      return candidate;
    });
  }

  async revokeGrant(grantId: string): Promise<boolean> {
    return this.enqueueMutation(async () => {
      const envelope = await this.readStrict();
      const grant = envelope.grants.find(
        (candidate) => candidate.id === grantId && !candidate.revokedAt,
      );
      if (!grant) return false;
      grant.revokedAt = this.now();
      await this.write(envelope);
      this.onAuditEvent?.({
        event: "revoked",
        grantId,
        subjectId: grant.subjectId,
        revisionHash: grant.revisionHash,
      });
      return true;
    });
  }

  async pruneInvalidGrants(): Promise<number> {
    return this.enqueueMutation(async () => {
      // A failed read is not evidence that persisted approvals are malformed.
      // Let transient Core DB failures propagate so callers can retry without
      // replacing approvals that may still be intact.
      const raw = await this.getDb().getSetting(CAPABILITY_GRANTS_SETTING_KEY);
      if (raw === null || raw === undefined || raw === "") return 0;

      let parsed: unknown;
      try {
        parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch {
        await this.write(emptyEnvelope());
        this.onAuditEvent?.({ event: "pruned", count: 1 });
        return 1;
      }

      if (
        !parsed ||
        typeof parsed !== "object" ||
        (parsed as { schemaVersion?: unknown }).schemaVersion !== 1 ||
        !Array.isArray((parsed as { grants?: unknown }).grants)
      ) {
        await this.write(emptyEnvelope());
        this.onAuditEvent?.({ event: "pruned", count: 1 });
        return 1;
      }

      const parsedEnvelope = parsed as Record<string, unknown> & {
        grants: unknown[];
      };
      const extraTopLevelFieldCount = Object.keys(parsedEnvelope).filter(
        (key) => key !== "schemaVersion" && key !== "grants",
      ).length;
      const values = parsedEnvelope.grants;
      const grants = values.flatMap((value) => {
        const result = WorkflowCapabilityGrantSchema.safeParse(value);
        return result.success ? [result.data] : [];
      });
      const count = values.length - grants.length + extraTopLevelFieldCount;
      if (count > 0) {
        await this.write({ schemaVersion: 1, grants });
        this.onAuditEvent?.({ event: "pruned", count });
      }
      return count;
    });
  }

  async removeGrantsForSubjects(subjectIds: readonly string[]): Promise<number> {
    const exactIds = new Set(subjectIds);
    return this.enqueueMutation(async () => {
      const envelope = await this.readStrict();
      const grants = envelope.grants.filter(
        (grant) => !exactIds.has(grant.subjectId),
      );
      const removed = envelope.grants.length - grants.length;
      if (removed > 0) {
        await this.write({ schemaVersion: 1, grants });
      }
      return removed;
    });
  }

  recordAuditEvent(event: CapabilityGrantAuditEvent): void {
    this.onAuditEvent?.(event);
  }

  private async readStrict(): Promise<PersistedGrantEnvelope> {
    try {
      const raw = await this.getDb().getSetting(CAPABILITY_GRANTS_SETTING_KEY);
      if (raw === null || raw === undefined || raw === "") {
        return emptyEnvelope();
      }
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      return PersistedGrantEnvelopeSchema.parse(parsed);
    } catch (error) {
      this.onAuditEvent?.({ event: "malformed_storage" });
      throw new WorkflowGrantMalformedError(undefined, undefined, {
        cause: error,
      });
    }
  }

  private async write(envelope: PersistedGrantEnvelope): Promise<void> {
    const parsed = PersistedGrantEnvelopeSchema.parse(envelope);
    const finishAuthorizationMutation = beginAuthorizationInputsMutation();
    try {
      await this.getDb().setSetting(CAPABILITY_GRANTS_SETTING_KEY, parsed);
    } catch (error) {
      finishAuthorizationMutation();
      throw error;
    }
    finishAuthorizationMutation();
    notifyAuthorizationInputsChanged();
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(operation, operation);
    this.mutationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

let defaultService: CapabilityGrantService | undefined;

export function getCapabilityGrantService(): CapabilityGrantService {
  defaultService ??= new CapabilityGrantService({
    onAuditEvent: (event) => {
      console.info("Workflow grant audit", event);
    },
  });
  return defaultService;
}
