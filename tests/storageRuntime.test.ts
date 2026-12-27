import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLockManager } from "./helpers/webLocks";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));

describe("browser database lifetime ownership", () => {
  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(navigator, "locks", { value: createTestLockManager(), configurable: true });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("rejects a second module owner until the exact first owner releases", async () => {
    const first = await import("../src/lib/runtime/storage-runtime");
    const identity = await first.getStorageRuntime();
    expect(identity.ownerId).toMatch(/^browser:/);
    expect(await first.getStorageRuntime()).toBe(identity);
    vi.resetModules();
    const second = await import("../src/lib/runtime/storage-runtime");
    await expect(second.getStorageRuntime()).rejects.toMatchObject({ code: "STORAGE_OWNERSHIP_UNAVAILABLE" });
    await first.releaseStorageRuntime();
    await second.releaseStorageRuntime();
    expect((await second.getStorageRuntime()).ownerId).not.toBe(identity.ownerId);
    await second.releaseStorageRuntime();
  });

  it("fails closed when the browser cannot prove ownership", async () => {
    Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
    const runtime = await import("../src/lib/runtime/storage-runtime");
    await expect(runtime.getStorageRuntime()).rejects.toMatchObject({ code: "STORAGE_OWNERSHIP_UNAVAILABLE" });
    await runtime.releaseStorageRuntime();
  });
});

describe("native document ownership", () => {
  beforeEach(() => {
    vi.resetModules();
    native.invoke.mockReset();
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  });
  afterEach(() => { delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; });

  it("uses the host document identity and obtains a fresh one after module reload", async () => {
    const ownerId = `native:${"a".repeat(32)}`;
    native.invoke.mockResolvedValueOnce({ ownerId, documentId: "b".repeat(32), databaseUrl: "sqlite:synthetic.db" });
    const first = await import("../src/lib/runtime/storage-runtime");
    expect((await first.getStorageRuntime()).documentId).toBe("b".repeat(32));
    await first.getStorageRuntime();
    expect(native.invoke).toHaveBeenCalledOnce();
    vi.resetModules();
    native.invoke.mockResolvedValueOnce({ ownerId, documentId: "c".repeat(32), databaseUrl: "sqlite:synthetic.db" });
    const next = await import("../src/lib/runtime/storage-runtime");
    expect(await next.getStorageRuntime()).toMatchObject({ ownerId, documentId: "c".repeat(32), native: true });
  });

  it("rejects a native context without a confirmed document identity", async () => {
    native.invoke.mockResolvedValueOnce({ ownerId: `native:${"a".repeat(32)}`, databaseUrl: "sqlite:synthetic.db" });
    const runtime = await import("../src/lib/runtime/storage-runtime");
    await expect(runtime.getStorageRuntime()).rejects.toMatchObject({ code: "STORAGE_OWNERSHIP_UNAVAILABLE" });
  });
});
