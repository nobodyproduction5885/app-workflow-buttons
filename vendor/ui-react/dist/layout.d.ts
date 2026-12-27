import { type HTMLAttributes } from "react";
export interface ContainerProps extends HTMLAttributes<HTMLDivElement> {
    readonly size?: "sm" | "md" | "lg" | "full";
    readonly padded?: boolean;
}
export declare const Container: import("react").ForwardRefExoticComponent<ContainerProps & import("react").RefAttributes<HTMLDivElement>>;
export interface StackProps extends HTMLAttributes<HTMLDivElement> {
    readonly gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12;
    readonly align?: "start" | "center" | "end" | "stretch";
}
export declare const Stack: import("react").ForwardRefExoticComponent<StackProps & import("react").RefAttributes<HTMLDivElement>>;
export interface InlineProps extends HTMLAttributes<HTMLDivElement> {
    readonly gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12;
    readonly align?: "start" | "center" | "end" | "stretch" | "baseline";
    readonly justify?: "start" | "center" | "end" | "space-between" | "space-around";
    readonly wrap?: boolean;
}
export declare const Inline: import("react").ForwardRefExoticComponent<InlineProps & import("react").RefAttributes<HTMLDivElement>>;
export interface GridProps extends HTMLAttributes<HTMLDivElement> {
    readonly columns?: number | "auto";
    readonly minimum?: string;
    readonly gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12;
}
export declare const Grid: import("react").ForwardRefExoticComponent<GridProps & import("react").RefAttributes<HTMLDivElement>>;
export declare const Spacer: ({ size }: {
    readonly size?: 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12;
}) => import("react").JSX.Element;
export declare const Divider: import("react").ForwardRefExoticComponent<HTMLAttributes<HTMLHRElement> & import("react").RefAttributes<HTMLHRElement>>;
export declare const ScrollArea: import("react").ForwardRefExoticComponent<HTMLAttributes<HTMLDivElement> & import("react").RefAttributes<HTMLDivElement>>;
