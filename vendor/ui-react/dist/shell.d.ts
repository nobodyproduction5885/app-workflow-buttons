import { type HTMLAttributes, type ReactNode } from "react";
export interface AppShellProps extends HTMLAttributes<HTMLDivElement> {
    readonly sidebar?: ReactNode;
    readonly header?: ReactNode;
    readonly side?: "left" | "right";
    readonly mainId?: string;
}
export declare const AppShell: import("react").ForwardRefExoticComponent<AppShellProps & import("react").RefAttributes<HTMLDivElement>>;
export interface SidebarItem {
    readonly id: string;
    readonly label: string;
    readonly icon?: ReactNode;
    readonly badge?: ReactNode;
    readonly description?: string;
    readonly disabled?: boolean;
}
export interface SidebarSection {
    readonly id?: string;
    readonly label?: string;
    readonly items: readonly SidebarItem[];
}
export interface SidebarProps extends Omit<HTMLAttributes<HTMLElement>, "onSelect"> {
    readonly sections: readonly SidebarSection[];
    readonly activeId?: string;
    readonly onSelect: (id: string) => void;
    readonly brand?: ReactNode;
    readonly footer?: ReactNode;
    readonly collapsed?: boolean;
    readonly mobileOpen?: boolean;
    readonly onMobileOpenChange?: (open: boolean) => void;
    readonly side?: "left" | "right";
    readonly ariaLabel?: string;
}
export declare const Sidebar: import("react").ForwardRefExoticComponent<SidebarProps & import("react").RefAttributes<HTMLElement>>;
export declare function SidebarTrigger({ open, onOpenChange, label, className }: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly label?: string;
    readonly className?: string;
}): import("react").JSX.Element;
export interface PageHeaderProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
    readonly title: ReactNode;
    readonly description?: ReactNode;
    readonly eyebrow?: ReactNode;
    readonly actions?: ReactNode;
    readonly breadcrumbs?: ReactNode;
}
export declare const PageHeader: import("react").ForwardRefExoticComponent<PageHeaderProps & import("react").RefAttributes<HTMLElement>>;
export interface ToolbarProps extends HTMLAttributes<HTMLDivElement> {
    readonly ariaLabel: string;
    readonly sticky?: boolean;
}
export declare const Toolbar: import("react").ForwardRefExoticComponent<ToolbarProps & import("react").RefAttributes<HTMLDivElement>>;
export interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
    readonly title?: ReactNode;
    readonly description?: ReactNode;
    readonly actions?: ReactNode;
    readonly footer?: ReactNode;
    readonly padding?: "none" | "sm" | "md" | "lg";
}
export declare const Panel: import("react").ForwardRefExoticComponent<PanelProps & import("react").RefAttributes<HTMLElement>>;
export declare function WorkspaceLayout({ left, right, children, className }: {
    readonly left?: ReactNode;
    readonly right?: ReactNode;
    readonly children: ReactNode;
    readonly className?: string;
}): import("react").JSX.Element;
