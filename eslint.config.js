import js from "@eslint/js";
import ts from "typescript-eslint";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const tsconfigRootDir = dirname(fileURLToPath(import.meta.url));

export default ts.config(
    js.configs.recommended,
    ...ts.configs.recommended,
    {
        ignores: ["dist", "node_modules", "desktop", "playwright.config.ts"],
        files: ["src/**/*.{ts,tsx}"],
        languageOptions: {
            parserOptions: {
                ecmaVersion: "latest",
                sourceType: "module",
                project: "./tsconfig.json",
                tsconfigRootDir,
            },
        },
        rules: {
            // Guardrail: only the reviewed direct package set may be imported.
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@nw/*"],
                            message: "Legacy workspace packages are prohibited in the standalone application.",
                        },
                        {
                            group: [
                                "@nobodyworld/contracts",
                                "@nobodyworld/ui-icons",
                                "@nobodyworld/ui-tokens",
                            ],
                            message: "These packages are transitive-only for Workflow Buttons 0.1.0.",
                        },
                    ],
                },
            ],
        },
    }
    ,
    {
        // Adapter modules are the approved location for reviewed package imports.
        files: ["src/lib/platform-*.ts"],
        rules: {
            "no-restricted-imports": "off",
        },
    }
    ,
    {
        // Tests are intentionally not part of the type-aware TS project.
        // Keep parsing/simple linting enabled without requiring parserOptions.project.
        files: ["tests/**/*.{ts,tsx}"],
        languageOptions: {
            parserOptions: {
                ecmaVersion: "latest",
                sourceType: "module",
                tsconfigRootDir,
            },
        },
        rules: {
            // Keep rules minimal; rely on Vitest + TS for correctness.
        },
    }
    ,
    {
        // Non-src TS files (desktop entrypoint, Playwright config) should still parse cleanly
        // in a multi-app monorepo, but must not require the type-aware TS project.
        files: ["desktop/**/*.{ts,tsx}", "playwright.config.ts"],
        languageOptions: {
            parserOptions: {
                ecmaVersion: "latest",
                sourceType: "module",
                tsconfigRootDir,
            },
        },
        rules: {
            // Keep rules minimal; these are thin wrappers.
        },
    }
);

