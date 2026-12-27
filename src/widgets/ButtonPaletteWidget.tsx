/**
 * ButtonPaletteWidget - Searchable palette of all available buttons
 *
 * Shows a searchable grid of workflow buttons that can be triggered directly.
 */

import React, { useEffect, useRef, useState } from "react";
import { WorkflowService } from "../services/workflowService";
import type { Button } from "../types/workflow";
import { createButtonEngine } from "../lib/nw-bridge";
import type { ButtonEngine } from "../lib/engine";
import type { LiveAuthorizationResult } from "../lib/security";
import { safeLogErrorName } from "../lib/security/log-metadata";

export interface ButtonPaletteWidgetProps {
  projectTagId?: number | null;
  collection?: string;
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

export function ButtonPaletteWidget({
  onTrigger,
  projectTagId,
}: ButtonPaletteWidgetProps): React.JSX.Element {
  const [buttons, setButtons] = useState<Button[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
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
      if (active) setButtons(allButtons);
    })();
    return () => {
      active = false;
      engineRef.current = null;
    };
  }, []);

  const filteredButtons = buttons.filter((button) =>
    (button.title ?? "").toLowerCase().includes(searchTerm.toLowerCase()),
  );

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
        triggerSource: "palette",
      });
      onTrigger?.(button.id);
      setStatus(`${button.title} completed.`);
    } catch (error) {
      console.warn("Failed to execute palette trigger", {
        buttonId: button.id,
        errorName: safeLogErrorName(error),
      });
      setStatus(`${button.title} could not be completed.`);
    } finally {
      setTriggering(null);
    }
  };

  return (
    <div className="wb-button-palette">
      <div className="wb-palette-header">
        <input
          type="text"
          placeholder="Search buttons..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="wb-search-input"
        />
      </div>
      <div className="wb-button-grid">
        {filteredButtons.map((button) => (
          <button
            key={button.id}
            className={`wb-button ${triggering === button.id ? "triggering" : ""}`}
            onClick={() => handleTrigger(button)}
            disabled={triggering !== null}
            title={button.title}
          >
            <span className="wb-button-icon">⚡</span>
            <span className="wb-button-name">{button.title}</span>
          </button>
        ))}
      </div>
      {filteredButtons.length === 0 && (
        <p className="wb-no-results">No buttons found</p>
      )}
      {status ? (
        <p className="wb-trigger-status" role="status" aria-live="polite">
          {status}
        </p>
      ) : null}
      <style>{`
                .wb-button-palette {
                    width: 100%;
                    display: flex;
                    flex-direction: column;
                    gap: 12px;
                }
                .wb-palette-header {
                    margin-bottom: 8px;
                }
                .wb-search-input {
                    width: 100%;
                    padding: 8px 12px;
                    border: 1px solid var(--nw-border, #333);
                    border-radius: 6px;
                    background: var(--nw-bg-secondary, #1a1a1a);
                    color: var(--nw-text-primary, #fff);
                    font-size: 14px;
                }
                .wb-search-input:focus {
                    outline: 2px solid var(--nw-accent, #6366f1);
                    outline-offset: 1px;
                }
                .wb-button-grid {
                    display: grid;
                    grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
                    gap: 8px;
                }
                .wb-button {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 4px;
                    padding: 12px 8px;
                    border: 1px solid var(--nw-border, #333);
                    border-radius: 8px;
                    background: var(--nw-bg-tertiary, #252525);
                    color: var(--nw-text-primary, #fff);
                    cursor: pointer;
                    transition: transform 0.1s, background 0.15s;
                }
                .wb-button:hover:not(:disabled) {
                    background: var(--nw-bg-secondary, #1a1a1a);
                    transform: scale(1.02);
                }
                .wb-button:disabled {
                    opacity: 0.6;
                    cursor: not-allowed;
                }
                .wb-button.triggering {
                    animation: pulse 0.5s infinite;
                }
                @keyframes pulse {
                    0%, 100% { opacity: 1; }
                    50% { opacity: 0.5; }
                }
                .wb-button-icon {
                    font-size: 20px;
                }
                .wb-button-name {
                    font-size: 11px;
                    text-align: center;
                    word-break: break-word;
                }
                .wb-no-results {
                    text-align: center;
                    color: var(--nw-text-muted, #888);
                    font-style: italic;
                    margin: 20px 0;
                }
                .wb-trigger-status {
                    margin: 4px 0 0;
                    color: var(--nw-text-primary, #fff);
                    font-size: 12px;
                }
            `}</style>
    </div>
  );
}
