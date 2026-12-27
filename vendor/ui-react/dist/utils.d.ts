import type { Ref } from "react";
export declare function cx(...values: Array<string | false | null | undefined>): string;
export declare function assignRef<TValue>(ref: Ref<TValue> | undefined, value: TValue | null): void;
export declare function mergeRefs<TValue>(...refs: Array<Ref<TValue> | undefined>): (value: TValue | null) => void;
