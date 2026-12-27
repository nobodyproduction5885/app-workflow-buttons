import { describe, expect, it } from "vitest";
import {
  NativeExecutionError,
  nativeSessionResponseMatches,
  nativeSessionStatusMatches,
  toNativeExecutionError,
  type BeginNativeSessionRequest,
} from "../src/lib/security/native-execution-session";

const request: BeginNativeSessionRequest = {
  executionId: "execution-1",
  expectedButtonId: "button-1",
  subjectType: "workflow",
  subjectId: "workflow-1",
  expectedRevisionHash: `wb1:${"a".repeat(64)}`,
  expectedGrantId: "grant-1",
  expectedCapabilities: ["window.inspect"],
  triggerSource: "tool",
};

describe("native execution session contract", () => {
  it("requires an exact response and one opaque token", () => {
    const response = {
      executionId: request.executionId,
      buttonId: request.expectedButtonId,
      sessionToken: "t".repeat(43),
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      revisionHash: request.expectedRevisionHash,
      grantId: request.expectedGrantId,
      capabilities: [...request.expectedCapabilities],
      expiresInMs: 120_000,
      maxNativeCalls: 500,
    };
    expect(nativeSessionResponseMatches(response, request)).toBe(true);
    expect(
      nativeSessionResponseMatches(
        { ...response, buttonId: "another-button" },
        request,
      ),
    ).toBe(false);
    expect(
      nativeSessionResponseMatches(
        { ...response, revisionHash: `wb1:${"b".repeat(64)}` },
        request,
      ),
    ).toBe(false);
    expect(
      nativeSessionResponseMatches(
        { ...response, capabilities: ["mouse.input"] },
        request,
      ),
    ).toBe(false);
    expect(
      nativeSessionResponseMatches({ ...response, sessionToken: "short" }, request),
    ).toBe(false);
    expect(
      nativeSessionResponseMatches(
        { ...response, expiresInMs: 120_001 },
        request,
      ),
    ).toBe(false);
    expect(
      nativeSessionResponseMatches(
        { ...response, maxNativeCalls: 501 },
        request,
      ),
    ).toBe(false);
  });

  it("requires exact non-cancelled revalidation status within accepted bounds", () => {
    const status = {
      executionId: request.executionId,
      buttonId: request.expectedButtonId,
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      revisionHash: request.expectedRevisionHash,
      grantId: request.expectedGrantId,
      capabilities: [...request.expectedCapabilities],
      triggerSource: request.triggerSource,
      createdAgoMs: 10,
      expiresInMs: 119_990,
      remainingNativeCalls: 499,
      cancelled: false,
    };
    expect(nativeSessionStatusMatches(status, request, 500)).toBe(true);
    expect(
      nativeSessionStatusMatches(
        { ...status, buttonId: "different-button" },
        request,
        500,
      ),
    ).toBe(false);
    expect(
      nativeSessionStatusMatches(
        { ...status, remainingNativeCalls: 501 },
        request,
        500,
      ),
    ).toBe(false);
    expect(
      nativeSessionStatusMatches({ ...status, cancelled: true }, request, 500),
    ).toBe(false);
  });

  it("requires the native begin response to echo the selected execution bound exactly", () => {
    const selectedRequest = { ...request, requestedTtlMs: 5_000 };
    const response = {
      executionId: selectedRequest.executionId,
      buttonId: selectedRequest.expectedButtonId,
      sessionToken: "t".repeat(43),
      subjectType: selectedRequest.subjectType,
      subjectId: selectedRequest.subjectId,
      revisionHash: selectedRequest.expectedRevisionHash,
      grantId: selectedRequest.expectedGrantId,
      capabilities: [...selectedRequest.expectedCapabilities],
      expiresInMs: 5_000,
      maxNativeCalls: 500,
    };
    expect(nativeSessionResponseMatches(response, selectedRequest)).toBe(true);
    expect(
      nativeSessionResponseMatches(
        { ...response, expiresInMs: 4_999 },
        selectedRequest,
      ),
    ).toBe(false);
  });

  it("rejects malformed selected bounds before trusting response or status metadata", () => {
    const malformedRequest = { ...request, requestedTtlMs: 999 };
    const response = {
      executionId: malformedRequest.executionId,
      buttonId: malformedRequest.expectedButtonId,
      sessionToken: "t".repeat(43),
      subjectType: malformedRequest.subjectType,
      subjectId: malformedRequest.subjectId,
      revisionHash: malformedRequest.expectedRevisionHash,
      grantId: malformedRequest.expectedGrantId,
      capabilities: [...malformedRequest.expectedCapabilities],
      expiresInMs: 999,
      maxNativeCalls: 1,
    };
    const status = {
      executionId: malformedRequest.executionId,
      buttonId: malformedRequest.expectedButtonId,
      subjectType: malformedRequest.subjectType,
      subjectId: malformedRequest.subjectId,
      revisionHash: malformedRequest.expectedRevisionHash,
      grantId: malformedRequest.expectedGrantId,
      capabilities: [...malformedRequest.expectedCapabilities],
      triggerSource: malformedRequest.triggerSource,
      createdAgoMs: 1,
      expiresInMs: 998,
      remainingNativeCalls: 1,
      cancelled: false,
    };

    expect(nativeSessionResponseMatches(response, malformedRequest)).toBe(false);
    expect(nativeSessionStatusMatches(status, malformedRequest, 1)).toBe(false);
  });

  it("maps stable native codes without parsing message strings", () => {
    const typed = toNativeExecutionError({
      code: "SESSION_EXPIRED",
      message: "The native execution session expired.",
      ignored: "secret native detail",
    });
    expect(typed).toBeInstanceOf(NativeExecutionError);
    expect(typed.code).toBe("SESSION_EXPIRED");

    const opaque = toNativeExecutionError(
      new Error("SQL at C:\\private\\nobodyworld\\core.db failed"),
    );
    expect(opaque.code).toBe("PLATFORM_FAILURE");
    expect(opaque.message).not.toContain("core.db");
  });

  it.each([
    "CONTEXT_MISMATCH",
    "AMBIGUOUS_TRIGGER",
    "HOTKEY_REGISTRATION_DENIED",
    "HOTKEY_REGISTRATION_AMBIGUOUS",
    "HOTKEY_REGISTRATION_FAILED",
  ] as const)("preserves the stable %s code", (code) => {
    expect(toNativeExecutionError({ code }).code).toBe(code);
  });
});
