import { useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { getExecutionCoordinator } from "../services/executionCoordinator";
import { CapabilityApprovalDialog } from "./CapabilityApprovalDialog";
import "../pages/ButtonListPage.css";

export function useSavedExecution() {
  const coordinator = getExecutionCoordinator();
  const snapshot = useSyncExternalStore(coordinator.subscribe, coordinator.getSnapshot, coordinator.getSnapshot);
  return { coordinator, snapshot };
}

export function SavedExecutionFeedback() {
  const { coordinator, snapshot } = useSavedExecution();
  return <>
    {snapshot.status ? <div role={snapshot.status.tone === "error" ? "alert" : "status"} className={`button-status button-status--${snapshot.status.tone}`}>
      {snapshot.status.message}{" "}
      {snapshot.status.executionId ? <Link to={`/history?executionId=${encodeURIComponent(snapshot.status.executionId)}`}>Inspect run</Link> : null}
    </div> : null}
    {snapshot.pending ? <CapabilityApprovalDialog snapshot={snapshot.pending.snapshot}
      timeoutMs={snapshot.pending.timeoutMs} busy={snapshot.approvalBusy} error={snapshot.approvalError}
      onApprove={() => { void coordinator.approveAndRun(); }} onCancel={coordinator.cancelApproval} /> : null}
  </>;
}
