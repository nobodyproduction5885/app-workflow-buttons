import { type FocusEvent, type MouseEvent, type ReactElement, type ReactNode } from "react";
export interface DialogProps {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly title: ReactNode;
    readonly description?: ReactNode;
    readonly children: ReactNode;
    readonly footer?: ReactNode;
    readonly size?: "sm" | "md" | "lg" | "xl";
    readonly closeLabel?: string;
    readonly closeOnBackdrop?: boolean;
    readonly closeOnEscape?: boolean;
    readonly initialFocusRef?: React.RefObject<HTMLElement | null>;
    readonly className?: string;
}
export declare function Dialog({ open, onOpenChange, title, description, children, footer, size, closeLabel, closeOnBackdrop, closeOnEscape, initialFocusRef, className, }: DialogProps): import("react").ReactPortal | null;
export interface ConfirmationDialogProps extends Omit<DialogProps, "children" | "footer"> {
    readonly body: ReactNode;
    readonly confirmLabel?: string;
    readonly cancelLabel?: string;
    readonly danger?: boolean;
    readonly onConfirm: () => void | Promise<void>;
    readonly onConfirmError?: (error: unknown) => void;
    readonly allowDismissWhilePending?: boolean;
}
export declare function ConfirmationDialog({ body, confirmLabel, cancelLabel, danger, onConfirm, onConfirmError, allowDismissWhilePending, onOpenChange, open, ...props }: ConfirmationDialogProps): import("react").JSX.Element;
export interface DrawerProps extends Omit<DialogProps, "size"> {
    readonly side?: "left" | "right";
    readonly width?: "sm" | "md" | "lg";
}
export declare function Drawer({ side, width, className, ...props }: DrawerProps): import("react").JSX.Element;
interface TooltipTriggerProps {
    readonly "aria-describedby"?: string;
    readonly onMouseEnter?: (event: MouseEvent<HTMLElement>) => void;
    readonly onMouseLeave?: (event: MouseEvent<HTMLElement>) => void;
    readonly onFocus?: (event: FocusEvent<HTMLElement>) => void;
    readonly onBlur?: (event: FocusEvent<HTMLElement>) => void;
}
export interface TooltipProps {
    readonly content: ReactNode;
    readonly children: ReactElement<TooltipTriggerProps>;
    readonly placement?: "top" | "right" | "bottom" | "left";
    readonly delayMs?: number;
}
export declare function Tooltip({ content, children, placement, delayMs }: TooltipProps): import("react").JSX.Element;
export {};
