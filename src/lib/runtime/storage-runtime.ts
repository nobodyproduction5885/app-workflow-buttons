/** Database ownership is separate from native execution authority. */
export interface StorageRuntime {
  readonly ownerId: string;
  /** Host-confirmed main-document lifetime; never native execution authority. */
  readonly documentId?: string;
  readonly databaseUrl?: string;
  readonly native: boolean;
}

export class StorageOwnershipError extends Error {
  readonly code = "STORAGE_OWNERSHIP_UNAVAILABLE";
  constructor() {
    super("Storage is already open in another instance, or exclusive ownership is unavailable. Close the other instance and reopen this page.");
  }
}

let runtimePromise: Promise<StorageRuntime> | undefined;
let releaseBrowserOwner: (() => void) | undefined;
let browserLockRequest: Promise<unknown> | undefined;

export function isNativeStorageRuntime(): boolean {
  return typeof window !== "undefined" &&
    ("__TAURI__" in window || "__TAURI_INTERNALS__" in window);
}

async function acquireRuntime(): Promise<StorageRuntime> {
  if (isNativeStorageRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const context = await invoke<{ ownerId: string; documentId: string; databaseUrl: string }>(
      "get_workflow_storage_context",
    );
    if (!/^native:[0-9a-f]{32}$/.test(context.ownerId) ||
        !/^[0-9a-f]{32}$/.test(context.documentId) ||
        !context.databaseUrl.startsWith("sqlite:")) throw new StorageOwnershipError();
    return Object.freeze({ ...context, native: true });
  }
  if (!globalThis.navigator?.locks) throw new StorageOwnershipError();
  return new Promise<StorageRuntime>((resolve, reject) => {
    browserLockRequest = navigator.locks.request(
      "workflow-buttons:sqlite-owner:v2",
      { mode: "exclusive", ifAvailable: true },
      async (lock) => {
        if (!lock) { reject(new StorageOwnershipError()); return; }
        const released = new Promise<void>((done) => { releaseBrowserOwner = done; });
        resolve(Object.freeze({ ownerId: `browser:${crypto.randomUUID()}`, native: false }));
        await released;
      },
    );
    void browserLockRequest.catch(() => reject(new StorageOwnershipError()));
  });
}

export function getStorageRuntime(): Promise<StorageRuntime> {
  runtimePromise ??= acquireRuntime();
  return runtimePromise;
}

/** Close the database before releasing its browser owner (used by tests). */
export async function releaseStorageRuntime(): Promise<void> {
  releaseBrowserOwner?.();
  await browserLockRequest?.catch(() => undefined);
  browserLockRequest = undefined;
  releaseBrowserOwner = undefined;
  runtimePromise = undefined;
}
