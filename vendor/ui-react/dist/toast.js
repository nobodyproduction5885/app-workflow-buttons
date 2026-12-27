import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { CloseIcon } from "@nobodyworld/ui-icons/CloseIcon";
import { cx } from "./utils.js";
const ToastContext = createContext(null);
export function ToastProvider({ children, maxToasts = 4, defaultDurationMs = 4_000 }) {
    const [toasts, setToasts] = useState([]);
    const providerId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
    const sequence = useRef(0);
    const dismissToast = useCallback((id) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);
    const pushToast = useCallback((options) => {
        sequence.current += 1;
        const id = `nw-toast-${providerId}-${sequence.current}`;
        const record = { ...options, id, durationMs: options.durationMs ?? defaultDurationMs };
        setToasts((current) => [...current, record].slice(-Math.max(1, maxToasts)));
        return id;
    }, [defaultDurationMs, maxToasts]);
    const value = useMemo(() => ({ pushToast, dismissToast }), [dismissToast, pushToast]);
    return _jsxs(ToastContext.Provider, { value: value, children: [children, _jsx(ToastViewport, { toasts: toasts, onDismiss: dismissToast })] });
}
export function useToast() {
    const context = useContext(ToastContext);
    if (!context)
        throw new Error("useToast must be used inside ToastProvider");
    return context;
}
function ToastItem({ toast, onDismiss }) {
    const dismissRef = useRef(onDismiss);
    dismissRef.current = onDismiss;
    useEffect(() => {
        if (!toast.durationMs || toast.durationMs <= 0)
            return undefined;
        const timer = window.setTimeout(() => dismissRef.current(toast.id), toast.durationMs);
        return () => window.clearTimeout(timer);
    }, [toast.durationMs, toast.id]);
    return (_jsxs("div", { className: cx("nw-toast", `nw-toast--${toast.variant ?? "info"}`), role: toast.variant === "error" ? "alert" : "status", children: [_jsxs("div", { className: "nw-toast__content", children: [_jsx("strong", { children: toast.title }), toast.message ? _jsx("p", { children: toast.message }) : null] }), _jsx("button", { type: "button", className: "nw-toast__close", "aria-label": "Dismiss notification", onClick: () => onDismiss(toast.id), children: _jsx(CloseIcon, {}) })] }));
}
export function ToastViewport({ toasts, onDismiss }) {
    return _jsx("div", { className: "nw-toast-viewport", "aria-label": "Notifications", children: toasts.map((toast) => _jsx(ToastItem, { toast: toast, onDismiss: onDismiss }, toast.id)) });
}
