import { useState, useCallback, useRef, useEffect } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { Workflow, WorkflowOp, OpId, OpKind, ValueRef } from "../lib/core";
import { OP_METADATA } from "../lib/core/op-metadata";
import { OpNode } from "./OpNode";
import { Connection } from "./Connection";
import { OpPropertiesEditor } from "./OpPropertiesEditor";
import "./WorkflowGraphEditor.css";
import type { WorkflowValidationResult } from "../lib/core/workflow-schema";

interface WorkflowGraphEditorProps {
  workflow: Workflow;
  onWorkflowChange: (workflow: Workflow) => void;
  validation?: Pick<WorkflowValidationResult, "opErrors" | "workflowErrors">;
}

interface NodePosition {
  x: number;
  y: number;
}

interface NodePositions {
  [opId: string]: NodePosition;
}

const EXTRA_OP_KINDS: OpKind[] = [
  "assign",
  "wait",
  "noop",
  "for_each",
  "move_mouse_to_icon",
];

const AVAILABLE_OP_KINDS: OpKind[] = Array.from(
  new Set<OpKind>([...EXTRA_OP_KINDS, ...OP_METADATA.map((op) => op.kind)]),
);

const OP_LABELS = new Map(
  OP_METADATA.map((meta) => [meta.kind, meta.label] as const),
);

export function WorkflowGraphEditor({
  workflow,
  onWorkflowChange,
  validation,
}: WorkflowGraphEditorProps) {
  const [nodePositions, setNodePositions] = useState<NodePositions>(() => {
    // Initialize positions in a grid layout
    const positions: NodePositions = {};
    workflow.ops.forEach((op, index) => {
      const saved = workflow.layout?.[op.id];
      positions[op.id] = saved ?? {
        x: 100 + (index % 3) * 250,
        y: 100 + Math.floor(index / 3) * 150,
      };
    });
    return positions;
  });

  const opErrors = validation?.opErrors ?? {};
  const workflowErrors = validation?.workflowErrors ?? [];

  const [selectedOpId, setSelectedOpId] = useState<OpId | null>(null);
  const [linkingFrom, setLinkingFrom] = useState<OpId | null>(null);
  const [linkType, setLinkType] = useState<
    "next" | "nextTrue" | "nextFalse" | "nextLoop"
  >("next");
  const [draggingOpId, setDraggingOpId] = useState<OpId | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [newOpKind, setNewOpKind] = useState<OpKind>(
    AVAILABLE_OP_KINDS[0] ?? "assign",
  );
  const svgRef = useRef<SVGSVGElement>(null);

  const handleNodeDragStart = useCallback(
    (opId: OpId, event: ReactMouseEvent) => {
      const rect = (event.target as HTMLElement).getBoundingClientRect();
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      setDraggingOpId(opId);
      setDragOffset({ x: offsetX, y: offsetY });
    },
    [],
  );

  const handleMouseMove = useCallback(
    (event: MouseEvent) => {
      if (!draggingOpId || !svgRef.current) return;

      const svgRect = svgRef.current.getBoundingClientRect();
      const newX = event.clientX - svgRect.left - dragOffset.x;
      const newY = event.clientY - svgRect.top - dragOffset.y;

      setNodePositions((prev) => ({
        ...prev,
        [draggingOpId]: { x: newX, y: newY },
      }));
    },
    [draggingOpId, dragOffset],
  );

  const handleMouseUp = useCallback(() => {
    if (draggingOpId) {
      const layout: Workflow["layout"] = Object.fromEntries(
        Object.entries(nodePositions).map(([opId, pos]) => [opId, { ...pos }]),
      );
      onWorkflowChange({ ...workflow, layout });
    }
    setDraggingOpId(null);
  }, [draggingOpId, nodePositions, onWorkflowChange, workflow]);

  useEffect(() => {
    const nextPositions: NodePositions = { ...nodePositions };
    workflow.ops.forEach((op, index) => {
      if (!nextPositions[op.id]) {
        const saved = workflow.layout?.[op.id];
        nextPositions[op.id] = saved ?? {
          x: 100 + (index % 3) * 250,
          y: 100 + Math.floor(index / 3) * 150,
        };
      }
    });
    setNodePositions(nextPositions);
  }, [workflow.layout, workflow.ops]);

  useEffect(() => {
    if (draggingOpId) {
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      return () => {
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", handleMouseUp);
      };
    }
  }, [draggingOpId, handleMouseMove, handleMouseUp]);

  useEffect(() => {
    setNodePositions((prev) => {
      const next: NodePositions = { ...prev };
      workflow.ops.forEach((op, idx) => {
        if (!next[op.id]) {
          next[op.id] = {
            x: 120 + (idx % 3) * 260,
            y: 120 + Math.floor(idx / 3) * 160,
          };
        }
      });
      Object.keys(next).forEach((id) => {
        if (!workflow.ops.find((op) => op.id === id)) {
          delete next[id];
        }
      });
      return next;
    });
  }, [workflow.ops]);

  const handleOpChange = useCallback(
    (opId: OpId, updates: Partial<WorkflowOp>) => {
      const newWorkflow = {
        ...workflow,
        ops: workflow.ops.map((op) =>
          op.id === opId ? { ...op, ...updates } : op,
        ),
      };
      onWorkflowChange(newWorkflow);
    },
    [workflow, onWorkflowChange],
  );

  const handleOpSelect = useCallback(
    (opId: OpId) => {
      if (linkingFrom) {
        if (linkingFrom === opId) {
          setLinkingFrom(null);
          return;
        }
        handleOpChange(linkingFrom, { [linkType]: opId });
        setLinkingFrom(null);
        setSelectedOpId(opId);
        return;
      }
      setSelectedOpId(opId);
    },
    [handleOpChange, linkType, linkingFrom],
  );

  const handleAddOp = useCallback(
    (kind: OpKind) => {
      const newOpId = `op_${Date.now()}`;
      const meta = OP_METADATA.find((m) => m.kind === kind);
      const defaultInputs: WorkflowOp["inputs"] =
        meta?.inputs?.reduce<Record<string, ValueRef>>((acc, input) => {
          if (input.required) acc[input.name] = { type: "literal", value: "" };
          return acc;
        }, {}) ?? {};

      const defaultInputHints: Partial<
        Record<OpKind, Record<string, ValueRef>>
      > = {
        assign: { value: { type: "literal", value: "" } },
        if: { condition: { type: "literal", value: true } },
        wait: { ms: { type: "literal", value: 1000 } },
        vision_click: { target: { type: "literal", value: "" } },
        find_image: { target: { type: "literal", value: "" } },
        move_mouse_to_icon: { target: { type: "literal", value: "" } },
      };

      Object.entries(defaultInputHints[kind] ?? {}).forEach(([key, value]) => {
        if (!defaultInputs[key]) defaultInputs[key] = value;
      });

      const newOp: WorkflowOp = {
        id: newOpId,
        kind,
        label: meta?.label ?? `${kind} operation`,
        inputs: Object.keys(defaultInputs).length ? defaultInputs : undefined,
      };

      const defaultPos = { x: 200, y: 200 } as const;
      const layout: Workflow["layout"] = {
        ...(workflow.layout ?? {}),
        [newOpId]: defaultPos,
      };

      const newWorkflow = {
        ...workflow,
        layout,
        ops: [...workflow.ops, newOp],
      };

      setNodePositions((prev) => ({
        ...prev,
        [newOpId]: defaultPos,
      }));

      onWorkflowChange(newWorkflow);
    },
    [workflow, onWorkflowChange],
  );

  const handleDeleteSelected = useCallback(() => {
    if (!selectedOpId) return;
    const remainingOps = workflow.ops.filter((op) => op.id !== selectedOpId);
    const sanitized = remainingOps.map((op) => ({
      ...op,
      next: op.next === selectedOpId ? null : op.next,
      nextTrue: op.nextTrue === selectedOpId ? null : op.nextTrue,
      nextFalse: op.nextFalse === selectedOpId ? null : op.nextFalse,
      nextLoop: op.nextLoop === selectedOpId ? null : op.nextLoop,
    }));
    const nextEntry =
      workflow.entryOpId === selectedOpId && sanitized[0]
        ? sanitized[0].id
        : workflow.entryOpId;
    setSelectedOpId(null);
    setLinkingFrom(null);
    onWorkflowChange({
      ...workflow,
      ops: sanitized,
      entryOpId: nextEntry ?? "",
    });
    setNodePositions((prev) => {
      const next = { ...prev };
      delete next[selectedOpId];
      return next;
    });
  }, [onWorkflowChange, selectedOpId, workflow]);

  const handleSetEntry = useCallback(() => {
    if (!selectedOpId) return;
    onWorkflowChange({ ...workflow, entryOpId: selectedOpId });
  }, [onWorkflowChange, selectedOpId, workflow]);

  const handleStartLink = useCallback(
    (type: "next" | "nextTrue" | "nextFalse" | "nextLoop") => {
      if (!selectedOpId) return;
      setLinkType(type);
      setLinkingFrom(selectedOpId);
    },
    [selectedOpId],
  );

  const handleCancelLink = useCallback(() => {
    setLinkingFrom(null);
  }, []);

  const connections: Array<{
    from: OpId;
    to: OpId;
    type: "next" | "true" | "false" | "loop";
  }> = [];

  workflow.ops.forEach((op) => {
    if (op.next) {
      connections.push({ from: op.id, to: op.next, type: "next" });
    }
    if (op.nextTrue) {
      connections.push({ from: op.id, to: op.nextTrue, type: "true" });
    }
    if (op.nextFalse) {
      connections.push({ from: op.id, to: op.nextFalse, type: "false" });
    }
    if (op.nextLoop) {
      connections.push({ from: op.id, to: op.nextLoop, type: "loop" });
    }
  });

  return (
    <div className="workflow-graph-editor">
      <div className="workflow-toolbar">
        <div className="workflow-toolbar__group">
          <select
            value={newOpKind}
            aria-label="Operation kind"
            onChange={(e) => setNewOpKind(e.target.value as OpKind)}
          >
            {AVAILABLE_OP_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {OP_LABELS.get(kind) ?? kind}
              </option>
            ))}
          </select>
          <button onClick={() => handleAddOp(newOpKind)}>Add Op</button>
        </div>
        <div className="workflow-toolbar__group">
          <label>Selected operation
            <select aria-label="Selected operation" value={selectedOpId ?? ""}
              onChange={(event) => event.target.value ? handleOpSelect(event.target.value) : setSelectedOpId(null)}>
              <option value="">Select an operation</option>
              {workflow.ops.map((op) => <option key={op.id} value={op.id}>{op.label || op.kind} ({op.id})</option>)}
            </select>
          </label>
          <button onClick={handleSetEntry} disabled={!selectedOpId}>
            Set as Entry
          </button>
          <button onClick={handleDeleteSelected} disabled={!selectedOpId}>
            Delete Op
          </button>
        </div>
        <div className="workflow-toolbar__group">
          <button
            disabled={!selectedOpId}
            onClick={() => handleStartLink("next")}
          >
            Link Next
          </button>
          <button
            disabled={!selectedOpId}
            onClick={() => handleStartLink("nextTrue")}
          >
            Link True
          </button>
          <button
            disabled={!selectedOpId}
            onClick={() => handleStartLink("nextFalse")}
          >
            Link False
          </button>
          <button
            disabled={!selectedOpId}
            onClick={() => handleStartLink("nextLoop")}
          >
            Link Loop
          </button>
          {linkingFrom && (
            <button onClick={handleCancelLink}>Cancel Link</button>
          )}
        </div>
        <span className="workflow-toolbar__entry">
          Entry: {workflow.entryOpId}
        </span>
        {linkingFrom && (
          <div className="workflow-toolbar__status">
            Linking from {linkingFrom} ({linkType}) — click a target op
          </div>
        )}
      </div>
      {workflowErrors.length > 0 && (
        <div className="workflow-errors-banner">
          <strong>Workflow validation issues:</strong>
          <ul>
            {workflowErrors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="workflow-canvas">
        <svg ref={svgRef} className="workflow-svg"
          style={{ minWidth: "100%", width: Math.max(640, ...Object.values(nodePositions).map(position => position.x + 240)),
            height: Math.max(360, ...Object.values(nodePositions).map(position => position.y + 160)) }}>
          {/* Render connections first so they appear behind nodes */}
          {connections.map(({ from, to, type }) => {
            const fromPos = nodePositions[from];
            const toPos = nodePositions[to];
            if (!fromPos || !toPos) return null;

            return (
              <Connection
                key={`${from}-${to}-${type}`}
                from={fromPos}
                to={toPos}
                type={type}
              />
            );
          })}

          {/* Render nodes */}
          {workflow.ops.map((op) => {
            const position = nodePositions[op.id];
            if (!position) return null;

            return (
              <OpNode
                key={op.id}
                op={op}
                position={position}
                isSelected={selectedOpId === op.id}
                hasErrors={(opErrors[op.id] ?? []).length > 0}
                onSelect={() => handleOpSelect(op.id)}
                onDragStart={(e) => handleNodeDragStart(op.id, e)}
                onChange={(updates) => handleOpChange(op.id, updates)}
              />
            );
          })}
        </svg>
      </div>
      {selectedOpId && (
        <div className="workflow-properties-panel">
          <h3>Properties</h3>
          <OpPropertiesEditor
            op={workflow.ops.find((op) => op.id === selectedOpId)!}
            variables={workflow.variables}
            allOps={workflow.ops}
            onChange={(updates) => handleOpChange(selectedOpId, updates)}
            errors={opErrors[selectedOpId]}
          />
        </div>
      )}
    </div>
  );
}
