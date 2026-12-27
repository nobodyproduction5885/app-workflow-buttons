import type { OpMetadata } from "./op-metadata";
import { OP_METADATA } from "./op-metadata";

/**
 * Versioned op catalog contract.
 *
 * This value is intended to be referenced by the Hub/Orchestrator and by
 * external integrations to detect breaking changes.
 */
export const WORKFLOW_OP_CATALOG_VERSION = "2025-12-24" as const;

export type WorkflowOpCatalog = {
    version: typeof WORKFLOW_OP_CATALOG_VERSION;
    ops: OpMetadata[];
};

export const WORKFLOW_OP_CATALOG: WorkflowOpCatalog = {
    version: WORKFLOW_OP_CATALOG_VERSION,
    ops: OP_METADATA,
};
