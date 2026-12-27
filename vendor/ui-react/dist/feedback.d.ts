import { Component, type ErrorInfo, type HTMLAttributes, type ReactNode } from "react";
export interface AlertProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
    readonly variant?: "info" | "success" | "warning" | "error";
    readonly title?: ReactNode;
    readonly actions?: ReactNode;
}
export declare const Alert: import("react").ForwardRefExoticComponent<AlertProps & import("react").RefAttributes<HTMLDivElement>>;
export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
    readonly variant?: "neutral" | "info" | "success" | "warning" | "error";
}
export declare const Badge: import("react").ForwardRefExoticComponent<BadgeProps & import("react").RefAttributes<HTMLSpanElement>>;
export interface StatusIndicatorProps extends HTMLAttributes<HTMLSpanElement> {
    readonly status: "neutral" | "info" | "success" | "warning" | "error";
    readonly label: ReactNode;
}
export declare const StatusIndicator: import("react").ForwardRefExoticComponent<StatusIndicatorProps & import("react").RefAttributes<HTMLSpanElement>>;
export declare const Spinner: ({ label, size }: {
    readonly label?: string;
    readonly size?: "sm" | "md" | "lg";
}) => import("react").JSX.Element;
export declare const Skeleton: import("react").ForwardRefExoticComponent<HTMLAttributes<HTMLSpanElement> & import("react").RefAttributes<HTMLSpanElement>>;
export interface ProgressBarProps extends HTMLAttributes<HTMLDivElement> {
    readonly value: number;
    readonly max?: number;
    readonly label: string;
}
export declare const ProgressBar: import("react").ForwardRefExoticComponent<ProgressBarProps & import("react").RefAttributes<HTMLDivElement>>;
interface StateSurfaceProps {
    readonly title: ReactNode;
    readonly description?: ReactNode;
    readonly icon?: ReactNode;
    readonly action?: ReactNode;
    readonly variant?: "neutral" | "error" | "offline";
}
export declare const EmptyState: (props: Omit<StateSurfaceProps, "variant">) => import("react").JSX.Element;
export declare const ErrorState: (props: Omit<StateSurfaceProps, "variant">) => import("react").JSX.Element;
export declare const OfflineState: (props: Omit<StateSurfaceProps, "variant">) => import("react").JSX.Element;
export declare const LoadingState: ({ title, description }: {
    readonly title?: ReactNode;
    readonly description?: ReactNode;
}) => import("react").JSX.Element;
export interface ErrorBoundaryProps {
    readonly children: ReactNode;
    readonly fallback?: ReactNode | ((error: Error) => ReactNode);
    readonly onError?: (error: Error, info: ErrorInfo) => void;
}
interface ErrorBoundaryState {
    readonly error: Error | null;
}
export declare class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    state: ErrorBoundaryState;
    static getDerivedStateFromError(error: Error): ErrorBoundaryState;
    componentDidCatch(error: Error, info: ErrorInfo): void;
    render(): ReactNode;
}
export {};
