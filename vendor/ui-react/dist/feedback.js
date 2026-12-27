import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Component, forwardRef } from "react";
import { cx } from "./utils.js";
export const Alert = forwardRef(function Alert({ variant = "info", title, actions, children, className, ...props }, ref) {
    return (_jsxs("div", { ref: ref, role: variant === "error" ? "alert" : "status", className: cx("nw-alert", `nw-alert--${variant}`, className), ...props, children: [_jsxs("div", { className: "nw-alert__content", children: [title ? _jsx("strong", { className: "nw-alert__title", children: title }) : null, _jsx("div", { children: children })] }), actions ? _jsx("div", { className: "nw-alert__actions", children: actions }) : null] }));
});
export const Badge = forwardRef(function Badge({ variant = "neutral", className, ...props }, ref) {
    return _jsx("span", { ref: ref, className: cx("nw-badge", `nw-badge--${variant}`, className), ...props });
});
export const StatusIndicator = forwardRef(function StatusIndicator({ status, label, className, ...props }, ref) {
    return _jsxs("span", { ref: ref, className: cx("nw-status", `nw-status--${status}`, className), ...props, children: [_jsx("span", { className: "nw-status__dot", "aria-hidden": "true" }), label] });
});
export const Spinner = ({ label = "Loading", size = "md" }) => (_jsx("span", { className: cx("nw-spinner", `nw-spinner--${size}`), role: "status", children: _jsx("span", { className: "nw-sr-only", children: label }) }));
export const Skeleton = forwardRef(function Skeleton({ className, ...props }, ref) {
    return _jsx("span", { ref: ref, "aria-hidden": "true", className: cx("nw-skeleton", className), ...props });
});
export const ProgressBar = forwardRef(function ProgressBar({ value, max = 100, label, className, ...props }, ref) {
    const normalizedMax = Number.isFinite(max) && max > 0 ? max : 100;
    const bounded = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), normalizedMax);
    const percent = (bounded / normalizedMax) * 100;
    return (_jsxs("div", { ref: ref, className: cx("nw-progress", className), ...props, children: [_jsxs("div", { className: "nw-progress__label", children: [_jsx("span", { children: label }), _jsxs("span", { children: [Math.round(percent), "%"] })] }), _jsx("div", { className: "nw-progress__track", role: "progressbar", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": normalizedMax, "aria-valuenow": bounded, children: _jsx("span", { className: "nw-progress__value", style: { inlineSize: `${percent}%` } }) })] }));
});
function StateSurface({ title, description, icon, action, variant = "neutral" }) {
    return (_jsxs("section", { className: cx("nw-state", `nw-state--${variant}`), children: [icon ? _jsx("div", { className: "nw-state__icon", "aria-hidden": "true", children: icon }) : null, _jsx("h2", { className: "nw-state__title", children: title }), description ? _jsx("p", { className: "nw-state__description", children: description }) : null, action ? _jsx("div", { className: "nw-state__action", children: action }) : null] }));
}
export const EmptyState = (props) => _jsx(StateSurface, { ...props });
export const ErrorState = (props) => _jsx(StateSurface, { ...props, variant: "error" });
export const OfflineState = (props) => _jsx(StateSurface, { ...props, variant: "offline" });
export const LoadingState = ({ title = "Loading", description }) => (_jsx(StateSurface, { title: title, description: description, icon: _jsx(Spinner, { label: "", size: "lg" }) }));
export class ErrorBoundary extends Component {
    state = { error: null };
    static getDerivedStateFromError(error) { return { error }; }
    componentDidCatch(error, info) { this.props.onError?.(error, info); }
    render() {
        if (!this.state.error)
            return this.props.children;
        if (typeof this.props.fallback === "function")
            return this.props.fallback(this.state.error);
        return this.props.fallback ?? _jsx(ErrorState, { title: "Something went wrong", description: this.state.error.message });
    }
}
