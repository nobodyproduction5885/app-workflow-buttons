import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { forwardRef, useId, } from "react";
import { cx } from "./utils.js";
export const Button = forwardRef(function Button({ variant = "primary", size = "md", loading = false, fullWidth = false, leadingIcon, trailingIcon, disabled, className, children, type = "button", ...props }, ref) {
    return (_jsxs("button", { ref: ref, type: type, disabled: disabled || loading, "aria-busy": loading || undefined, className: cx("nw-button", `nw-button--${variant}`, `nw-button--${size}`, fullWidth && "nw-button--full", className), ...props, children: [loading ? _jsx("span", { className: "nw-button__spinner", "aria-hidden": "true" }) : leadingIcon ? _jsx("span", { className: "nw-button__icon", children: leadingIcon }) : null, _jsx("span", { className: "nw-button__label", children: children }), trailingIcon ? _jsx("span", { className: "nw-button__icon", children: trailingIcon }) : null] }));
});
export const IconButton = forwardRef(function IconButton({ label, icon, className, ...props }, ref) {
    return (_jsx(Button, { ref: ref, "aria-label": label, title: props.title ?? label, className: cx("nw-icon-button", className), ...props, children: _jsx("span", { "aria-hidden": "true", children: icon }) }));
});
function FieldFrame({ id, label, hint, error, required, fullWidth, children }) {
    const messageId = hint || error ? `${id}-message` : undefined;
    return (_jsxs("div", { className: cx("nw-field", fullWidth && "nw-field--full"), children: [label ? _jsxs("label", { className: "nw-field__label", htmlFor: id, children: [label, required ? _jsx("span", { className: "nw-field__required", "aria-hidden": "true", children: "*" }) : null] }) : null, children, hint || error ? _jsx("span", { id: messageId, className: cx("nw-field__message", Boolean(error) && "nw-field__message--error"), children: error ?? hint }) : null] }));
}
export const Input = forwardRef(function Input({ label, hint, error, required, fullWidth, size = "md", leading, trailing, id, className, ...props }, ref) {
    const generated = useId();
    const inputId = id ?? `nw-input-${generated}`;
    const messageId = hint || error ? `${inputId}-message` : undefined;
    return (_jsx(FieldFrame, { id: inputId, label: label, hint: hint, error: error, required: required, fullWidth: fullWidth, children: _jsxs("span", { className: cx("nw-control-shell", Boolean(leading) && "nw-control-shell--leading", Boolean(trailing) && "nw-control-shell--trailing"), children: [leading ? _jsx("span", { className: "nw-control-shell__leading", "aria-hidden": "true", children: leading }) : null, _jsx("input", { ref: ref, id: inputId, required: required, "aria-invalid": error ? true : undefined, "aria-describedby": messageId, className: cx("nw-input", `nw-control--${size}`, className), ...props }), trailing ? _jsx("span", { className: "nw-control-shell__trailing", "aria-hidden": "true", children: trailing }) : null] }) }));
});
export const Textarea = forwardRef(function Textarea({ label, hint, error, required, fullWidth, resize = "vertical", id, className, style, ...props }, ref) {
    const generated = useId();
    const inputId = id ?? `nw-textarea-${generated}`;
    return (_jsx(FieldFrame, { id: inputId, label: label, hint: hint, error: error, required: required, fullWidth: fullWidth, children: _jsx("textarea", { ref: ref, id: inputId, required: required, "aria-invalid": error ? true : undefined, "aria-describedby": hint || error ? `${inputId}-message` : undefined, className: cx("nw-textarea", className), style: { resize, ...style }, ...props }) }));
});
export const Select = forwardRef(function Select({ label, hint, error, required, fullWidth, options, placeholder, id, className, ...props }, ref) {
    const generated = useId();
    const inputId = id ?? `nw-select-${generated}`;
    return (_jsx(FieldFrame, { id: inputId, label: label, hint: hint, error: error, required: required, fullWidth: fullWidth, children: _jsxs("select", { ref: ref, id: inputId, required: required, "aria-invalid": error ? true : undefined, "aria-describedby": hint || error ? `${inputId}-message` : undefined, className: cx("nw-select", className), ...props, children: [placeholder ? _jsx("option", { value: "", disabled: true, children: placeholder }) : null, options.map((option) => _jsx("option", { value: option.value, disabled: option.disabled, children: option.label }, option.value))] }) }));
});
export const Checkbox = forwardRef(function Checkbox({ label, description, onCheckedChange, className, id, ...props }, ref) {
    const generated = useId();
    const inputId = id ?? `nw-checkbox-${generated}`;
    return (_jsxs("label", { className: cx("nw-check", className), htmlFor: inputId, children: [_jsx("input", { ref: ref, id: inputId, type: "checkbox", className: "nw-check__input", onChange: (event) => onCheckedChange?.(event.currentTarget.checked), ...props }), _jsx("span", { className: "nw-check__control", "aria-hidden": "true" }), _jsxs("span", { className: "nw-check__content", children: [_jsx("span", { className: "nw-check__label", children: label }), description ? _jsx("span", { className: "nw-check__description", children: description }) : null] })] }));
});
export const Switch = forwardRef(function Switch({ checked, onCheckedChange, label, className, disabled, onClick, id, ...props }, ref) {
    const generated = useId();
    const switchId = id ?? `nw-switch-${generated}`;
    const labelId = label ? `${switchId}-label` : undefined;
    return (_jsxs("span", { className: cx("nw-switch", disabled && "nw-switch--disabled", className), children: [_jsx("button", { ...props, ref: ref, id: switchId, type: "button", role: "switch", "aria-checked": checked, "aria-labelledby": labelId, disabled: disabled, className: "nw-switch__track", onClick: (event) => {
                    onClick?.(event);
                    if (!event.defaultPrevented)
                        onCheckedChange(!checked);
                }, children: _jsx("span", { className: "nw-switch__thumb", "aria-hidden": "true" }) }), label ? _jsx("label", { id: labelId, className: "nw-switch__label", htmlFor: switchId, children: label }) : null] }));
});
