/**
 * QuickTriggerWidget - Quick access to frequently used workflow buttons
 *
 * Shows a compact list of frequently used workflow buttons for quick triggering.
 */

import React, { useEffect, useRef, useState } from "react";
import { WorkflowService } from "../services/workflowService";
import type { Button } from "../types/workflow";
import { createButtonEngine } from "../lib/nw-bridge";
import type { ButtonEngine } from "../lib/engine";
import type { LiveAuthorizationResult } from "../lib/security";
import { safeLogErrorName } from "../lib/security/log-metadata";

export interface QuickTriggerWidgetProps {
  projectTagId?: number | null;
  onTrigger?: (buttonId: string) => void;
}

function describeAuthorizationDenial(
  button: Button,
  authorization: Exclude<LiveAuthorizationResult, { status: "approved" }>,
): string {
  if (authorization.status === "invalid") {
    const issues = authorization.validationIssues
      .map((issue) => issue.message)
      .join("; ");
    return `${button.title} cannot run: ${issues || "the workflow is invalid."}`;
  }

  switch (authorization.reason) {
    case "malformed":
      return "Stored workflow approvals are unavailable. Review Workflow approvals in Settings.";
    case "revoked":
      return `Approval for ${button.title} was revoked. Open Workflow Buttons to approve this revision again.`;
    case "stale":
      return `${button.title} changed since it was approved. Open Workflow Buttons to review the current revision.`;
    case "scope_mismatch":
      return `Approval for ${button.title} does not cover its current capabilities. Open Workflow Buttons to review them.`;
    default:
      return `Approval is required before ${button.title} can run. Open Workflow Buttons to review this exact revision.`;
  }
}

export function QuickTriggerWidget({
  onTrigger,
  projectTagId,
}: QuickTriggerWidgetProps): React.JSX.Element {
  const [buttons, setButtons] = useState<Button[]>([]);
  const [triggering, setTriggering] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const engineRef = useRef<ButtonEngine | null>(null);
  const [engineReady, setEngineReady] = useState(false);

  useEffect(() => {
    let active = true;
    const engine = createButtonEngine();
    engineRef.current = engine;

    void engine
      .load()
      .then(() => {
        if (active) setEngineReady(true);
      })
      .catch((error) => {
        console.warn("Button engine failed to load", {
          errorName: safeLogErrorName(error),
        });
        if (active) {
          setStatus("Workflow buttons are temporarily unavailable.");
        }
      });

    void (async () => {
      const allButtons = await WorkflowService.getButtons();
      if (!active) return;
      // Show first 6 buttons as "frequently used"
      setButtons(allButtons.slice(0, 6));
    })();
    return () => {
      active = false;
      engineRef.current = null;
    };
  }, []);

  const handleTrigger = async (button: Button): Promise<void> => {
    const engine = engineRef.current;
    if (!engine || !engineReady) {
      setStatus("Workflow buttons are still loading.");
      return;
    }

    setTriggering(button.id);
    setStatus(null);
    try {
      const authorization = await engine.getLiveAuthorization(button.id);
      if (authorization.status !== "approved") {
        setStatus(describeAuthorizationDenial(button, authorization));
        return;
      }

      await engine.executeButton(button.id, {
        mode: "live",
        projectTagId: projectTagId ? String(projectTagId) : null,
        expectedAuthorizationSnapshot: authorization.snapshot,
        expectedGrantId: authorization.grant.id,
        triggerSource: "quick-trigger",
      });
      onTrigger?.(button.id);
      setStatus(`${button.title} completed.`);
    } catch (error) {
      console.warn("Failed to execute quick trigger", {
        buttonId: button.id,
        errorName: safeLogErrorName(error),
      });
      setStatus(`${button.title} could not be completed.`);
    } finally {
      setTriggering(null);
    }
  };

  if (!buttons.length) {
    return (
      <div className="wb-quick-trigger">
        <h3>Quick Trigger</h3>
        <div className="wb-empty-state">
          <div className="wb-empty-icon">⚡</div>
          <div className="wb-empty-text">No buttons available</div>
          <div className="wb-empty-subtitle">
            Create some workflow buttons to get started
          </div>
        </div>
        <style>{`
                    .wb-quick-trigger {
                        width: 100%;
                    }
                    .wb-quick-trigger h3 {
                        margin: 0 0 12px 0;
                        font-size: 14px;
                        font-weight: 600;
                        color: var(--nw-text-primary, #fff);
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
                    .wb-empty-subtitle {
                        font-size: 12px;
                    }
                `}</style>
      </div>
    );
  }

  return (
    <div className="wb-quick-trigger">
      <h3>Quick Trigger</h3>
      <div className="wb-quick-buttons">
        {buttons.map((button) => (
          <button
            key={button.id}
            className={`wb-quick-button ${triggering === button.id ? "triggering" : ""}`}
            onClick={() => handleTrigger(button)}
            disabled={triggering !== null}
            title={button.title}
          >
            <span className="wb-button-icon">⚡</span>
            <span className="wb-button-label">{button.title}</span>
          </button>
        ))}
      </div>
      {status ? (
        <p className="wb-trigger-status" role="status" aria-live="polite">
          {status}
        </p>
      ) : null}
      <style>{`
                .wb-quick-trigger {
                    width: 100%;
                    position: relative;
                }
                .wb-quick-trigger h3 {
                    margin: 0 0 12px 0;
                    font-size: 14px;
                    font-weight: 600;
                    color: var(--nw-text-primary, #fff);
                }
                .wb-quick-buttons {
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                }
                .wb-quick-button {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    padding: 8px 12px;
                    border: 1px solid var(--nw-border, #333);
                    border-radius: 6px;
                    background: var(--nw-bg-tertiary, #252525);
                    color: var(--nw-text-primary, #fff);
                    cursor: pointer;
                    transition: background 0.15s, transform 0.1s;
                    text-align: left;
                }
                .wb-quick-button:hover:not(:disabled) {
                    background: var(--nw-bg-secondary, #1a1a1a);
                    transform: translateY(-1px);
                }
                .wb-quick-button:disabled {
                    opacity: 0.6;
                    cursor: not-allowed;
                }
                .wb-quick-button.triggering {
                    animation: pulse 0.3s infinite;
                }
                @keyframes pulse {
                    0%, 100% { opacity: 1; }
                    50% { opacity: 0.7; }
                }
                .wb-button-icon {
                    font-size: 16px;
                    flex-shrink: 0;
                }
                .wb-button-label {
                    font-size: 13px;
                    flex: 1;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .wb-trigger-status {
                    margin: 10px 0 0;
                    color: var(--nw-text-primary, #fff);
                    font-size: 12px;
                }
            `}</style>
    </div>
  );
}
