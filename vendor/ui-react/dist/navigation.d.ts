import { type ReactNode } from "react";
export interface TabItem {
    readonly id: string;
    readonly label: ReactNode;
    readonly disabled?: boolean;
}
export interface TabsProps {
    readonly items: readonly TabItem[];
    readonly activeId: string;
    readonly onChange: (id: string) => void;
    readonly ariaLabel: string;
    readonly className?: string;
    readonly idPrefix?: string;
}
export declare function Tabs({ items, activeId, onChange, ariaLabel, className, idPrefix }: TabsProps): import("react").JSX.Element;
export declare function TabPanel({ id, activeId, children, className, idPrefix }: {
    readonly id: string;
    readonly activeId: string;
    readonly children: ReactNode;
    readonly className?: string;
    readonly idPrefix?: string;
}): import("react").JSX.Element;
