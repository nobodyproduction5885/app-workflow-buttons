import { useEffect, useState, ChangeEvent } from "react";
import type { WorkflowOp, Variable, ValueRef } from "../lib/core";
import { Button, Input, Select } from "../lib/platform-ui";
import "./OpPropertiesEditor.css";

type ValueRefKind = ValueRef["type"];

interface ValueRefEditorProps {
  fieldKey: string;
  value?: ValueRef;
  variables: Variable[];
  onChange: (key: string, value: ValueRef) => void;
  onRemove: (key: string) => void;
}

function ValueRefEditor({
  fieldKey,
  value,
  variables,
  onChange,
  onRemove,
}: ValueRefEditorProps) {
  const [type, setType] = useState<ValueRefKind>(value?.type ?? "literal");

  useEffect(() => {
    setType(value?.type ?? "literal");
  }, [value]);

  return (
    <div className="op-props__section">
      <div className="op-props__label-row">
        <label className="op-props__label">{fieldKey}</label>
        <Button className="op-props__remove" onClick={() => onRemove(fieldKey)}>
          Remove
        </Button>
      </div>
      <Select
        options={[
          { value: "literal", label: "Literal Value" },
          { value: "var", label: "Variable" },
          { value: "context", label: "Context" },
        ]}
        value={type}
        onValueChange={(newType: string) => {
          const nextType = newType as ValueRefKind;
          setType(nextType);
          if (nextType === "literal") {
            onChange(fieldKey, { type: "literal", value: "" });
          } else if (nextType === "var") {
            onChange(fieldKey, { type: "var", varId: variables[0]?.id ?? "" });
          } else {
            onChange(fieldKey, { type: "context", path: "" });
          }
        }}
      />
      {type === "literal" && (
        <Input
          type="text"
          value={value?.type === "literal" ? String(value.value ?? "") : ""}
          onChange={(e: ChangeEvent<HTMLInputElement>) =>
            onChange(fieldKey, { type: "literal", value: e.target.value })
          }
          placeholder="Enter value"
          aria-label="Literal value"
          className="op-props__input"
        />
      )}
      {type === "var" && (
        <Select
          options={variables.map((v) => ({ value: v.id, label: v.name }))}
          value={value?.type === "var" ? value.varId : ""}
          onValueChange={(varId: string) =>
            onChange(fieldKey, { type: "var", varId })
          }
        />
      )}
      {type === "context" && (
        <Input
          type="text"
          value={value?.type === "context" ? value.path : ""}
          onChange={(e: ChangeEvent<HTMLInputElement>) =>
            onChange(fieldKey, { type: "context", path: e.target.value })
          }
          placeholder="Context path (e.g. window.title)"
          aria-label="Context path"
          className="op-props__input"
        />
      )}
    </div>
  );
}

interface OpPropertiesEditorProps {
  op: WorkflowOp;
  variables: Variable[];
  allOps: WorkflowOp[];
  onChange: (updates: Partial<WorkflowOp>) => void;
  errors?: string[];
}

export function OpPropertiesEditor({
  op,
  variables,
  allOps,
  onChange,
  errors,
}: OpPropertiesEditorProps) {
  const [inputValues, setInputValues] = useState<Record<string, ValueRef>>(
    op.inputs || {},
  );
  const [outputValues, setOutputValues] = useState<Record<string, string>>(
    op.outputs || {},
  );
  const [newInputKey, setNewInputKey] = useState("");
  const [newOutputKey, setNewOutputKey] = useState("");

  useEffect(() => {
    setInputValues(op.inputs || {});
  }, [op.id, op.inputs]);

  useEffect(() => {
    setOutputValues(op.outputs || {});
  }, [op.id, op.outputs]);

  const handleInputChange = (key: string, valueRef: ValueRef) => {
    const newInputs = { ...inputValues, [key]: valueRef };
    setInputValues(newInputs);
    onChange({ inputs: newInputs });
  };

  const handleRemoveInput = (key: string) => {
    const rest = { ...inputValues };
    delete rest[key];
    setInputValues(rest);
    onChange({ inputs: rest });
  };

  const handleOutputChange = (key: string, varId: string) => {
    const newOutputs = { ...outputValues, [key]: varId };
    setOutputValues(newOutputs);
    onChange({ outputs: newOutputs });
  };

  const handleRemoveOutput = (key: string) => {
    const rest = { ...outputValues };
    delete rest[key];
    setOutputValues(rest);
    onChange({ outputs: rest });
  };

  const handleNextChange = (
    field: "next" | "nextTrue" | "nextFalse" | "nextLoop",
    opId: string | null,
  ) => {
    onChange({ [field]: opId });
  };

  const handleAddInputField = () => {
    const trimmed = newInputKey.trim();
    if (!trimmed || inputValues[trimmed]) return;
    handleInputChange(trimmed, { type: "literal", value: "" });
    setNewInputKey("");
  };

  const handleAddOutputField = () => {
    const trimmed = newOutputKey.trim();
    const defaultVar = variables[0]?.id ?? "";
    if (!trimmed || outputValues[trimmed] || !defaultVar) return;
    handleOutputChange(trimmed, defaultVar);
    setNewOutputKey("");
  };

  return (
    <div className="op-props">
      <h4>{op.kind.toUpperCase()} Operation</h4>

      <div className="op-props__section">
        <label className="op-props__label">Label</label>
        <Input
          type="text"
          value={op.label || ""}
          onValueChange={(value) => onChange({ label: value })}
          className="op-props__input"
          placeholder="Operation label"
          aria-label="Operation label"
        />
      </div>

      <h5>Inputs</h5>
      <div className="op-props__add-row">
        <Input
          type="text"
          value={newInputKey}
          onValueChange={setNewInputKey}
          className="op-props__input"
          placeholder="Input key (e.g. value)"
          aria-label="New input key"
        />
        <Button onClick={handleAddInputField}>Add input</Button>
      </div>
      {Object.keys(inputValues).map((key) => (
        <ValueRefEditor
          key={key}
          fieldKey={key}
          value={inputValues[key]}
          variables={variables}
          onChange={handleInputChange}
          onRemove={handleRemoveInput}
        />
      ))}

      <h5>Outputs</h5>
      <div className="op-props__add-row">
        <Input
          type="text"
          value={newOutputKey}
          onValueChange={setNewOutputKey}
          className="op-props__input"
          placeholder="Output key (e.g. result)"
          aria-label="New output key"
        />
        <Button
          onClick={handleAddOutputField}
          disabled={variables.length === 0}
        >
          Add output
        </Button>
      </div>
      {Object.keys(outputValues).map((key) => (
        <div key={key} className="op-props__section">
          <div className="op-props__label-row">
            <label className="op-props__label">{key}</label>
            <Button
              className="op-props__remove"
              onClick={() => handleRemoveOutput(key)}
            >
              Remove
            </Button>
          </div>
          <Select
            options={variables.map((v) => ({ value: v.id, label: v.name }))}
            value={outputValues[key] || ""}
            onValueChange={(varId: string) => handleOutputChange(key, varId)}
          />
        </div>
      ))}

      <h5>Connections</h5>
      <div className="op-props__section">
        <label className="op-props__label">Next</label>
        <Select
          options={[
            { value: "", label: "(none)" },
            ...allOps
              .filter((o) => o.id !== op.id)
              .map((o) => ({ value: o.id, label: o.label || o.id })),
          ]}
          value={op.next ?? ""}
          onValueChange={(val: string) => handleNextChange("next", val || null)}
        />
      </div>

      {(op.kind === "if" || op.kind === "for_each") && (
        <>
          <div className="op-props__section">
            <label className="op-props__label">Next True</label>
            <Select
              options={[
                { value: "", label: "(none)" },
                ...allOps
                  .filter((o) => o.id !== op.id)
                  .map((o) => ({ value: o.id, label: o.label || o.id })),
              ]}
              value={op.nextTrue ?? ""}
              onValueChange={(val: string) =>
                handleNextChange("nextTrue", val || null)
              }
            />
          </div>
          <div className="op-props__section">
            <label className="op-props__label">Next False</label>
            <Select
              options={[
                { value: "", label: "(none)" },
                ...allOps
                  .filter((o) => o.id !== op.id)
                  .map((o) => ({ value: o.id, label: o.label || o.id })),
              ]}
              value={op.nextFalse ?? ""}
              onValueChange={(val: string) =>
                handleNextChange("nextFalse", val || null)
              }
            />
          </div>
        </>
      )}

      {op.kind === "loop" && (
        <div className="op-props__section">
          <label className="op-props__label">Next Loop</label>
          <Select
            options={[
              { value: "", label: "(none)" },
              ...allOps
                .filter((o) => o.id !== op.id)
                .map((o) => ({ value: o.id, label: o.label || o.id })),
            ]}
            value={op.nextLoop ?? ""}
            onValueChange={(val: string) =>
              handleNextChange("nextLoop", val || null)
            }
          />
        </div>
      )}

      {errors && errors.length > 0 && (
        <div className="op-props__section">
          <span className="op-props__label">Validation</span>
          <ul className="op-props__error-list">
            {errors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
