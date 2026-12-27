/**
 * RecentExecutionsWidget - List of recent workflow executions
 *
 * Shows a list of recently executed workflows with their status and timing.
 */

import React, { useEffect, useState, useSyncExternalStore } from "react";
import { WorkflowService } from "../services/workflowService";
import type { WorkflowExecutionContext } from "../types/workflow";
import { getRecentWorkflowExecutions } from "../lib/job-monitor-bridge";
import {
  getActiveExecutionsSnapshot,
  subscribeToActiveExecutions,
} from "../lib/engine";

export interface RecentExecutionsWidgetProps {
  projectTagId?: number | null;
  limit?: number;
}

export function RecentExecutionsWidget({
  projectTagId,
  limit = 5,
}: RecentExecutionsWidgetProps): React.JSX.Element {
  const [executions, setExecutions] = useState<WorkflowExecutionContext[]>([]);
  const [workflowNames, setWorkflowNames] = useState<Record<string, string>>(
    {},
  );
  // The active registry carries no persisted payloads or native tokens. It is
  // used only to refresh this existing persisted run-history surface when a
  // live execution begins or ends.
  const activeExecutions = useSyncExternalStore(
    subscribeToActiveExecutions,
    getActiveExecutionsSnapshot,
    getActiveExecutionsSnapshot,
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      const projectTagIdValue =
        projectTagId != null ? String(projectTagId) : undefined;
      const [jobExecutions, storedExecutions] = await Promise.all([
        getRecentWorkflowExecutions({
          projectTagId: projectTagIdValue,
          limit: limit * 2,
        }),
        WorkflowService.getExecutions(),
      ]);

      if (!active) return;

      const source = jobExecutions.length ? jobExecutions : storedExecutions;
      const recent = source
        .sort(
          (a, b) =>
            new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
        )
        .slice(0, limit);
      setExecutions(recent);
    })();
    return () => {
      active = false;
    };
  }, [activeExecutions, limit, projectTagId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const all = await WorkflowService.getWorkflows();
      if (!active) return;
      const map = Object.fromEntries(all.map((wf) => [wf.id, wf.name]));
      setWorkflowNames(map);
    })();
    return () => {
      active = false;
    };
  }, []);

  const getStatusIcon = (status: string): string => {
    switch (status) {
      case "running":
        return "⏳";
      case "completed":
        return "✅";
      case "failed":
        return "❌";
      case "cancelled":
        return "🚫";
      case "timed_out":
        return "⏱️";
      default:
        return "❓";
    }
  };

  const formatDuration = (execution: WorkflowExecutionContext): string => {
    const startTime = new Date(execution.startedAt).getTime();

    if (execution.status === "running") {
      return "Running...";
    }

    const endTime = execution.finishedAt
      ? new Date(execution.finishedAt).getTime()
      : Date.now();
    const duration = Math.max(endTime - startTime, 0);

    if (duration < 1000) return `${duration}ms`;
    if (duration < 60000) return `${(duration / 1000).toFixed(1)}s`;
    return `${Math.floor(duration / 60000)}m ${Math.floor((duration % 60000) / 1000)}s`;
  };

  const formatTime = (dateString: string): string => {
    const date = new Date(dateString);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const diffMins = Math.floor(diff / 60000);

    if (diffMins < 1) return "just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}d ago`;
  };

  if (!executions.length) {
    return (
      <div className="wb-card">
        <h3>Recent Executions</h3>
        <p className="nw-muted">No recent executions</p>
      </div>
    );
  }

  return (
    <div className="wb-recent-executions">
      <h3>Recent Executions</h3>
      <div className="wb-executions-list">
        {executions.map((execution) => (
          <div key={execution.instanceId} className="wb-execution-item">
            <div className="wb-execution-header">
              <span className="wb-status-icon">
                {getStatusIcon(execution.status)}
              </span>
              <span className="wb-status-text">{execution.status}</span>
              <span className="wb-workflow-name">
                {workflowNames[execution.workflowId] ?? execution.workflowId}
              </span>
              <span className="wb-duration">{formatDuration(execution)}</span>
            </div>
            <div className="wb-execution-meta">
              <span className="wb-timestamp">
                {formatTime(execution.startedAt)}
              </span>
              <span className="wb-instance-id">
                {execution.instanceId}
              </span>
              {execution.timeoutMs ? (
                <span className="wb-timeout">{execution.timeoutMs}ms bound</span>
              ) : null}
            </div>
          </div>
        ))}
      </div>
      <style>{`
                .wb-recent-executions {
                    width: 100%;
                }
                .wb-recent-executions h3 {
                    margin: 0 0 12px 0;
                    font-size: 14px;
                    font-weight: 600;
                    color: var(--nw-text-primary, #fff);
                }
                .wb-executions-list {
                    display: flex;
                    flex-direction: column;
                    gap: 8px;
                }
                .wb-execution-item {
                    padding: 8px 12px;
                    border: 1px solid var(--nw-border, #333);
                    border-radius: 6px;
                    background: var(--nw-bg-tertiary, #252525);
                }
                .wb-execution-header {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    margin-bottom: 4px;
                }
                .wb-status-icon {
                    font-size: 14px;
                    flex-shrink: 0;
                }
                .wb-status-text {
                    font-size: 11px;
                    color: var(--nw-text-muted, #888);
                    text-transform: capitalize;
                }
                .wb-workflow-name {
                    flex: 1;
                    font-size: 13px;
                    font-weight: 500;
                    color: var(--nw-text-primary, #fff);
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .wb-duration {
                    color: var(--nw-text-muted, #888);
                    font-size: 11px;
                }
                .wb-execution-meta {
                    display: flex;
                    justify-content: space-between;
                    font-size: 11px;
                    color: var(--nw-text-muted, #888);
                }
                .wb-timestamp {
                    font-style: italic;
                }
                .wb-instance-id {
                    background: var(--nw-bg-secondary, #1a1a1a);
                    padding: 1px 4px;
                    border-radius: 3px;
                }
            `}</style>
    </div>
  );
}
