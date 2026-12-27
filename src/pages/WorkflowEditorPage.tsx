import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import { useSearchParams } from "react-router-dom";
import { WorkflowGraphEditor } from "../components/WorkflowGraphEditor";
import type { Workflow, Button, Variable, ValueType } from "../lib/core";
import { validateWorkflow } from "../lib/core/workflow-schema";
import { deriveCapabilitiesForWorkflow } from "../lib/engine";
import { DEFAULT_EXECUTION_TIMEOUT_MS } from "../lib/engine/execution-timeout";
import { inspectWorkflowDraft } from "../lib/engine/draft-preflight";
import { SavedExecutionFeedback, useSavedExecution } from "../components/SavedExecutionFeedback";
import { canonicalJson, deriveExecutableRevision } from "../lib/security";
import { WorkflowService } from "../services/workflowService";
import { Button as UiButton, Input, Select } from "../lib/platform-ui";
import "./WorkflowEditorPage.css";

function matchesStoredWorkflow(
  current: Workflow,
  stored: Workflow | undefined,
): boolean {
  if (!stored) return false;
  try {
    return canonicalJson(current) === canonicalJson(stored);
  } catch {
    return false;
  }
}

export function WorkflowEditorPage(): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams();
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [buttons, setButtons] = useState<Button[]>([]);
  const [selectedButtonId, setSelectedButtonId] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(DEFAULT_EXECUTION_TIMEOUT_MS);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [preflight, setPreflight] = useState<ReturnType<typeof inspectWorkflowDraft>>();
  const { coordinator, snapshot } = useSavedExecution();

  const validation = useMemo(
    () =>
      workflow
        ? validateWorkflow(workflow)
        : {
          isValid: false,
          opErrors: {},
          workflowErrors: ["Workflow not loaded"],
        },
    [workflow],
  );

  const capabilitySummary = useMemo(() => {
    if (!workflow) return { capabilities: [], error: null };
    try {
      return {
        capabilities: deriveCapabilitiesForWorkflow(workflow),
        error: null,
      };
    } catch {
      return {
        capabilities: [],
        error: "Capabilities could not be derived from this draft.",
      };
    }
  }, [workflow]);

  useEffect(() => {
    let active = true;
    const loadWorkflow = async () => {
      try {
        const existing = await WorkflowService.getWorkflows();
        const savedButtons = await WorkflowService.getButtons();
        if (!active) return;
        setWorkflows(existing);
        setButtons(savedButtons);
        if (existing.length > 0) {
          setWorkflow(existing[0] ?? null);
          return;
        }

        const sample: Workflow = {
          id: "sample-workflow",
          name: "Sample Workflow",
          description: "A sample workflow for testing",
          variables: [
            { id: "var1", name: "Counter", type: "number", initialValue: 0 },
          ],
          ops: [
            {
              id: "op1",
              kind: "assign",
              label: "Set Counter",
              inputs: { value: { type: "literal", value: 5 } },
              outputs: { value: "var1" },
              next: "op2",
            },
            {
              id: "op2",
              kind: "log",
              label: "Log Result",
              inputs: { value: { type: "var", varId: "var1" } },
            },
          ],
          entryOpId: "op1",
        };
        if (active) { setWorkflow(sample); setStatus("Sample workflow is an unsaved draft."); }
      } catch {
        if (active) setStatus("Saved workflows could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadWorkflow();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (loading) return;
    const requestedId =
      searchParams.get("workflowId") ?? searchParams.get("id");
    if (!requestedId) return;
    const match = workflows.find((wf) => wf.id === requestedId);
    if (!match) return;
    setWorkflow((current) => current?.id === match.id ? current : match);
    // Route changes select a subject. A local draft change must not replay the
    // previous route while React Router is still committing its navigation.
  }, [loading, searchParams, workflows]);

  const handleAddVariable = useCallback(() => {
    setWorkflow((prev) => {
      if (!prev) return prev;
      const newVar: Variable = {
        id: `var_${Date.now()}`,
        name: `Var ${prev.variables.length + 1}`,
        type: "string",
        initialValue: "",
      };
      return { ...prev, variables: [...prev.variables, newVar] };
    });
    setStatus(null);
    setPreflight(undefined);
  }, []);

  const handleUpdateVariable = useCallback(
    (id: string, updates: Partial<Variable>) => {
      setWorkflow((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          variables: prev.variables.map((v) =>
            v.id === id ? { ...v, ...updates } : v,
          ),
        };
      });
      setStatus(null);
    setPreflight(undefined);
    },
    [],
  );

  const handleRemoveVariable = useCallback((id: string) => {
    setWorkflow((prev) => {
      if (!prev) return prev;
      const variables = prev.variables.filter((v) => v.id !== id);
      const ops = prev.ops.map((op) => {
        const filteredOutputs = op.outputs
          ? Object.fromEntries(
            Object.entries(op.outputs).filter(([, varId]) => varId !== id),
          )
          : undefined;
        const sanitizedInputs = op.inputs
          ? Object.fromEntries(
            Object.entries(op.inputs).map(([key, valueRef]) => {
              if (valueRef.type === "var" && valueRef.varId === id) {
                return [key, { type: "literal", value: "" } as const];
              }
              return [key, valueRef];
            }),
          )
          : undefined;
        return { ...op, outputs: filteredOutputs, inputs: sanitizedInputs };
      });
      return { ...prev, variables, ops };
    });
    setStatus(null);
    setPreflight(undefined);
  }, []);

  const persistWorkflow = useCallback(async (current: Workflow): Promise<Workflow> => {
    const updated = (await WorkflowService.updateWorkflow(current.id, current)) ??
      (await WorkflowService.createWorkflow(current));
    let savedButtons = await WorkflowService.getButtons();
    const linked = savedButtons.filter((button) => button.workflow?.id === updated.id);
    if (linked.length === 0) {
      const created = await WorkflowService.createButton({
        title: updated.name, icon: "bolt", triggers: [], context: { type: "global" },
        workflow: { id: updated.id }, isEnabled: true,
      });
      savedButtons = [...savedButtons, created];
      setSelectedButtonId(created.id);
    }
    // Existing linked buttons retain their distinct names, triggers, and contexts.
    setButtons(savedButtons);
    return updated;
  }, []);

  const handleWorkflowChange = useCallback((newWorkflow: Workflow) => {
    setWorkflow(newWorkflow);
    setPreflight(undefined);
    setStatus(null);
  }, []);

  const handleSelectWorkflow = useCallback(
    (id: string) => {
      const next = workflows.find((wf) => wf.id === id) ?? null;
      setWorkflow(next);
      setSelectedButtonId("");
      setPreflight(undefined);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set("workflowId", id);
      setSearchParams(nextParams, { replace: true });
      setStatus(null);
    },
    [searchParams, setSearchParams, workflows],
  );

  const handleCreateWorkflow = useCallback(() => {
    // A new draft must not be replaced by the previously selected URL subject.
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("workflowId");
      next.delete("id");
      return next;
    }, { replace: true });
    const now = Date.now();
    const newWorkflow: Workflow = {
      id: `wf_${now}`,
      name: "New Workflow",
      description: "",
      variables: [],
      ops: [
        {
          id: "op_start",
          kind: "assign",
          label: "Start",
          inputs: { value: { type: "literal", value: "" } },
        },
      ],
      entryOpId: "op_start",
    };
    setWorkflow(newWorkflow);
    setSelectedButtonId("");
    setPreflight(undefined);
    setStatus("New workflow created (unsaved)");
  }, [setSearchParams]);

  const handleSave = useCallback(async () => {
    if (!workflow || savingRef.current) return;
    const submitted = workflow;
    savingRef.current = true;
    setSaving(true);
    try {
      const validationResult = validateWorkflow(submitted);
      if (!validationResult.isValid) {
        setStatus("Fix validation errors before saving.");
        return;
      }
      const saved = await persistWorkflow(submitted);
      // Persistence completes asynchronously. Do not let an older save replace
      // edits or navigation that happened while that save was in flight.
      setWorkflow((current) =>
        current && matchesStoredWorkflow(current, submitted) ? saved : current,
      );
      setWorkflows((prev) => {
        const idx = prev.findIndex((w) => w.id === saved.id);
        if (idx === -1) return [saved, ...prev];
        const next = [...prev];
        next[idx] = saved;
        return next;
      });
      setStatus("Workflow saved.");
    } catch {
      setStatus("Save failed. The saved state could not be confirmed.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [persistWorkflow, workflow]);

  const handleInspect = (mode: "validate" | "simulate") => {
    if (!workflow) return;
    try {
      const result = inspectWorkflowDraft(workflow, mode);
      setPreflight(result);
      setStatus(`${mode === "validate" ? "Validation" : "Simulation"} ${result.valid ? "valid" : "invalid"}. No save, execution record, native session, or live effect was created.`);
    } catch { setStatus("Draft inspection failed. Nothing was saved or run."); }
  };

  const handleRun = async (trigger: HTMLButtonElement) => {
    if (!workflow || !selectedButtonId) {
      setStatus("Select a saved button before running live.");
      return;
    }
    try {
      const stored = await WorkflowService.getWorkflow(workflow.id);
      if (!matchesStoredWorkflow(workflow, stored)) {
        setStatus("Save changes before running live.");
        return;
      }
      const button = await WorkflowService.getButton(selectedButtonId);
      if (!button || button.workflow?.id !== workflow.id) {
        setStatus("Select a current saved button for this workflow.");
        return;
      }
      const expected = await deriveExecutableRevision(button, workflow);
      await coordinator.requestRun(button.id, timeoutMs, trigger, expected.revisionHash);
    } catch { setStatus("The saved subject could not be verified. Nothing ran."); }
  };

  if (loading) {
    return <div className="workflow-editor-page">Loading workflow…</div>;
  }
  if (!workflow) return <div className="workflow-editor-page" role="alert">{status ?? "No workflow could be loaded."}</div>;

  const renderVariableRow = (variable: Variable) => {
    const typeOptions: ValueType[] = [
      "string",
      "number",
      "boolean",
      "mouse_position",
      "image_snip",
      "file_path",
      "key_sequence",
    ];

    return (
      <div className="variables-row" key={variable.id}>
        <Input
          className="variables-input"
          value={variable.name}
          onValueChange={(value) =>
            handleUpdateVariable(variable.id, { name: value })
          }
          placeholder="Name"
          aria-label="Name"
        />
        <Select
          className="variables-select"
          aria-label="Variable type"
          options={typeOptions.map((opt) => ({ value: opt, label: opt }))}
          value={variable.type}
          onValueChange={(value) =>
            handleUpdateVariable(variable.id, { type: value as ValueType })
          }
        />
        <Input
          className="variables-input"
          value={
            variable.initialValue === undefined
              ? ""
              : String(variable.initialValue)
          }
          onValueChange={(value) =>
            handleUpdateVariable(variable.id, { initialValue:
              variable.type === "number" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) :
                variable.type === "boolean" && ["true", "false"].includes(value) ? value === "true" : value })
          }
          placeholder="Initial value"
          aria-label="Initial value"
        />
        <UiButton
          className="variables-remove"
          onClick={() => handleRemoveVariable(variable.id)}
        >
          Remove
        </UiButton>
      </div>
    );
  };

  return (
    <div className="workflow-editor-page">
      <header className="workflow-editor-header">
        <div className="workflow-editor-header__row">
          <h1>Workflow Editor</h1>
          <div className="workflow-editor-selector">
            <Select
              label="Workflow"
              options={workflows.map((wf) => ({
                value: wf.id,
                label: wf.name,
              }))}
              value={workflow.id}
              onValueChange={(value) => handleSelectWorkflow(String(value))}
            />
            <UiButton onClick={handleCreateWorkflow}>New</UiButton>
          </div>
        </div>
        <div className="workflow-editor-name">
          <Input
            value={workflow.name}
            onValueChange={(value) =>
              handleWorkflowChange({ ...workflow, name: value })
            }
            aria-label="Workflow name"
          />
        </div>
        <div className="workflow-editor-toolbar">
          <UiButton onClick={() => handleInspect("validate")}>Validate</UiButton>
          <UiButton onClick={() => handleInspect("simulate")}>Simulate</UiButton>
          <UiButton onClick={handleSave} disabled={saving}>{saving ? "Saving…" : "Save"}</UiButton>
          <UiButton disabled title="The exact-target native pause and resume path has not passed focus acceptance.">Step through unavailable</UiButton>
        </div>
        <div className="workflow-editor-live">
          <label>Saved button
            <select value={selectedButtonId} onChange={(event) => setSelectedButtonId(event.target.value)}>
              <option value="">Select a saved button</option>
              {buttons.filter((button) => button.workflow?.id === workflow.id).map((button) =>
                <option key={button.id} value={button.id}>{button.title}</option>)}
            </select>
          </label>
          <label>Live timeout
            <select value={timeoutMs} onChange={(event) => setTimeoutMs(Number(event.target.value))}>
              <option value={5000}>5 seconds</option><option value={15000}>15 seconds</option>
              <option value={30000}>30 seconds</option><option value={60000}>1 minute</option>
              <option value={120000}>2 minutes</option><option value={600000}>10 minutes</option>
            </select>
          </label>
          <UiButton disabled={!selectedButtonId || saving || snapshot.busyButtonIds.includes(selectedButtonId)}
            onClick={(event) => { void handleRun(event.currentTarget); }}>Run live</UiButton>
        </div>
        <p className="workflow-editor-step-note">Step through is unavailable until exact-target focus, pause, and resume are proven through the native boundary.</p>
        <SavedExecutionFeedback />
        {preflight ? <section className="workflow-preflight" aria-label="Draft inspection">
          <p>{preflight.hostVerification}</p>
          {preflight.validationIssues.length ? <ul>{preflight.validationIssues.map((issue, index) =>
            <li key={index}>{issue.code}: {issue.message}</li>)}</ul> : null}
          {preflight.mode === "simulate" && preflight.valid ? <>
            <p>{preflight.plannedOperations.length} planned operations. Paths are a plan; outputs are not captured or computed.</p>
            <ol>{preflight.plannedOperations.map((operation) =>
              <li key={operation.opId}>{operation.kind} — {operation.path}</li>)}</ol>
          </> : null}
        </section> : null}
        <div className="workflow-editor-capabilities" aria-live="polite">
          <strong>Required capabilities:</strong>{" "}
          {capabilitySummary.error
            ? `Unable to derive: ${capabilitySummary.error}`
            : capabilitySummary.capabilities.length > 0
              ? capabilitySummary.capabilities.join(", ")
              : "None"}
        </div>
        {status && <div role="status" className="workflow-editor-status">{status}</div>}
        {!validation.isValid && (
          <div className="workflow-editor-errors">
            {validation.workflowErrors.join("; ") ||
              "Validation errors present"}
          </div>
        )}
      </header>
      <div className="workflow-editor-panels">
        <div className="variables-panel">
          <div className="variables-panel__header">
            <h3>Variables</h3>
            <UiButton onClick={handleAddVariable}>Add Variable</UiButton>
          </div>
          {workflow.variables.length === 0 && (
            <div className="variables-empty">No variables defined yet.</div>
          )}
          {workflow.variables.map(renderVariableRow)}
        </div>
      </div>
      <div className="workflow-editor-canvas">
        <WorkflowGraphEditor
          key={workflow.id}
          workflow={workflow}
          onWorkflowChange={handleWorkflowChange}
          validation={validation}
        />
      </div>
    </div>
  );
}
