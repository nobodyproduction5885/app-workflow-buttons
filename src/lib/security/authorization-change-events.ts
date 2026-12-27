export type AuthorizationInputChangeHandler = () => void;

const authorizationInputChangeHandlers =
  new Set<AuthorizationInputChangeHandler>();
let authorizationInputsVersion = 0;
let activeAuthorizationInputMutations = 0;

export function getAuthorizationInputsVersion(): number {
  return authorizationInputsVersion;
}

export function isAuthorizationInputsMutationInProgress(): boolean {
  return activeAuthorizationInputMutations > 0;
}

/**
 * Opens a synchronous fail-closed barrier before persisted authorization
 * inputs can begin changing. Finishing the barrier advances the version again
 * but intentionally does not refresh observers; callers emit the normal
 * payload-free change notification only after a successful or partial write.
 */
export function beginAuthorizationInputsMutation(): () => void {
  authorizationInputsVersion += 1;
  activeAuthorizationInputMutations += 1;
  let finished = false;

  return () => {
    if (finished) return;
    finished = true;
    activeAuthorizationInputMutations = Math.max(
      0,
      activeAuthorizationInputMutations - 1,
    );
    authorizationInputsVersion += 1;
  };
}

/**
 * Signals that persisted data used to derive live authorization has changed.
 *
 * The signal intentionally carries no payload so workflow contents,
 * capability values, and other potentially sensitive data cannot leak across
 * this application-local boundary.
 */
export function notifyAuthorizationInputsChanged(): void {
  authorizationInputsVersion += 1;
  for (const handler of [...authorizationInputChangeHandlers]) {
    try {
      handler();
    } catch {
      // Persistence already succeeded. A faulty observer must not make the
      // completed mutation appear to have failed or prevent other observers.
    }
  }
}

export function subscribeToAuthorizationInputChanges(
  handler: AuthorizationInputChangeHandler,
): () => void {
  authorizationInputChangeHandlers.add(handler);
  return () => {
    authorizationInputChangeHandlers.delete(handler);
  };
}
