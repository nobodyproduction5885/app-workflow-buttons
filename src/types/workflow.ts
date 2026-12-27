import type {
  Button,
  ButtonCollection,
  ButtonContext,
  ButtonTrigger,
  ButtonAction,
  QuickPhrase,
} from "../lib/core";
import type { Workflow as CoreWorkflow } from "../lib/core/workflow";
import type { Capability } from "../lib/engine/capabilities";

// Unified workflow model — reuse the core op/variable graph
export type Workflow = CoreWorkflow & {
  createdAt?: string;
  updatedAt?: string;
};

export type {
  Button,
  ButtonCollection,
  ButtonContext,
  ButtonTrigger,
  ButtonAction,
  QuickPhrase,
};

export type WorkflowExecutionStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "interrupted"
  | "unverified";

export interface WorkflowExecutionContext {
  workflowId: string;
  instanceId: string;
  variables: Map<string, unknown>;
  currentOpId?: string;
  startedAt: string;
  finishedAt?: string;
  status: WorkflowExecutionStatus;
  errorMessage?: string;
  revisionHash?: string;
  grantId?: string;
  requiredCapabilities?: Capability[];
  /** Immutable bounded wall-clock budget selected for this execution. */
  timeoutMs?: number;
  /** A persisted request; the runner owns the later terminal transition. */
  cancellationRequestedAt?: string;
}
