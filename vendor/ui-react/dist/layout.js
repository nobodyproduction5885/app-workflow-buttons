import { jsx as _jsx } from "react/jsx-runtime";
import { forwardRef } from "react";
import { cx } from "./utils.js";
export const Container = forwardRef(function Container({ size = "lg", padded = true, className, ...props }, ref) {
    return _jsx("div", { ref: ref, className: cx("nw-container", `nw-container--${size}`, padded && "nw-container--padded", className), ...props });
});
export const Stack = forwardRef(function Stack({ gap = 4, align = "stretch", className, style, ...props }, ref) {
    return (_jsx("div", { ref: ref, className: cx("nw-stack", className), style: { "--nw-stack-gap": `var(--nw-space-${gap})`, alignItems: align, ...style }, ...props }));
});
export const Inline = forwardRef(function Inline({ gap = 3, align = "center", justify = "start", wrap = true, className, style, ...props }, ref) {
    return (_jsx("div", { ref: ref, className: cx("nw-inline", className), style: {
            "--nw-inline-gap": `var(--nw-space-${gap})`,
            alignItems: align,
            justifyContent: justify,
            flexWrap: wrap ? "wrap" : "nowrap",
            ...style,
        }, ...props }));
});
export const Grid = forwardRef(function Grid({ columns = "auto", minimum = "14rem", gap = 4, className, style, ...props }, ref) {
    const template = columns === "auto" ? `repeat(auto-fit, minmax(min(100%, ${minimum}), 1fr))` : `repeat(${Math.max(1, columns)}, minmax(0, 1fr))`;
    return (_jsx("div", { ref: ref, className: cx("nw-grid", className), style: { gridTemplateColumns: template, gap: `var(--nw-space-${gap})`, ...style }, ...props }));
});
export const Spacer = ({ size = 4 }) => (_jsx("div", { "aria-hidden": "true", style: { blockSize: `var(--nw-space-${size})`, flex: "0 0 auto" } }));
export const Divider = forwardRef(function Divider({ className, ...props }, ref) {
    return _jsx("hr", { ref: ref, className: cx("nw-divider", className), ...props });
});
export const ScrollArea = forwardRef(function ScrollArea({ className, ...props }, ref) {
    return _jsx("div", { ref: ref, className: cx("nw-scroll-area", className), ...props });
});
