import { describe, expect, it, vi } from "vitest";
import {
  beginAuthorizationInputsMutation,
  getAuthorizationInputsVersion,
  isAuthorizationInputsMutationInProgress,
  notifyAuthorizationInputsChanged,
  subscribeToAuthorizationInputChanges,
} from "../src/lib/security/authorization-change-events";

describe("authorization input change events", () => {
  it("opens and closes a synchronous mutation barrier without notifying", () => {
    const before = getAuthorizationInputsVersion();
    const handler = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(handler);

    try {
      const finish = beginAuthorizationInputsMutation();
      expect(isAuthorizationInputsMutationInProgress()).toBe(true);
      expect(getAuthorizationInputsVersion()).toBe(before + 1);
      expect(handler).not.toHaveBeenCalled();

      finish();
      finish();
      expect(isAuthorizationInputsMutationInProgress()).toBe(false);
      expect(getAuthorizationInputsVersion()).toBe(before + 2);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("increments a synchronous monotonic version before notifying observers", () => {
    const before = getAuthorizationInputsVersion();
    const observedVersions: number[] = [];
    const unsubscribe = subscribeToAuthorizationInputChanges(() => {
      observedVersions.push(getAuthorizationInputsVersion());
    });

    try {
      notifyAuthorizationInputsChanged();
      notifyAuthorizationInputsChanged();

      expect(observedVersions).toEqual([before + 1, before + 2]);
      expect(getAuthorizationInputsVersion()).toBe(before + 2);
    } finally {
      unsubscribe();
    }
  });

  it("notifies without a payload and stops after unsubscribe", () => {
    const handler = vi.fn();
    const unsubscribe = subscribeToAuthorizationInputChanges(handler);

    notifyAuthorizationInputsChanged();
    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith();

    unsubscribe();
    notifyAuthorizationInputsChanged();
    expect(handler).toHaveBeenCalledOnce();
  });

  it("isolates observer failures so other observers still run", () => {
    const failingHandler = vi.fn(() => {
      throw new Error("observer failed");
    });
    const succeedingHandler = vi.fn();
    const unsubscribeFailing =
      subscribeToAuthorizationInputChanges(failingHandler);
    const unsubscribeSucceeding =
      subscribeToAuthorizationInputChanges(succeedingHandler);

    expect(() => notifyAuthorizationInputsChanged()).not.toThrow();
    expect(failingHandler).toHaveBeenCalledOnce();
    expect(succeedingHandler).toHaveBeenCalledOnce();

    unsubscribeFailing();
    unsubscribeSucceeding();
  });
});
