import { useCallback, useEffect, useRef, useState } from "react";
import { WorkflowService } from "../services/workflowService";
import { getCapabilityGrantService } from "../services/capabilityGrantService";
import {
  canonicalJson,
  WorkflowGrantMalformedError,
  abbreviateRevision,
  type WorkflowCapabilityGrant,
} from "../lib/security";
import {
  WindowsSmokeFixtureService,
  loadWindowsSmokeFixtureDefinition,
  type WindowsSmokeFixtureInspection,
} from "../lib/acceptance/windows-smoke-fixtures";
import { WindowsSmokeFixtureResetError } from "../lib/acceptance/windows-smoke-reset";
import { createButtonEngine } from "../lib/nw-bridge";
import "./SettingsPage.css";

interface GrantRow {
  grant: WorkflowCapabilityGrant;
  subjectName: string;
}

interface FixtureSimulationRow {
  workflowId: string;
  buttonId: string;
  revisionHash: string;
  capabilities: string[];
  plannedOperationCount: number;
}

export function SettingsPage(): React.JSX.Element {
  const [rows, setRows] = useState<GrantRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [diagnostic, setDiagnostic] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [fixtureInspection, setFixtureInspection] =
    useState<WindowsSmokeFixtureInspection>();
  const [fixtureSimulation, setFixtureSimulation] = useState<
    FixtureSimulationRow[]
  >();
  const [fixtureBusy, setFixtureBusy] = useState(false);
  const fixtureMutationInFlight = useRef(false);

  const refresh = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    setDiagnostic(undefined);
    try {
      const service = getCapabilityGrantService();
      const [grants, buttons, workflows, fixtureState] = await Promise.all([
        service.listGrants(),
        WorkflowService.getButtons(),
        WorkflowService.getWorkflows(),
        new WindowsSmokeFixtureService().inspect(),
      ]);
      setFixtureInspection(fixtureState);
      const workflowNames = new Map(
        workflows.map((workflow) => [workflow.id, workflow.name]),
      );
      const buttonNames = new Map(
        buttons.map((button) => [button.id, button.title]),
      );
      setRows(
        grants
          .map((grant) => ({
            grant,
            subjectName:
              grant.subjectType === "workflow"
                ? (workflowNames.get(grant.subjectId) ?? grant.subjectId)
                : (buttonNames.get(grant.subjectId) ?? grant.subjectId),
          }))
          .sort((left, right) =>
            right.grant.approvedAt.localeCompare(left.grant.approvedAt),
          ),
      );
      return true;
    } catch (error) {
      setRows([]);
      setDiagnostic(
        error instanceof WorkflowGrantMalformedError
          ? error.diagnostic
          : "Workflow approvals could not be loaded.",
      );
      setFixtureInspection(undefined);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const revoke = async (grantId: string) => {
    const revoked = await getCapabilityGrantService().revokeGrant(grantId);
    setStatus(revoked ? "Approval revoked." : "Approval was already revoked.");
    await refresh();
  };

  const prune = async () => {
    try {
      const count = await getCapabilityGrantService().pruneInvalidGrants();
      setStatus(
        count === 1
          ? "Removed one invalid approval record."
          : `Removed ${count} invalid approval records.`,
      );
      await refresh();
    } catch {
      setStatus("Invalid approval records could not be removed.");
    }
  };

  const installWindowsSmokeFixtures = async () => {
    if (fixtureMutationInFlight.current) return;
    fixtureMutationInFlight.current = true;
    setFixtureBusy(true);
    try {
      const service = new WindowsSmokeFixtureService();
      const result = await service.install();
      setFixtureSimulation(undefined);
      setStatus(
        result.created
          ? `Installed one acceptance fixture collection with ${result.workflowCount} workflows and ${result.buttonCount} buttons.`
          : "Windows smoke fixtures are already installed; no records were created.",
      );
      setFixtureInspection(await service.inspect());
    } catch {
      setStatus(
        "Windows smoke fixtures were not installed because their stable IDs or bundled content conflict.",
      );
    } finally {
      fixtureMutationInFlight.current = false;
      setFixtureBusy(false);
    }
  };

  const simulateWindowsSmokeFixtures = async () => {
    if (fixtureMutationInFlight.current) return;
    fixtureMutationInFlight.current = true;
    setFixtureBusy(true);
    try {
      const service = new WindowsSmokeFixtureService();
      const inspection = await service.inspect();
      setFixtureInspection(inspection);
      if (!inspection.installed) {
        setFixtureSimulation(undefined);
        setStatus(
          "Install the exact acceptance fixtures before running their read-only simulation.",
        );
        return;
      }

      const fixture = await loadWindowsSmokeFixtureDefinition();
      const engine = createButtonEngine();
      await engine.load();
      const rows: FixtureSimulationRow[] = [];
      for (const record of fixture.records) {
        const result = await engine.executeButton(record.button.id, {
          mode: "simulate",
        });
        if (
          result.mode !== "simulate" ||
          !result.valid ||
          canonicalJson(result.requiredCapabilities) !==
            canonicalJson(record.expectedCapabilities) ||
          result.plannedOperations.length !== record.workflow.ops.length
        ) {
          throw new Error("Fixture simulation did not match its declared plan");
        }
        rows.push({
          workflowId: record.workflow.id,
          buttonId: record.button.id,
          revisionHash: record.expectedRevisionHash,
          capabilities: [...result.requiredCapabilities],
          plannedOperationCount: result.plannedOperations.length,
        });
      }
      setFixtureSimulation(rows);
      setStatus(
        `Simulated all ${rows.length} verified fixture plans. Simulation mode did not request native execution.`,
      );
    } catch {
      setFixtureSimulation(undefined);
      setStatus(
        "Acceptance fixture simulation could not be completed; no live execution was requested.",
      );
    } finally {
      fixtureMutationInFlight.current = false;
      setFixtureBusy(false);
    }
  };

  const resetWindowsSmokeFixtures = async () => {
    if (fixtureMutationInFlight.current) return;
    fixtureMutationInFlight.current = true;
    setFixtureBusy(true);
    try {
      setFixtureSimulation(undefined);
      const service = new WindowsSmokeFixtureService();
      const result = await service.reset();
      setStatus(
        `Reset Windows smoke fixtures: ${result.workflowsRemoved} workflows, ${result.buttonsRemoved} buttons, ${result.grantsRemoved} approvals, ${result.executionsRemoved} fixture runs, and ${result.jobsRemoved} fixture jobs removed.`,
      );
      if (!(await refresh())) {
        throw new WindowsSmokeFixtureResetError(
          "FIXTURE_RESET_REFRESH_FAILED",
          "ui_refresh",
          true,
        );
      }
    } catch (error) {
      if (error instanceof WindowsSmokeFixtureResetError) {
        setStatus(
          error.committed
            ? `Fixture deletion committed, but follow-up cleanup failed: ${error.name} (${error.code}).`
            : `Fixture reset rolled back: ${error.name} (${error.code}).`,
        );
        await refresh();
      } else {
        setStatus(
          "Windows smoke fixtures could not be reset. No broad cleanup was attempted.",
        );
      }
    } finally {
      fixtureMutationInFlight.current = false;
      setFixtureBusy(false);
    }
  };

  return (
    <main className="page-shell settings-page">
      <header className="settings-header">
        <div>
          <p className="settings-eyebrow">Application-layer security</p>
          <h1>Workflow approvals</h1>
          <p>
            Review exact executable revisions approved for live execution.
            Native Tauri command enforcement is tracked separately.
          </p>
        </div>
        <button
          type="button"
          className="settings-action"
          onClick={() => void refresh()}
          disabled={loading}
        >
          Refresh
        </button>
      </header>

      {status ? (
        <p className="settings-status" role="status">
          {status}
        </p>
      ) : null}

      {diagnostic ? (
        <section className="settings-diagnostic" role="alert">
          <h2>Stored approvals need repair</h2>
          <p>{diagnostic}</p>
          <button
            type="button"
            className="settings-action settings-action--danger"
            onClick={() => void prune()}
          >
            Prune invalid records
          </button>
        </section>
      ) : null}

      <section className="settings-maintenance" aria-labelledby="windows-smoke-heading">
        <h2 id="windows-smoke-heading">Windows smoke acceptance fixtures</h2>
        <p>
          Explicitly install or reset the repository-owned v1 Notepad,
          cancellation-control, and file-backed image fixtures. Ordinary
          startup never seeds them.
        </p>
        <p>
          Status:{" "}
          <strong>
            {fixtureInspection?.status === "installed"
              ? "Installed"
              : fixtureInspection?.status === "conflict"
                ? "Conflict detected"
                : "Not installed"}
          </strong>
        </p>
        <div className="settings-actions">
          <button
            type="button"
            className="settings-action"
            onClick={() => void installWindowsSmokeFixtures()}
            disabled={fixtureBusy || fixtureInspection?.status === "conflict"}
          >
            Install acceptance fixtures
          </button>
          <button
            type="button"
            className="settings-action"
            onClick={() => void simulateWindowsSmokeFixtures()}
            disabled={fixtureBusy || !fixtureInspection?.installed}
          >
            Simulate acceptance fixtures
          </button>
          <button
            type="button"
            className="settings-action settings-action--danger"
            onClick={() => void resetWindowsSmokeFixtures()}
            disabled={fixtureBusy}
          >
            Reset acceptance fixtures
          </button>
        </div>
        {fixtureSimulation ? (
          <ul
            className="fixture-simulation-list"
            aria-label="Acceptance fixture simulation results"
          >
            {fixtureSimulation.map((row) => (
              <li key={row.buttonId}>
                <code>{row.workflowId}</code>: {row.plannedOperationCount}{" "}
                planned {row.plannedOperationCount === 1 ? "operation" : "operations"}
                ; capabilities: {row.capabilities.join(", ")}; revision:{" "}
                <code>{row.revisionHash}</code>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {!diagnostic && loading ? <p>Loading approvals…</p> : null}
      {!diagnostic && !loading && rows.length === 0 ? (
        <section className="settings-empty">
          <h2>No workflow approvals</h2>
          <p>A first live run must be reviewed before it can execute.</p>
        </section>
      ) : null}

      {!diagnostic && rows.length > 0 ? (
        <ul className="grant-list" aria-label="Workflow approvals">
          {rows.map(({ grant, subjectName }) => (
            <li key={grant.id} className="grant-card">
              <div className="grant-card__heading">
                <div>
                  <h2>{subjectName}</h2>
                  <p>
                    {grant.subjectType} ·{" "}
                    <code>{grant.subjectId}</code>
                  </p>
                </div>
                <span
                  className={`grant-state grant-state--${
                    grant.revokedAt ? "revoked" : "active"
                  }`}
                >
                  {grant.revokedAt ? "Revoked" : "Active"}
                </span>
              </div>
              <dl className="grant-details">
                <div>
                  <dt>Revision</dt>
                  <dd>
                    <code>{abbreviateRevision(grant.revisionHash)}</code>
                  </dd>
                </div>
                <div>
                  <dt>Approved</dt>
                  <dd>
                    <time dateTime={grant.approvedAt}>
                      {new Date(grant.approvedAt).toLocaleString()}
                    </time>
                  </dd>
                </div>
                <div className="grant-details__wide">
                  <dt>Capabilities</dt>
                  <dd>
                    {grant.capabilities.length > 0
                      ? grant.capabilities.join(", ")
                      : "None (data-only)"}
                  </dd>
                </div>
              </dl>
              {!grant.revokedAt ? (
                <button
                  type="button"
                  className="settings-action settings-action--danger"
                  onClick={() => void revoke(grant.id)}
                >
                  Revoke approval
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {!diagnostic ? (
        <section className="settings-maintenance">
          <h2>Maintenance</h2>
          <p>
            Pruning removes only records that fail the v1 approval schema. It
            never approves or executes a workflow.
          </p>
          <button
            type="button"
            className="settings-action"
            onClick={() => void prune()}
          >
            Prune invalid records
          </button>
        </section>
      ) : null}
    </main>
  );
}
