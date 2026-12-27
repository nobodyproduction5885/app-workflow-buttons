/**
 * WorkflowHealthWidget - Monitor workflow execution status and health
 *
 * Shows statistics about workflow executions and overall system health.
 */

import React, { useEffect, useState } from "react";
import { WorkflowService } from "../services/workflowService";
import type { WorkflowExecutionContext } from "../types/workflow";
import { getWorkflowStats } from "../lib/job-monitor-bridge";

export interface WorkflowHealthWidgetProps {
  projectTagId?: number | null;
}

export function WorkflowHealthWidget({
  projectTagId,
}: WorkflowHealthWidgetProps): React.JSX.Element {
  const [executions, setExecutions] = useState<WorkflowExecutionContext[]>([]);
  const [rollup, setRollup] = useState<{
    running: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    averageDurationMs?: number;
  }>({ running: 0, succeeded: 0, failed: 0, cancelled: 0 });

  useEffect(() => {
    let active = true;
    void (async () => {
      const allExecutions = await WorkflowService.getExecutions();
      if (active) setExecutions(allExecutions);
      try {
        const stats = await getWorkflowStats({
          projectTagId: projectTagId != null ? String(projectTagId) : undefined,
        });
        if (active) setRollup({ ...stats, cancelled: 0 });
      } catch {
        // ignore and rely on in-app executions
      }
    })();
    return () => {
      active = false;
    };
  }, [projectTagId]);

  const stats = executions.reduce(
    (acc, execution) => {
      switch (execution.status) {
        case "running":
          acc.running++;
          break;
        case "completed":
          acc.succeeded++;
          break;
        case "failed":
          acc.failed++;
          break;
        case "cancelled":
          acc.cancelled++;
          break;
      }
      return acc;
    },
    { ...rollup },
  );

  const total = executions.length;
  const successRate =
    total > 0
      ? Math.round((stats.succeeded / Math.max(total - stats.running, 1)) * 100)
      : 0;

  const formatDuration = (ms: number): string => {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
  };

  // Calculate average duration for completed executions
  const completedExecutions = executions.filter(
    (e) => e.status === "completed" && e.finishedAt,
  );
  const averageDuration =
    completedExecutions.length > 0
      ? completedExecutions.reduce((sum, e) => {
          const startTime = new Date(e.startedAt).getTime();
          const endTime = e.finishedAt
            ? new Date(e.finishedAt).getTime()
            : Date.now();
          return sum + Math.max(endTime - startTime, 0);
        }, 0) / completedExecutions.length
      : (rollup.averageDurationMs ?? 0);

  return (
    <div className="wb-health">
      <h3>Workflow Health</h3>
      <div className="wb-health-grid">
        <div className="wb-health-metric">
          <div className="wb-metric-value">{stats.running}</div>
          <div className="wb-metric-label">Running</div>
        </div>
        <div className="wb-health-metric">
          <div className="wb-metric-value">{stats.succeeded}</div>
          <div className="wb-metric-label">Succeeded</div>
        </div>
        <div className="wb-health-metric">
          <div className="wb-metric-value">{stats.failed}</div>
          <div className="wb-metric-label">Failed</div>
        </div>
        <div className="wb-health-metric">
          <div className="wb-metric-value">{successRate}%</div>
          <div className="wb-metric-label">Success Rate</div>
        </div>
      </div>
      {averageDuration > 0 && (
        <div className="wb-health-summary">
          <span className="wb-summary-label">Avg Duration:</span>
          <span className="wb-summary-value">
            {formatDuration(averageDuration)}
          </span>
        </div>
      )}
      <style>{`
                .wb-health {
                    width: 100%;
                }
                .wb-health h3 {
                    margin: 0 0 12px 0;
                    font-size: 14px;
                    font-weight: 600;
                    color: var(--nw-text-primary, #fff);
                }
                .wb-health-grid {
                    display: grid;
                    grid-template-columns: repeat(2, 1fr);
                    gap: 12px;
                    margin-bottom: 12px;
                }
                .wb-health-metric {
                    text-align: center;
                    padding: 8px;
                    border: 1px solid var(--nw-border, #333);
                    border-radius: 6px;
                    background: var(--nw-bg-tertiary, #252525);
                }
                .wb-metric-value {
                    font-size: 18px;
                    font-weight: 600;
                    color: var(--nw-text-primary, #fff);
                    margin-bottom: 2px;
                }
                .wb-metric-label {
                    font-size: 11px;
                    color: var(--nw-text-muted, #888);
                    text-transform: uppercase;
                    letter-spacing: 0.5px;
                }
                .wb-health-summary {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    padding: 6px 8px;
                    border: 1px solid var(--nw-border, #333);
                    border-radius: 4px;
                    background: var(--nw-bg-secondary, #1a1a1a);
                    font-size: 12px;
                }
                .wb-summary-label {
                    color: var(--nw-text-muted, #888);
                }
                .wb-summary-value {
                    color: var(--nw-text-primary, #fff);
                    font-weight: 500;
                }
            `}</style>
    </div>
  );
}
