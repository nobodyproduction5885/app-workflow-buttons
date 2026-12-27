import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

const sharedCoverage = {
    provider: 'istanbul' as const,
    reporter: ['text', 'json', 'json-summary', 'lcov', 'html'] as const,
    reportsDirectory: './coverage',
    all: true,
    thresholds: {
        lines: 60,
        statements: 60,
        branches: 50,
        functions: 55,
    },
    exclude: [
        'node_modules/',
        'dist/',
        'tests/',
        'src-tauri/',
        '**/*.d.ts',
        '**/*.test.{ts,tsx}',
        '**/*.spec.{ts,tsx}',
        '**/mocks/**',
        '**/test-utils/**',
        'coverage/**',
        'playwright-report/**',
    ],
};

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            '@tauri-apps/api/fs': resolve(__dirname, './tests/mocks/tauri-fs.ts'),
            '@tauri-apps/api/path': resolve(__dirname, './tests/mocks/tauri-path.ts'),
        },
    },
    test: {
        globals: true,
        environment: 'jsdom',
        setupFiles: ['./tests/setup.ts'],
        include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
        coverage: {
            ...sharedCoverage,
            exclude: [
                ...(sharedCoverage.exclude ?? []),
                'eslint.config.js',
                '*.config.{js,ts}',
            ],
            thresholds: {
                ...sharedCoverage.thresholds,
                'src/lib/engine/capabilities.ts': {
                    lines: 95,
                    statements: 95,
                    branches: 90,
                    functions: 100,
                },
                'src/lib/engine/execution-mode.ts': {
                    lines: 95,
                    statements: 95,
                    branches: 90,
                    functions: 100,
                },
                'src/lib/engine/preflight.ts': {
                    lines: 90,
                    statements: 85,
                    branches: 65,
                    functions: 100,
                },
                'src/lib/security/canonical-json.ts': {
                    lines: 97,
                    statements: 97,
                    branches: 97,
                    functions: 100,
                },
                'src/lib/security/capability-grant-schema.ts': {
                    lines: 100,
                    statements: 100,
                    branches: 100,
                    functions: 100,
                },
                'src/lib/security/capability-presentation.ts': {
                    lines: 100,
                    statements: 100,
                    branches: 100,
                    functions: 100,
                },
                'src/lib/security/authorization-change-events.ts': {
                    lines: 100,
                    statements: 100,
                    branches: 100,
                    functions: 100,
                },
                'src/lib/security/log-metadata.ts': {
                    lines: 100,
                    statements: 100,
                    branches: 100,
                    functions: 100,
                },
                'src/lib/security/live-authorization.ts': {
                    lines: 100,
                    statements: 100,
                    branches: 100,
                    functions: 100,
                },
                'src/lib/security/native-execution-session.ts': {
                    lines: 100,
                    statements: 90,
                    branches: 85,
                    functions: 100,
                },
                'src/lib/security/workflow-revision.ts': {
                    lines: 100,
                    statements: 100,
                    branches: 100,
                    functions: 100,
                },
                'src/services/capabilityGrantService.ts': {
                    lines: 100,
                    statements: 100,
                    branches: 100,
                    functions: 100,
                },
            },
        },
    },
});
