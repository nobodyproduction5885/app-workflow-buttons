import React from "react";
import { createPortal } from "react-dom";
import {
  type ButtonInput,
  type ButtonPlacementInput,
  type SwitchboardConfigInput,
  type QuickPhrase,
} from "../lib/core";
import { wbLogger } from "../lib/nw-bridge";
import { resolveQuickPhraseValue } from "../lib/prompt-vault";
import "./PlacementPreview.css";

export type DisplayButton = ButtonInput & {
  tone?: "blue" | "red" | "green" | "default";
  placement?: ButtonPlacementInput;
  switchboard?: SwitchboardConfigInput;
};

interface Props {
  buttons: DisplayButton[];
}

export function PlacementPreview({ buttons }: Props): React.JSX.Element | null {
  const floating = buttons.filter(
    (btn) => btn.placement && btn.placement.mode !== "inline",
  );

  if (floating.length === 0) return null;

  const content = (
    <div className="placement-layer" aria-label="Floating placement preview">
      {floating.map((btn) => {
        const placement = btn.placement!;
        const { x, y, unit } = placement.position ?? {
          x: 24,
          y: 24,
          unit: "px" as const,
        };
        const top = toPixels(y, unit ?? "px", "y");
        const left = toPixels(x, unit ?? "px", "x");
        const width = toPixels(
          placement.size?.width ?? 280,
          placement.size?.unit ?? "px",
          "x",
        );
        const opacity = placement.opacity ?? 0.92;
        const isTransparent = placement.transparent ?? false;

        const setCardRef = (node: HTMLDivElement | null) => {
          if (!node) return;
          node.style.top = `${top}px`;
          node.style.left = `${left}px`;
          node.style.width = `${width}px`;
          node.style.opacity = String(opacity);
          node.style.pointerEvents = "auto";

          if (isTransparent) {
            node.style.backdropFilter = "blur(4px)";
          } else {
            node.style.backdropFilter = "";
          }
        };

        return (
          <div
            key={btn.id}
            className={`placement-card placement-card--${btn.tone ?? "default"}`}
            ref={setCardRef}
          >
            <div className="placement-card__header">
              <span className="placement-card__title">{btn.title}</span>
              <span className="placement-card__meta">
                {placement.mode === "floating" ? "Floating" : "Window"} •{" "}
                {placement.anchor}
              </span>
            </div>
            {btn.description && (
              <p className="placement-card__desc">{btn.description}</p>
            )}
            {btn.switchboard?.phrases && btn.switchboard.phrases.length > 0 && (
              <QuickPhraseList phrases={btn.switchboard.phrases} />
            )}
          </div>
        );
      })}
    </div>
  );

  return createPortal(content, document.body);
}

function QuickPhraseList({
  phrases,
}: {
  phrases: QuickPhrase[];
}): React.JSX.Element {
  const handleCopy = async (phrase: QuickPhrase) => {
    try {
      const value = await resolveQuickPhraseValue(phrase);
      await navigator.clipboard.writeText(value);
      wbLogger.info("Copied quick phrase", {
        phraseId: phrase.id,
        valueType: phrase.valueType ?? "text",
      });
    } catch (err) {
      wbLogger.warn("Clipboard unavailable", { error: err });
    }
  };

  return (
    <div className="placement-phrases">
      {phrases.map((phrase) => (
        <button
          key={phrase.id}
          type="button"
          className="placement-phrase"
          onClick={(e) => {
            e.stopPropagation();
            void handleCopy(phrase);
          }}
        >
          {phrase.label}
        </button>
      ))}
    </div>
  );
}

function toPixels(
  value: number,
  unit: "px" | "percent",
  axis: "x" | "y",
): number {
  if (unit === "percent") {
    const basis = axis === "x" ? window.innerWidth : window.innerHeight;
    return (value / 100) * basis;
  }
  return value;
}
