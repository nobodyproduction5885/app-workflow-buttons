import { type ReactNode } from "react";
export type ToastVariant = "info" | "success" | "warning" | "error";
export interface ToastOptions {
    readonly title: string;
    readonly message?: string;
    readonly variant?: ToastVariant;
    readonly durationMs?: number;
}
export interface ToastRecord extends ToastOptions {
    readonly id: string;
}
interface ToastContextValue {
    pushToast(options: ToastOptions): string;
    dismissToast(id: string): void;
}
export declare function ToastProvider({ children, maxToasts, defaultDurationMs }: {
    readonly children: ReactNode;
    readonly maxToasts?: number;
    readonly defaultDurationMs?: number;
}): import("react").JSX.Element;
export declare function useToast(): ToastContextValue;
export declare function ToastViewport({ toasts, onDismiss }: {
    readonly toasts: readonly ToastRecord[];
    readonly onDismiss: (id: string) => void;
}): import("react").JSX.Element;
export {};
