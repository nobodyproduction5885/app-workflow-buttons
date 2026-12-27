import type { MouseEvent as ReactMouseEvent, ChangeEvent } from "react";
import type { WorkflowOp } from "../lib/core";
import "./OpNode.css";

interface OpNodeProps {
  op: WorkflowOp;
  position: { x: number; y: number };
  isSelected: boolean;
  onSelect: () => void;
  onDragStart: (event: ReactMouseEvent) => void;
  onChange: (updates: Partial<WorkflowOp>) => void;
  hasErrors?: boolean;
}

export function OpNode({
  op,
  position,
  isSelected,
  onSelect,
  onDragStart,
  onChange,
  hasErrors,
}: OpNodeProps) {
  const handleMouseDown = (event: ReactMouseEvent) => {
    onSelect();
    onDragStart(event);
  };

  const handleLabelChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange({ label: event.target.value });
  };

  return (
    <g
      className={`op-node ${isSelected ? "selected" : ""} ${hasErrors ? "has-errors" : ""}`}
      transform={`translate(${position.x}, ${position.y})`}
      onMouseDown={handleMouseDown}
    >
      {/* Node background */}
      <rect
        x={0}
        y={0}
        width={180}
        height={80}
        rx={8}
        fill="white"
        stroke={isSelected ? "#007acc" : "#ccc"}
        strokeWidth={isSelected ? 2 : 1}
      />

      {/* Node header */}
      <rect
        x={0}
        y={0}
        width={180}
        height={24}
        rx={8}
        fill="#f0f0f0"
        stroke={isSelected ? "#007acc" : "#ccc"}
        strokeWidth={isSelected ? 2 : 1}
      />

      {/* Op kind */}
      <text x={8} y={16} fontSize="12" fontWeight="bold" fill="#333">
        {op.kind.toUpperCase()}
      </text>

      {/* Op label */}
      <foreignObject x={8} y={28} width={164} height={20}>
        <input
          type="text"
          value={op.label || ""}
          onChange={handleLabelChange}
          className="op-node-label-input"
          placeholder="Label"
        />
      </foreignObject>

      {/* Connection points */}
      <circle
        cx={0}
        cy={40}
        r={4}
        fill="#666"
        className="connection-point input-point"
      />
      <circle
        cx={180}
        cy={40}
        r={4}
        fill="#666"
        className="connection-point output-point"
      />
    </g>
  );
}
