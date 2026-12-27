export function cx(...values) {
    return values.filter(Boolean).join(" ");
}
export function assignRef(ref, value) {
    if (typeof ref === "function")
        ref(value);
    else if (ref)
        ref.current = value;
}
export function mergeRefs(...refs) {
    return (value) => refs.forEach((ref) => assignRef(ref, value));
}
