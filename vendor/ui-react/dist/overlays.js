import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "@nobodyworld/ui-icons/CloseIcon";
import { Button, IconButton } from "./forms.js";
import { cx } from "./utils.js";
const focusableSelector = ["button:not([disabled])", "a[href]", "input:not([disabled])", "select:not([disabled])", "textarea:not([disabled])", "[tabindex]:not([tabindex='-1'])"].join(",");
function reportUnhandledConfirmError(error) {
    queueMicrotask(() => {
        const reportError = globalThis.reportError;
        if (typeof reportError === "function") {
            reportError(error);
            return;
        }
        throw error;
    });
}
export function Dialog({ open, onOpenChange, title, description, children, footer, size = "md", closeLabel = "Close dialog", closeOnBackdrop = true, closeOnEscape = true, initialFocusRef, className, }) {
    const titleId = useId();
    const descriptionId = useId();
    const contentRef = useRef(null);
    const onOpenChangeRef = useRef(onOpenChange);
    const closeOnEscapeRef = useRef(closeOnEscape);
    const initialFocusRefRef = useRef(initialFocusRef);
    onOpenChangeRef.current = onOpenChange;
    closeOnEscapeRef.current = closeOnEscape;
    initialFocusRefRef.current = initialFocusRef;
    const requestClose = () => onOpenChangeRef.current(false);
    useEffect(() => {
        if (!open || typeof document === "undefined")
            return undefined;
        let active = true;
        const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const content = contentRef.current;
        const initial = initialFocusRefRef.current?.current ?? content?.querySelector(focusableSelector) ?? content;
        queueMicrotask(() => {
            if (active)
                initial?.focus();
        });
        const handleKeyDown = (event) => {
            if (event.key === "Escape" && closeOnEscapeRef.current) {
                event.preventDefault();
                onOpenChangeRef.current(false);
                return;
            }
            if (event.key !== "Tab" || !content)
                return;
            const focusable = [...content.querySelectorAll(focusableSelector)];
            if (focusable.length === 0) {
                event.preventDefault();
                content.focus();
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            }
            else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        };
        document.addEventListener("keydown", handleKeyDown);
        const originalOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            active = false;
            document.removeEventListener("keydown", handleKeyDown);
            document.body.style.overflow = originalOverflow;
            queueMicrotask(() => {
                if (previouslyFocused?.isConnected)
                    previouslyFocused.focus();
            });
        };
    }, [open]);
    if (!open || typeof document === "undefined")
        return null;
    return createPortal(_jsxs("div", { className: "nw-dialog-layer", role: "presentation", children: [_jsx("div", { className: "nw-dialog__backdrop", "aria-hidden": "true", onMouseDown: () => { if (closeOnBackdrop)
                    requestClose(); } }), _jsxs("div", { ref: contentRef, role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, "aria-describedby": description ? descriptionId : undefined, tabIndex: -1, className: cx("nw-dialog", `nw-dialog--${size}`, className), children: [_jsxs("header", { className: "nw-dialog__header", children: [_jsxs("div", { children: [_jsx("h2", { id: titleId, children: title }), description ? _jsx("p", { id: descriptionId, children: description }) : null] }), _jsx(IconButton, { variant: "ghost", size: "sm", label: closeLabel, icon: _jsx(CloseIcon, {}), onClick: requestClose })] }), _jsx("div", { className: "nw-dialog__body", children: children }), footer ? _jsx("footer", { className: "nw-dialog__footer", children: footer }) : null] })] }), document.body);
}
export function ConfirmationDialog({ body, confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false, onConfirm, onConfirmError, allowDismissWhilePending = false, onOpenChange, open, ...props }) {
    const [working, setWorking] = useState(false);
    const mountedRef = useRef(true);
    const inFlightRef = useRef(null);
    const onConfirmRef = useRef(onConfirm);
    const onConfirmErrorRef = useRef(onConfirmError);
    const onOpenChangeRef = useRef(onOpenChange);
    const allowDismissWhilePendingRef = useRef(allowDismissWhilePending);
    const openRef = useRef(open);
    const openLifecycleRef = useRef({ open, generation: 0 });
    onConfirmRef.current = onConfirm;
    onConfirmErrorRef.current = onConfirmError;
    onOpenChangeRef.current = onOpenChange;
    allowDismissWhilePendingRef.current = allowDismissWhilePending;
    openRef.current = open;
    if (openLifecycleRef.current.open !== open) {
        openLifecycleRef.current = {
            open,
            generation: open ? openLifecycleRef.current.generation + 1 : openLifecycleRef.current.generation,
        };
    }
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const requestOpenChange = (nextOpen) => {
        if (!nextOpen && inFlightRef.current && !allowDismissWhilePendingRef.current)
            return;
        onOpenChangeRef.current(nextOpen);
    };
    const confirm = async () => {
        if (inFlightRef.current)
            return;
        const operation = {};
        const generation = openLifecycleRef.current.generation;
        inFlightRef.current = operation;
        setWorking(true);
        try {
            await onConfirmRef.current();
            if (mountedRef.current
                && inFlightRef.current === operation
                && openRef.current
                && openLifecycleRef.current.generation === generation) {
                onOpenChangeRef.current(false);
            }
        }
        catch (error) {
            const handler = onConfirmErrorRef.current;
            if (handler)
                handler(error);
            else
                reportUnhandledConfirmError(error);
        }
        finally {
            if (inFlightRef.current === operation)
                inFlightRef.current = null;
            if (mountedRef.current)
                setWorking(false);
        }
    };
    return (_jsx(Dialog, { ...props, open: open, onOpenChange: requestOpenChange, footer: _jsxs(_Fragment, { children: [_jsx(Button, { variant: "secondary", onClick: () => requestOpenChange(false), disabled: working && !allowDismissWhilePending, children: cancelLabel }), _jsx(Button, { variant: danger ? "danger" : "primary", loading: working, onClick: () => void confirm(), children: confirmLabel })] }), children: body }));
}
export function Drawer({ side = "right", width = "md", className, ...props }) {
    return _jsx(Dialog, { ...props, className: cx("nw-drawer", `nw-drawer--${side}`, `nw-drawer--${width}`, className) });
}
export function Tooltip({ content, children, placement = "top", delayMs = 250 }) {
    const id = useId();
    const [visible, setVisible] = useState(false);
    const timer = useRef(undefined);
    const show = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setVisible(true), delayMs); };
    const hide = () => { window.clearTimeout(timer.current); setVisible(false); };
    useEffect(() => () => window.clearTimeout(timer.current), []);
    if (!isValidElement(children))
        return children;
    const describedBy = visible ? id : children.props["aria-describedby"];
    const child = cloneElement(children, {
        ...(describedBy === undefined ? {} : { "aria-describedby": describedBy }),
        onMouseEnter: (event) => { children.props.onMouseEnter?.(event); show(); },
        onMouseLeave: (event) => { children.props.onMouseLeave?.(event); hide(); },
        onFocus: (event) => { children.props.onFocus?.(event); show(); },
        onBlur: (event) => { children.props.onBlur?.(event); hide(); },
    });
    return _jsxs("span", { className: "nw-tooltip-anchor", children: [child, visible ? _jsx("span", { id: id, role: "tooltip", className: cx("nw-tooltip", `nw-tooltip--${placement}`), children: content }) : null] });
}
