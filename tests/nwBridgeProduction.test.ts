// @vitest-environment node
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { build } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

// Run the production ESM outside Vitest's import.meta.env shim. Only the
// native IPC endpoint is synthetic; no process or window is launched.
function exerciseBundle(code: string): Promise<{
  result?: { processId: number };
  error?: string;
  otherAppDenied: boolean;
  calls: string[];
}> {
  const driver = `
    const calls = [];
    globalThis.process = undefined;
    globalThis.window = { __TAURI_INTERNALS__: {
      invoke: async (command) => { calls.push(command); return { process_id: 42 }; }
    }};
    const { createPlatformApi } = await import(
      'data:text/javascript;base64,' + Buffer.from(${JSON.stringify(code)}).toString('base64')
    );
    const api = createPlatformApi();
    const output = { calls, otherAppDenied: false };
    try {
      output.result = await api.process.launchWindowTarget(
        'notepad.exe', [], { processName: 'notepad.exe' }, 10000,
        { terminateOnSessionEnd: true }
      );
    } catch (error) { output.error = error.message; }
    try {
      await api.process.launchWindowTarget(
        'unlisted.exe', [], { processName: 'unlisted.exe' }, 10000
      );
    } catch { output.otherAppDenied = true; }
    console.log(JSON.stringify(output));
  `;
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, ["--input-type=module"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.on("error", reject);
    child.on("close", (exitCode) => {
      if (exitCode !== 0) {
        reject(
          new Error(
            `Production bridge probe failed: ${stderr.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g, "<production-bundle>").slice(-6000)}`,
          ),
        );
        return;
      }
      try {
        resolveResult(JSON.parse(stdout.trim().split("\n").at(-1) ?? ""));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(driver);
  });
}

afterEach(() => vi.unstubAllEnvs());

describe("production native bridge opt-ins", () => {
  it.each([false, true])(
    "honors the process/window opt-in (%s) and keeps the launch allowlist",
    async (enabled) => {
      vi.stubEnv("VITE_WB_ALLOW_PROCESS_EXEC", enabled ? "1" : "0");
      vi.stubEnv("VITE_WB_ALLOW_WINDOW_AUTOMATION", enabled ? "1" : "0");
      vi.stubEnv("VITE_WB_ALLOWED_LAUNCH_APPS", "notepad.exe");
      vi.stubEnv("VITE_WB_ALLOW_SHELL_EXEC", "0");
      vi.stubEnv("VITE_WB_ALLOW_SCREEN_CAPTURE", "0");
      const output = await build({
        configFile: false,
        logLevel: "silent",
        build: {
          target: "esnext",
          write: false,
          minify: false,
          rollupOptions: {
            input: resolve("src/lib/nw-bridge.ts"),
            preserveEntrySignatures: "strict",
            output: { inlineDynamicImports: true },
          },
        },
      });
      const bundle = (Array.isArray(output) ? output[0] : output) as {
        output: Array<{ type: string; code?: string }>;
      };
      const code = bundle.output.find((item) => item.type === "chunk")?.code;
      expect(code).toBeDefined();
      const observed = await exerciseBundle(code!);
      expect(observed.otherAppDenied).toBe(true);
      if (enabled) {
        expect(observed.error).toBeUndefined();
        expect(observed.result).toEqual({ processId: 42 });
        expect(observed.calls).toEqual(["launch_window_target"]);
      } else {
        expect(observed.error).toContain("requires process and window automation");
        expect(observed.calls).toEqual([]);
      }
    },
    30_000,
  );
});
