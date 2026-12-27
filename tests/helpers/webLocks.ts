/** Deterministic Web Locks test double: ownership lasts until callback settles. */
export function createTestLockManager(): LockManager {
  const held = new Set<string>();
  return {
    async request(name: string, _options: LockOptions, callback: LockGrantedCallback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try { return await callback({ name, mode: "exclusive" } as Lock); }
      finally { held.delete(name); }
    },
  } as LockManager;
}
