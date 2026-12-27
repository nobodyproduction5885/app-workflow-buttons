import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    readonly variant?: "primary" | "secondary" | "ghost" | "danger";
    readonly size?: "sm" | "md" | "lg";
    readonly loading?: boolean;
    readonly fullWidth?: boolean;
    readonly leadingIcon?: ReactNode;
    readonly trailingIcon?: ReactNode;
}
export declare const Button: import("react").ForwardRefExoticComponent<ButtonProps & import("react").RefAttributes<HTMLButtonElement>>;
export interface IconButtonProps extends Omit<ButtonProps, "children" | "leadingIcon" | "trailingIcon"> {
    readonly label: string;
    readonly icon: ReactNode;
}
export declare const IconButton: import("react").ForwardRefExoticComponent<IconButtonProps & import("react").RefAttributes<HTMLButtonElement>>;
interface FieldMetadata {
    readonly label?: ReactNode;
    readonly hint?: ReactNode;
    readonly error?: ReactNode;
    readonly required?: boolean | undefined;
    readonly fullWidth?: boolean | undefined;
}
export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "required" | "size">, FieldMetadata {
    readonly size?: "sm" | "md" | "lg";
    readonly leading?: ReactNode;
    readonly trailing?: ReactNode;
}
export declare const Input: import("react").ForwardRefExoticComponent<InputProps & import("react").RefAttributes<HTMLInputElement>>;
export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "required">, FieldMetadata {
    readonly resize?: "none" | "vertical" | "horizontal" | "both";
}
export declare const Textarea: import("react").ForwardRefExoticComponent<TextareaProps & import("react").RefAttributes<HTMLTextAreaElement>>;
export interface SelectOption {
    readonly value: string;
    readonly label: string;
    readonly disabled?: boolean;
}
export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "required">, FieldMetadata {
    readonly options: readonly SelectOption[];
    readonly placeholder?: string;
}
export declare const Select: import("react").ForwardRefExoticComponent<SelectProps & import("react").RefAttributes<HTMLSelectElement>>;
export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange"> {
    readonly label: ReactNode;
    readonly description?: ReactNode;
    readonly onCheckedChange?: (checked: boolean) => void;
}
export declare const Checkbox: import("react").ForwardRefExoticComponent<CheckboxProps & import("react").RefAttributes<HTMLInputElement>>;
export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange" | "role"> {
    readonly checked: boolean;
    readonly onCheckedChange: (checked: boolean) => void;
    readonly label?: ReactNode;
}
export declare const Switch: import("react").ForwardRefExoticComponent<SwitchProps & import("react").RefAttributes<HTMLButtonElement>>;
export {};
