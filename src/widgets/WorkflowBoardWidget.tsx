/**
 * WorkflowBoardWidget - Visual workflow management board
 *
 * Shows a list of workflows with their status and allows basic operations.
 */

import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { WorkflowService } from "../services/workflowService";
import type { Workflow, WorkflowExecutionContext } from "../types/workflow";
import { getRecentWorkflowExecutions } from "../lib/job-monitor-bridge";

export interface WorkflowBoardWidgetProps {
  projectTagId?: number | null;
}

export function WorkflowBoardWidget({
  projectTagId,
}: WorkflowBoardWidgetProps): React.JSX.Element {
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [latestRuns, setLatestRuns] = useState<
    Record<string, WorkflowExecutionContext>
  >({});

  useEffect(() => {
    let active = true;
    void (async () => {
      const projectTagIdValue =
        projectTagId != null ? String(projectTagId) : undefined;
      const [allWorkflows, executions] = await Promise.all([
        WorkflowService.getWorkflows(),
        getRecentWorkflowExecutions({
          projectTagId: projectTagIdValue,
          limit: 50,
        }),
      ]);
      if (!active) return;

      const byWorkflow = executions.reduce<
        Record<string, WorkflowExecutionContext>
      >((acc, exec) => {
        const existing = acc[exec.workflowId];
        const currentTs = new Date(exec.startedAt).getTime();
        const existingTs = existing
          ? new Date(existing.startedAt).getTime()
          : -Infinity;
        if (!existing || currentTs > existingTs) {
          acc[exec.workflowId] = exec;
        }
        return acc;
      }, {});

      setWorkflows(allWorkflows);
      setLatestRuns(byWorkflow);
    })();
    return () => {
      active = false;
    };
  }, [projectTagId]);

  const handleWorkflowClick = (workflow: Workflow) => {
    navigate(`/workflows?workflowId=${encodeURIComponent(workflow.id)}`);
  };

  const formatStatus = (execution?: WorkflowExecutionContext) => {
    if (!execution) return { label: "Not run", className: "wb-status-idle" };
    switch (execution.status) {
      case "running":
        return { label: "Running", className: "wb-status-active" };
      case "completed":
        return { label: "Completed", className: "wb-status-success" };
      case "failed":
        return { label: "Failed", className: "wb-status-error" };
      case "cancelled":
        return { label: "Cancelled", className: "wb-status-cancelled" };
      case "timed_out":
        return { label: "Timed out", className: "wb-status-error" };
      default:
        return { label: "Unknown", className: "wb-status-idle" };
    }
  };

  const formatTimeAgo = (timestamp?: string) => {
    if (!timestamp) return "Never";
    const date = new Date(timestamp);
    const diffMs = Date.now() - date.getTime();
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  };

  return (
    <div className="wb-board">
      <h3>Workflow Board</h3>
      <div className="wb-workflow-list">
        {workflows.length === 0 ? (
          <div className="wb-empty-state">
            <div className="wb-empty-icon">📋</div>
            <div className="wb-empty-text">No workflows yet</div>
            <div className="wb-empty-subtext">
              Create your first workflow to get started
            </div>
          </div>
        ) : (
          workflows.map((workflow) => {
            const latest = latestRuns[workflow.id];
            const status = formatStatus(latest);
            return (
              <div
                key={workflow.id}
                className="wb-workflow-item"
                onClick={() => handleWorkflowClick(workflow)}
              >
                <div className="wb-workflow-header">
                  <div className="wb-workflow-name">{workflow.name}</div>
                  <div className="wb-workflow-status">
                    <span
                      className={`wb-status-dot ${status.className}`}
                    ></span>
                    {status.label}
                  </div>
                </div>
                <div className="wb-workflow-meta">
                  <span className="wb-meta-item">
                    {workflow.ops.length} ops
                  </span>
                  <span className="wb-meta-item">
                    {workflow.variables.length} vars
                  </span>
                  <span className="wb-meta-item">
                    Last run: {formatTimeAgo(latest?.startedAt)}
                  </span>
                </div>
                <div className="wb-workflow-description">
                  {workflow.description || "No description"}
                </div>
              </div>
            );
          })
        )}
      </div>
      <style>{`
                .wb-board {
                    width: 100%;
                }
                .wb-board h3 {
                    margin: 0 0 12px 0;
                    font-size: 14px;
                    font-weight: 600;
                    color: var(--nw-text-primary, #fff);
                }
                .wb-workflow-list {
                    display: flex;
                    flex-direction: column;
                    gap: 8px;
                }
                .wb-workflow-item {
                    padding: 12px;
                    border: 1px solid var(--nw-border, #333);
                    border-radius: 6px;
                    background: var(--nw-bg-tertiary, #252525);
                    cursor: pointer;
                    transition: all 0.2s ease;
                }
                .wb-workflow-item:hover {
                    border-color: var(--nw-accent, #007acc);
                    background: var(--nw-bg-secondary, #1a1a1a);
                }
                .wb-workflow-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-bottom: 6px;
                }
                .wb-workflow-name {
                    font-weight: 500;
                    color: var(--nw-text-primary, #fff);
                }
                .wb-workflow-status {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    font-size: 11px;
                    color: var(--nw-text-muted, #888);
                }
                .wb-status-dot {
                    width: 6px;
                    height: 6px;
                    border-radius: 50%;
                }
                .wb-status-active {
                    background: var(--nw-success, #28a745);
                }
                .wb-status-success {
                    background: var(--nw-success, #28a745);
                }
                .wb-status-error {
                    background: var(--nw-danger, #c0392b);
                }
                .wb-status-cancelled {
                    background: var(--nw-warning, #f39c12);
                }
                .wb-status-idle {
                    background: var(--nw-border, #555);
                }
                .wb-workflow-meta {
                    display: flex;
                    gap: 12px;
                    margin-bottom: 6px;
                    font-size: 11px;
                    color: var(--nw-text-muted, #888);
                }
                .wb-meta-item {
                    background: var(--nw-bg-secondary, #1a1a1a);
                    padding: 2px 6px;
                    border-radius: 3px;
                }
                .wb-workflow-description {
                    font-size: 12px;
                    color: var(--nw-text-muted, #888);
                    line-height: 1.4;
                }
                .wb-empty-state {
                    text-align: center;
                    padding: 24px;
                    color: var(--nw-text-muted, #888);
                }
                .wb-empty-icon {
                    font-size: 24px;
                    margin-bottom: 8px;
                }
                .wb-empty-text {
                    font-size: 14px;
                    font-weight: 500;
                    margin-bottom: 4px;
                }
                .wb-empty-subtext {
                    font-size: 12px;
                }
            `}</style>
    </div>
  );
}
