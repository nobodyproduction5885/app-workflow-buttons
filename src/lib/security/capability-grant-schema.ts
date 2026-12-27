import { z } from "zod";
import {
  CAPABILITIES,
  canonicalizeCapabilities,
  type Capability,
} from "../engine/capabilities";

const CapabilitySchema = z.enum(CAPABILITIES);

const CanonicalCapabilitiesSchema = z
  .array(CapabilitySchema)
  .superRefine((capabilities, ctx) => {
    if (new Set(capabilities).size !== capabilities.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Capability grants cannot contain duplicates",
      });
      return;
    }
    const canonical = canonicalizeCapabilities(capabilities);
    if (canonical.some((capability, index) => capability !== capabilities[index])) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Capabilities are not in canonical order",
      });
    }
  });

export const WorkflowCapabilityGrantSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().min(1),
    subjectType: z.enum(["workflow", "button-actions"]),
    subjectId: z.string().min(1),
    revisionHash: z.string().regex(/^wb1:[0-9a-f]{64}$/),
    capabilities: CanonicalCapabilitiesSchema,
    approvedAt: z.string().datetime(),
    source: z.literal("local-user"),
    revokedAt: z.string().datetime().optional(),
  })
  .strict();

export const PersistedGrantEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    grants: z.array(WorkflowCapabilityGrantSchema),
  })
  .strict();

export type WorkflowCapabilityGrant = z.infer<
  typeof WorkflowCapabilityGrantSchema
>;
export type PersistedGrantEnvelope = z.infer<
  typeof PersistedGrantEnvelopeSchema
>;

export interface ApproveCapabilityGrantInput {
  subjectType: WorkflowCapabilityGrant["subjectType"];
  subjectId: string;
  revisionHash: string;
  capabilities: Capability[];
}

export class WorkflowGrantMalformedError extends Error {
  readonly code = "WORKFLOW_GRANT_MALFORMED" as const;

  constructor(
    message = "Stored workflow approvals are malformed or use an unknown version",
    readonly diagnostic = "Stored approvals are unavailable until repaired.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WorkflowGrantMalformedError";
  }
}
