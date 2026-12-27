import { vi } from "vitest";
import type { PlatformAPI } from "../../src/lib/engine/interfaces";
import type {
  BeginNativeSessionRequest,
  NativeExecutionAuthorization,
  NativeSessionAPI,
} from "../../src/lib/security/native-execution-session";

export function addNativeSessionFixture(platform: PlatformAPI): PlatformAPI {
  let activeRequest: BeginNativeSessionRequest | undefined;
  const activeTtlMs = (): number => activeRequest?.requestedTtlMs ?? 120_000;
  const nativeSessions: NativeSessionAPI = {
    begin: vi.fn(async (request: BeginNativeSessionRequest) => {
      activeRequest = request;
      return {
        executionId: request.executionId,
        buttonId: request.expectedButtonId,
        sessionToken: "t".repeat(43),
        subjectType: request.subjectType,
        subjectId: request.subjectId,
        revisionHash: request.expectedRevisionHash,
        grantId: request.expectedGrantId,
        capabilities: [...request.expectedCapabilities],
        expiresInMs: activeTtlMs(),
        maxNativeCalls: request.requestedMaxNativeCalls ?? 500,
      };
    }),
    close: vi.fn(async (_authorization: NativeExecutionAuthorization) => undefined),
    cancel: vi.fn(async (_authorization: NativeExecutionAuthorization) => undefined),
    status: vi.fn(async (authorization: NativeExecutionAuthorization) => {
      if (!activeRequest) throw new Error("No active native fixture session");
      return {
        executionId: authorization.executionId,
        buttonId: activeRequest.expectedButtonId,
        subjectType: activeRequest.subjectType,
        subjectId: activeRequest.subjectId,
        revisionHash: activeRequest.expectedRevisionHash,
        grantId: activeRequest.expectedGrantId,
        capabilities: [...activeRequest.expectedCapabilities],
        expiresInMs: activeTtlMs(),
        triggerSource: activeRequest.triggerSource,
        createdAgoMs: 0,
        remainingNativeCalls: 500,
        cancelled: false,
      };
    }),
    revalidate: vi.fn(async (authorization: NativeExecutionAuthorization) => {
      if (!activeRequest) throw new Error("No active native fixture session");
      return {
        executionId: authorization.executionId,
        buttonId: activeRequest.expectedButtonId,
        subjectType: activeRequest.subjectType,
        subjectId: activeRequest.subjectId,
        revisionHash: activeRequest.expectedRevisionHash,
        grantId: activeRequest.expectedGrantId,
        capabilities: [...activeRequest.expectedCapabilities],
        expiresInMs: activeTtlMs(),
        triggerSource: activeRequest.triggerSource,
        createdAgoMs: 0,
        remainingNativeCalls: 500,
        cancelled: false,
      };
    }),
  };
  platform.nativeSessions = nativeSessions;
  platform.withNativeAuthorization = vi.fn(() => platform);
  return platform;
}
