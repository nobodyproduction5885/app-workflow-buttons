import React, { useEffect, useState } from "react";
import { type QuickPhrase } from "../lib/core";
import { PlacementPreview, type DisplayButton } from "../components/PlacementPreview";
import { wbLogger } from "../lib/nw-bridge";
import { resolveQuickPhraseValue } from "../lib/prompt-vault";
import { WorkflowBoardWidget } from "../widgets/WorkflowBoardWidget";
import { ButtonGridWidget } from "../widgets/ButtonGridWidget";
import { RecentExecutionsWidget } from "../widgets/RecentExecutionsWidget";
import { WorkflowService } from "../services/workflowService";
import { DEFAULT_EXECUTION_TIMEOUT_MS, formatExecutionTimeout } from "../lib/engine";
import { safeLogErrorName } from "../lib/security";
import { SavedExecutionFeedback, useSavedExecution } from "../components/SavedExecutionFeedback";
import "./ButtonListPage.css";

const EXECUTION_TIMEOUT_OPTIONS = [
  { milliseconds: 5_000, label: "5 seconds" },
  { milliseconds: 15_000, label: "15 seconds" },
  { milliseconds: 30_000, label: "30 seconds" },
  { milliseconds: 60_000, label: "1 minute" },
  {
    milliseconds: DEFAULT_EXECUTION_TIMEOUT_MS,
    label: "2 minutes (default)",
  },
  { milliseconds: 600_000, label: "10 minutes" },
] as const;

export function ButtonListPage(): React.JSX.Element {
  const [buttons, setButtons] = useState<DisplayButton[]>([]);
  const [loading, setLoading] = useState(true);
  const [timeoutMs, setTimeoutMs] = useState(DEFAULT_EXECUTION_TIMEOUT_MS);
  const { coordinator, snapshot } = useSavedExecution();

  useEffect(() => {
    let active = true;
    void WorkflowService.getButtons().then((loaded) => {
      if (active) setButtons(loaded as DisplayButton[]);
    }).catch(() => {
      wbLogger.warn("Buttons could not be loaded", { code: "STORAGE_UNAVAILABLE" });
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const handleButtonClick = (button: DisplayButton, trigger: HTMLButtonElement) =>
    coordinator.requestRun(button.id, timeoutMs, trigger);

  const handleCopy = async (phrase: QuickPhrase) => {
    try {
      const value = await resolveQuickPhraseValue(phrase);
      await navigator.clipboard.writeText(value);
      wbLogger.info("Copied quick phrase", {
        phraseId: phrase.id,
        valueType: phrase.valueType ?? "text",
      });
    } catch (err) {
      wbLogger.warn("Clipboard unavailable", {
        errorName: safeLogErrorName(err),
      });
    }
  };

  return (
    <div className="button-page">
      <PlacementPreview buttons={buttons} />
      <div className="button-widgets">
        <WorkflowBoardWidget />
        <ButtonGridWidget
          onRunRequest={(button, trigger) =>
            handleButtonClick(button as DisplayButton, trigger)
          }
        />
      </div>
      <h1 className="button-header">My Buttons</h1>
      <section className="execution-timeout" aria-labelledby="execution-timeout-heading">
        <h2 id="execution-timeout-heading">Live execution timeout</h2>
        <fieldset className="execution-timeout__options">
          <legend>Bound the next live execution</legend>
          <div className="execution-timeout__choices">
            {EXECUTION_TIMEOUT_OPTIONS.map((option) => (
              <label key={option.milliseconds}>
                <input
                  type="radio"
                  name="execution-timeout"
                  value={option.milliseconds}
                  checked={timeoutMs === option.milliseconds}
                  onChange={() => setTimeoutMs(option.milliseconds)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <p>
          Selected: {formatExecutionTimeout(timeoutMs)}. This exact bound is
          shown during approval and applies to the native session and live execution.
        </p>
      </section>
      <SavedExecutionFeedback />
      <RecentExecutionsWidget />
      <div className="button-grid">
        {loading && <div className="button-card">Loading buttons…</div>}
        {!loading && buttons.length === 0 && (
          <div className="button-card">
            <div className="button-title">No buttons yet</div>
            <p className="button-description">
              Create a workflow in the editor to see it here.
            </p>
          </div>
        )}
        {buttons.map((button) => (
          <article
            key={button.id}
            className={`button-card button-card--${button.tone ?? "default"}`}
          >
            <div className="button-card__badges">
              {button.placement && (
                <span className="badge">
                  {button.placement.mode === "floating"
                    ? "Floating"
                    : button.placement.mode === "window"
                      ? "Window"
                      : "Inline"}
                </span>
              )}
              {button.placement?.opacity !== undefined && (
                <span className="badge badge--muted">
                  {Math.round(button.placement.opacity * 100)}% opacity
                </span>
              )}
              {button.switchboard?.phrases &&
                button.switchboard.phrases.length > 0 && (
                  <span className="badge badge--muted">Switchboard</span>
                )}
            </div>
            <div className="button-icon">
              {button.icon === "code"
                ? "💻"
                : button.icon === "launch"
                  ? "🚀"
                  : button.icon === "window"
                    ? "🪟"
                    : "🔘"}
            </div>
            <h3 className="button-title">{button.title}</h3>
            {button.description && (
              <p className="button-description">{button.description}</p>
            )}
            <button
              type="button"
              className="button-card__run"
              disabled={button.isEnabled === false || snapshot.busyButtonIds.includes(button.id) || snapshot.approvalBusy}
              onClick={(event) =>
                void handleButtonClick(button, event.currentTarget)
              }
            >
              Run {button.title}
            </button>
            {button.switchboard?.phrases &&
              button.switchboard.phrases.length > 0 && (
                <div className="quick-phrases">
                  {button.switchboard.phrases.map((phrase) => (
                    <button
                      key={phrase.id}
                      className="quick-phrase"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleCopy(phrase);
                      }}
                      type="button"
                    >
                      {phrase.label}
                    </button>
                  ))}
                </div>
              )}
          </article>
        ))}

        <div className="button-add-card">
          <span className="button-add-icon">+</span>
          <span>Add New Button</span>
        </div>
      </div>

    </div>
  );
}
