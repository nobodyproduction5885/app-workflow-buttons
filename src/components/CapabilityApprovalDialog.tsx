import { useLayoutEffect, useRef } from "react";
import type { LiveAuthorizationSnapshot } from "../lib/security";
import {
  abbreviateRevision,
  capabilityDescription,
  isHighRiskCapability,
} from "../lib/security";
import { formatExecutionTimeout } from "../lib/engine";

interface CapabilityApprovalDialogProps {
  snapshot: LiveAuthorizationSnapshot;
  timeoutMs: number;
  busy: boolean;
  error?: string;
  onApprove: () => void;
  onCancel: () => void;
}

export function CapabilityApprovalDialog({
  snapshot,
  timeoutMs,
  busy,
  error,
  onApprove,
  onCancel,
}: CapabilityApprovalDialogProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // A dialog can become observable before passive effects flush. Put the
  // initial focus and keyboard guard in the layout phase so the first key
  // press is handled by the dialog that the user can already interact with.
  useLayoutEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), summary, [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", handleKeyDown);
    return () => dialog.removeEventListener("keydown", handleKeyDown);
  }, [busy, onCancel]);

  return (
    <div className="approval-backdrop">
      <div
        ref={dialogRef}
        className="approval-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-dialog-title"
        aria-describedby="approval-dialog-description"
      >
        <p className="approval-dialog__eyebrow">First live run</p>
        <h2 id="approval-dialog-title">Approve this exact revision?</h2>
        <p id="approval-dialog-description">
          <strong>{snapshot.displayName}</strong> can run only with an approval
          matching the revision and capabilities shown here.
        </p>

        <dl className="approval-dialog__summary">
          <div>
            <dt>Subject</dt>
            <dd>{snapshot.subjectType}</dd>
          </div>
          <div>
            <dt>Revision</dt>
            <dd>
              <code>{abbreviateRevision(snapshot.revisionHash)}</code>
            </dd>
          </div>
          <div>
            <dt>Run timeout</dt>
            <dd>{formatExecutionTimeout(timeoutMs)}</dd>
          </div>
        </dl>

        <h3>Required capabilities</h3>
        {snapshot.requiredCapabilities.length === 0 ? (
          <p className="approval-dialog__empty">
            None. This data-only workflow still requires approval for its exact
            executable revision.
          </p>
        ) : (
          <ul className="approval-capabilities">
            {snapshot.requiredCapabilities.map((capability) => (
              <li key={capability}>
                <div>
                  <code>{capability}</code>
                  {isHighRiskCapability(capability) ? (
                    <span className="approval-risk">Higher risk</span>
                  ) : null}
                </div>
                <p>{capabilityDescription(capability)}</p>
              </li>
            ))}
          </ul>
        )}

        <details className="approval-dialog__details">
          <summary>Full revision hash</summary>
          <code>{snapshot.revisionHash}</code>
        </details>

        <p className="approval-dialog__notice">
          Executable edits require a new approval. This does not create a
          native authorization session.
        </p>
        {error ? (
          <p className="approval-dialog__error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="approval-dialog__actions">
          <button
            ref={cancelRef}
            type="button"
            className="approval-button approval-button--secondary"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="approval-button approval-button--primary"
            onClick={onApprove}
            disabled={busy}
          >
            {busy ? "Approving…" : "Approve and run"}
          </button>
        </div>
      </div>
    </div>
  );
}
