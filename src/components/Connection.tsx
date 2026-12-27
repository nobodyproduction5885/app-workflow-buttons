interface ConnectionProps {
  from: { x: number; y: number };
  to: { x: number; y: number };
  type: "next" | "true" | "false" | "loop";
}

export function Connection({ from, to, type }: ConnectionProps) {
  const fromX = from.x + 180; // Right edge of source node
  const fromY = from.y + 40; // Center of source node
  const toX = to.x; // Left edge of target node
  const toY = to.y + 40; // Center of target node

  // Create a curved path
  const controlOffset = Math.abs(toX - fromX) * 0.3;

  const pathData = `M ${fromX} ${fromY} C ${fromX + controlOffset} ${fromY} ${toX - controlOffset} ${toY} ${toX} ${toY}`;

  const getStrokeColor = () => {
    switch (type) {
      case "next":
        return "#666";
      case "true":
        return "#28a745";
      case "false":
        return "#dc3545";
      case "loop":
        return "#ffc107";
      default:
        return "#666";
    }
  };

  return (
    <g className="connection">
      <path
        d={pathData}
        stroke={getStrokeColor()}
        strokeWidth={2}
        fill="none"
        markerEnd="url(#arrowhead)"
      />
      {/* Arrow marker */}
      <defs>
        <marker
          id="arrowhead"
          markerWidth="10"
          markerHeight="7"
          refX="9"
          refY="3.5"
          orient="auto"
        >
          <polygon points="0 0, 10 3.5, 0 7" fill={getStrokeColor()} />
        </marker>
      </defs>
    </g>
  );
}
