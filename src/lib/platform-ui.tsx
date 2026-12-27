import {
  Button as PackageButton,
  Input as PackageInput,
  Select as PackageSelect,
  type InputProps as PackageInputProps,
  type SelectProps as PackageSelectProps,
} from "@nobodyworld/ui-react";
import { forwardRef, type ChangeEventHandler } from "react";

export const Button = PackageButton;

export interface InputProps extends PackageInputProps {
  readonly onValueChange?: (value: string) => void;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { onChange, onValueChange, ...props },
  ref,
) {
  const handleChange: ChangeEventHandler<HTMLInputElement> = (event) => {
    onChange?.(event);
    if (!event.defaultPrevented) onValueChange?.(event.currentTarget.value);
  };
  return <PackageInput ref={ref} onChange={handleChange} {...props} />;
});

export interface SelectProps extends PackageSelectProps {
  readonly onValueChange?: (value: string) => void;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { onChange, onValueChange, ...props },
  ref,
) {
  const handleChange: ChangeEventHandler<HTMLSelectElement> = (event) => {
    onChange?.(event);
    if (!event.defaultPrevented) onValueChange?.(event.currentTarget.value);
  };
  return <PackageSelect ref={ref} onChange={handleChange} {...props} />;
});
