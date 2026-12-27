import React, { useEffect, useRef, useState } from "react";
import { WorkflowService } from "../services/workflowService";
import type { Button } from "../types/workflow";
import { createButtonEngine } from "../lib/nw-bridge";
import type { ButtonEngine } from "../lib/engine";
import type { LiveAuthorizationResult } from "../lib/security";
import { safeLogErrorName } from "../lib/security/log-metadata";

export interface ButtonGridWidgetProps {
  onRunRequest?: (
    button: Button,
    triggerButton: HTMLButtonElement,
  ) => void | Promise<void>;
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

export function ButtonGridWidget({
  onRunRequest,
}: ButtonGridWidgetProps = {}): React.JSX.Element {
  const [buttons, setButtons] = useState<Button[]>([]);
  const engineRef = useRef<ButtonEngine | null>(null);
  const [engineReady, setEngineReady] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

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
      // Show first 12 buttons for the grid
      setButtons(allButtons.slice(0, 12));
    })();

    return () => {
      active = false;
      engineRef.current = null;
    };
  }, []);

  const executeApprovedButton = async (button: Button): Promise<void> => {
    const engine = engineRef.current;
    if (!engine || !engineReady) {
      setStatus("Workflow buttons are still loading.");
      return;
    }

    setStatus(null);
    try {
      const authorization = await engine.getLiveAuthorization(button.id);
      if (authorization.status !== "approved") {
        setStatus(describeAuthorizationDenial(button, authorization));
        return;
      }

      await engine.executeButton(button.id, {
        mode: "live",
        projectTagId: null,
        expectedAuthorizationSnapshot: authorization.snapshot,
        expectedGrantId: authorization.grant.id,
        triggerSource: "widget",
      });
      setStatus(`${button.title} completed.`);
    } catch (error) {
      console.warn("Failed to execute button", {
        buttonId: button.id,
        errorName: safeLogErrorName(error),
      });
      setStatus(`${button.title} could not be completed.`);
    }
  };

  const handleButtonClick = async (
    button: Button,
    triggerElement: HTMLButtonElement,
  ): Promise<void> => {
    if (onRunRequest) {
      setStatus(null);
      try {
        await onRunRequest(button, triggerElement);
      } catch (error) {
        console.warn("Button run request failed", {
          buttonId: button.id,
          errorName: safeLogErrorName(error),
        });
        setStatus(`${button.title} could not be completed.`);
      }
      return;
    }

    await executeApprovedButton(button);
  };

  if (!buttons.length) {
    return (
      <div className="wb-card">
        <h3>Button Grid</h3>
        <p className="nw-muted">
          No workflow buttons found. Create one in Workflow Buttons.
        </p>
      </div>
    );
  }

  return (
    <div className="wb-card">
      <h3>Button Grid</h3>
      <div className="wb-button-grid">
        {buttons.map((button) => (
          <button
            key={button.id}
            className="wb-button-grid-item"
            onClick={(event) =>
              void handleButtonClick(button, event.currentTarget)
            }
            title={button.title}
          >
            {button.title}
          </button>
        ))}
      </div>
      {status ? (
        <p role="status" aria-live="polite">
          {status}
        </p>
      ) : null}
    </div>
  );
}
