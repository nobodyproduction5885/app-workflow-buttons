import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { forwardRef } from "react";
import { MenuIcon } from "@nobodyworld/ui-icons/MenuIcon";
import { cx } from "./utils.js";
export const AppShell = forwardRef(function AppShell({ sidebar, header, side = "left", mainId = "main-content", className, children, ...props }, ref) {
    return (_jsxs("div", { ref: ref, className: cx("nw-app-shell", `nw-app-shell--${side}`, className), ...props, children: [sidebar ? _jsx("div", { className: "nw-app-shell__sidebar", children: sidebar }) : null, _jsxs("div", { className: "nw-app-shell__workspace", children: [header ? _jsx("header", { className: "nw-app-shell__header", children: header }) : null, _jsx("main", { id: mainId, className: "nw-app-shell__main", children: children })] })] }));
});
export const Sidebar = forwardRef(function Sidebar({ sections, activeId, onSelect, brand, footer, collapsed = false, mobileOpen = false, onMobileOpenChange, side = "left", ariaLabel = "Application navigation", className, ...props }, ref) {
    const select = (item) => {
        if (item.disabled)
            return;
        onSelect(item.id);
        onMobileOpenChange?.(false);
    };
    return (_jsxs(_Fragment, { children: [_jsxs("aside", { ref: ref, "data-collapsed": collapsed || undefined, "data-mobile-open": mobileOpen || undefined, "data-side": side, className: cx("nw-sidebar", className), "aria-label": ariaLabel, ...props, children: [brand ? _jsx("div", { className: "nw-sidebar__brand", children: brand }) : null, _jsx("nav", { className: "nw-sidebar__navigation", children: sections.map((section, sectionIndex) => (_jsxs("section", { className: "nw-sidebar__section", children: [section.label ? _jsx("h2", { className: "nw-sidebar__section-label", children: section.label }) : null, _jsx("div", { className: "nw-sidebar__items", children: section.items.map((item) => {
                                        const active = item.id === activeId;
                                        return (_jsxs("button", { type: "button", className: cx("nw-sidebar__item", active && "nw-sidebar__item--active"), "aria-current": active ? "page" : undefined, "aria-label": item.label, title: collapsed ? item.label : item.description, disabled: item.disabled, onClick: () => select(item), children: [item.icon ? _jsx("span", { className: "nw-sidebar__item-icon", "aria-hidden": "true", children: item.icon }) : null, _jsx("span", { className: "nw-sidebar__item-label", children: item.label }), item.badge ? _jsx("span", { className: "nw-sidebar__item-badge", children: item.badge }) : null] }, item.id));
                                    }) })] }, section.id ?? sectionIndex))) }), footer ? _jsx("footer", { className: "nw-sidebar__footer", children: footer }) : null] }), mobileOpen ? _jsx("button", { type: "button", className: "nw-sidebar__scrim", "aria-label": "Close navigation", onClick: () => onMobileOpenChange?.(false) }) : null] }));
});
export function SidebarTrigger({ open, onOpenChange, label = "Open navigation", className }) {
    return _jsx("button", { type: "button", className: cx("nw-sidebar-trigger", className), "aria-label": label, "aria-expanded": open, onClick: () => onOpenChange(!open), children: _jsx(MenuIcon, {}) });
}
export const PageHeader = forwardRef(function PageHeader({ title, description, eyebrow, actions, breadcrumbs, className, ...props }, ref) {
    return _jsxs("header", { ref: ref, className: cx("nw-page-header", className), ...props, children: [_jsxs("div", { className: "nw-page-header__content", children: [breadcrumbs ? _jsx("div", { className: "nw-page-header__breadcrumbs", children: breadcrumbs }) : null, eyebrow ? _jsx("div", { className: "nw-page-header__eyebrow", children: eyebrow }) : null, _jsx("h1", { children: title }), description ? _jsx("p", { children: description }) : null] }), actions ? _jsx("div", { className: "nw-page-header__actions", children: actions }) : null] });
});
export const Toolbar = forwardRef(function Toolbar({ ariaLabel, sticky = false, className, ...props }, ref) {
    return _jsx("div", { ref: ref, role: "toolbar", "aria-label": ariaLabel, className: cx("nw-toolbar", sticky && "nw-toolbar--sticky", className), ...props });
});
export const Panel = forwardRef(function Panel({ title, description, actions, footer, padding = "md", className, children, ...props }, ref) {
    return _jsxs("section", { ref: ref, className: cx("nw-panel", `nw-panel--padding-${padding}`, className), ...props, children: [title || description || actions ? _jsxs("header", { className: "nw-panel__header", children: [_jsxs("div", { children: [title ? _jsx("h2", { children: title }) : null, description ? _jsx("p", { children: description }) : null] }), actions ? _jsx("div", { className: "nw-panel__actions", children: actions }) : null] }) : null, _jsx("div", { className: "nw-panel__body", children: children }), footer ? _jsx("footer", { className: "nw-panel__footer", children: footer }) : null] });
});
export function WorkspaceLayout({ left, right, children, className }) {
    return _jsxs("div", { className: cx("nw-workspace-layout", className), children: [left ? _jsx("aside", { className: "nw-workspace-layout__left", children: left }) : null, _jsx("div", { className: "nw-workspace-layout__center", children: children }), right ? _jsx("aside", { className: "nw-workspace-layout__right", children: right }) : null] });
}
