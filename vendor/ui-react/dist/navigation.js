import { jsx as _jsx } from "react/jsx-runtime";
import {} from "react";
import { cx } from "./utils.js";
export function Tabs({ items, activeId, onChange, ariaLabel, className, idPrefix = "nw-tabs" }) {
    const handleKeyDown = (event, currentId) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
            return;
        event.preventDefault();
        const enabled = items.filter((item) => !item.disabled);
        if (enabled.length === 0)
            return;
        const current = Math.max(0, enabled.findIndex((item) => item.id === currentId));
        const targetIndex = event.key === "Home" ? 0 : event.key === "End" ? enabled.length - 1 : event.key === "ArrowRight" ? (current + 1) % enabled.length : (current - 1 + enabled.length) % enabled.length;
        const target = enabled[targetIndex];
        if (!target)
            return;
        onChange(target.id);
        const buttons = event.currentTarget.parentElement?.querySelectorAll("[role='tab']");
        [...(buttons ?? [])].find((button) => button.dataset["tabId"] === target.id)?.focus();
    };
    return (_jsx("div", { className: cx("nw-tabs", className), role: "tablist", "aria-label": ariaLabel, children: items.map((item) => {
            const active = item.id === activeId;
            return _jsx("button", { id: `${idPrefix}-tab-${item.id}`, "data-tab-id": item.id, type: "button", role: "tab", "aria-selected": active, "aria-controls": `${idPrefix}-panel-${item.id}`, tabIndex: active ? 0 : -1, disabled: item.disabled, className: cx("nw-tab", active && "nw-tab--active"), onClick: () => onChange(item.id), onKeyDown: (event) => handleKeyDown(event, item.id), children: item.label }, item.id);
        }) }));
}
export function TabPanel({ id, activeId, children, className, idPrefix = "nw-tabs" }) {
    return _jsx("section", { id: `${idPrefix}-panel-${id}`, role: "tabpanel", "aria-labelledby": `${idPrefix}-tab-${id}`, hidden: id !== activeId, className: cx("nw-tab-panel", className), children: children });
}
