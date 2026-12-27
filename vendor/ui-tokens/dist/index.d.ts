export type ThemeName = "light" | "dark" | "high-contrast";
export interface DesignTokens { readonly schemaVersion: string; readonly color: Readonly<Record<string, Readonly<Record<string, string>>>>; readonly spacing: Readonly<Record<string, string>>; readonly radius: Readonly<Record<string, string>>; readonly shadow: Readonly<Record<string, string>>; readonly typography: Readonly<Record<string, string>>; readonly motion: Readonly<Record<string, string>>; readonly layout: Readonly<Record<string, string>>; readonly zIndex: Readonly<Record<string, string>>; }
export declare const tokenSchemaVersion: string;
export declare const tokens: Readonly<DesignTokens>;
export declare const themes: readonly ThemeName[];
