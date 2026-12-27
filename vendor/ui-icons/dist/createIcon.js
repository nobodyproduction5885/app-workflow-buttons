import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { forwardRef, useId } from "react";
export function createIcon(displayName, content) {
    const Component = forwardRef(function Icon({ size = 20, title, decorative = title === undefined, strokeWidth = 2, ...props }, ref) {
        const titleId = useId();
        return (_jsxs("svg", { ref: ref, viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", strokeWidth: strokeWidth, strokeLinecap: "round", strokeLinejoin: "round", focusable: "false", "aria-hidden": decorative ? "true" : undefined, "aria-labelledby": !decorative && title ? titleId : undefined, role: !decorative ? "img" : undefined, ...props, children: [!decorative && title ? _jsx("title", { id: titleId, children: title }) : null, content] }));
    });
    Component.displayName = displayName;
    return Component;
}
