import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "@nobodyworld/ui-icons/CloseIcon";
import { Button, IconButton } from "./forms.js";
import { cx } from "./utils.js";
const focusableSelector = ["button:not([disabled])", "a[href]", "input:not([disabled])", "select:not([disabled])", "textarea:not([disabled])", "[tabindex]:not([tabindex='-1'])"].join(",");
export function Dialog({ open, onOpenChange, title, description, children, footer, size = "md", closeLabel = "Close dialog", closeOnBackdrop = true, closeOnEscape = true, initialFocusRef, className, }) {
    const titleId = useId();
    const descriptionId = useId();
    const contentRef = useRef(null);
    useEffect(() => {
        if (!open || typeof document === "undefined")
            return undefined;
        const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const content = contentRef.current;
        const initial = initialFocusRef?.current ?? content?.querySelector(focusableSelector) ?? content;
        queueMicrotask(() => initial?.focus());
        const handleKeyDown = (event) => {
            if (event.key === "Escape" && closeOnEscape) {
                event.preventDefault();
                onOpenChange(false);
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
            document.removeEventListener("keydown", handleKeyDown);
            document.body.style.overflow = originalOverflow;
            queueMicrotask(() => previouslyFocused?.focus());
        };
    }, [closeOnEscape, initialFocusRef, onOpenChange, open]);
    if (!open || typeof document === "undefined")
        return null;
    return createPortal(_jsxs("div", { className: "nw-dialog-layer", role: "presentation", children: [_jsx("div", { className: "nw-dialog__backdrop", "aria-hidden": "true", onMouseDown: () => { if (closeOnBackdrop)
                    onOpenChange(false); } }), _jsxs("div", { ref: contentRef, role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, "aria-describedby": description ? descriptionId : undefined, tabIndex: -1, className: cx("nw-dialog", `nw-dialog--${size}`, className), children: [_jsxs("header", { className: "nw-dialog__header", children: [_jsxs("div", { children: [_jsx("h2", { id: titleId, children: title }), description ? _jsx("p", { id: descriptionId, children: description }) : null] }), _jsx(IconButton, { variant: "ghost", size: "sm", label: closeLabel, icon: _jsx(CloseIcon, {}), onClick: () => onOpenChange(false) })] }), _jsx("div", { className: "nw-dialog__body", children: children }), footer ? _jsx("footer", { className: "nw-dialog__footer", children: footer }) : null] })] }), document.body);
}
export function ConfirmationDialog({ body, confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false, onConfirm, onOpenChange, ...props }) {
    const [working, setWorking] = useState(false);
    const confirm = async () => {
        setWorking(true);
        try {
            await onConfirm();
            onOpenChange(false);
        }
        finally {
            setWorking(false);
        }
    };
    return (_jsx(Dialog, { ...props, onOpenChange: onOpenChange, footer: _jsxs(_Fragment, { children: [_jsx(Button, { variant: "secondary", onClick: () => onOpenChange(false), disabled: working, children: cancelLabel }), _jsx(Button, { variant: danger ? "danger" : "primary", loading: working, onClick: () => void confirm(), children: confirmLabel })] }), children: body }));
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
