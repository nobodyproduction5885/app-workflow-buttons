import type { Capability } from "../engine/capabilities";
import {
  MAX_EXECUTION_TIMEOUT_MS,
  MIN_EXECUTION_TIMEOUT_MS,
} from "../engine/execution-timeout";
import type { LiveAuthorizationSnapshot } from "./workflow-revision";

// Preserve the legacy host default for direct callers. The engine always sends
// an explicit, validated per-execution budget.
const LEGACY_NATIVE_SESSION_DEFAULT_TTL_MS = 120_000;

export const NATIVE_EXECUTION_ERROR_CODES = [
  "AUTHORIZATION_REQUIRED",
  "NATIVE_CONSENT_DENIED",
  "CONTEXT_MISMATCH",
  "AMBIGUOUS_TRIGGER",
  "HOTKEY_REGISTRATION_DENIED",
  "HOTKEY_REGISTRATION_AMBIGUOUS",
  "HOTKEY_REGISTRATION_FAILED",
  "SESSION_NOT_FOUND",
  "SESSION_EXPIRED",
  "SESSION_CANCELLED",
  "SESSION_WINDOW_MISMATCH",
  "SESSION_TOKEN_INVALID",
  "CAPABILITY_DENIED",
  "REVISION_MISMATCH",
  "GRANT_NOT_FOUND",
  "GRANT_REVOKED",
  "GRANT_MALFORMED",
  "SUBJECT_NOT_FOUND",
  "SUBJECT_DISABLED",
  "INVALID_INPUT",
  "TARGET_NOT_FOUND",
  "TARGET_AMBIGUOUS",
  "TIMEOUT",
  "RATE_LIMITED",
  "PLATFORM_FAILURE",
] as const;

export type NativeExecutionErrorCode =
  (typeof NATIVE_EXECUTION_ERROR_CODES)[number];

const NATIVE_ERROR_CODE_SET = new Set<string>(NATIVE_EXECUTION_ERROR_CODES);

export class NativeExecutionError extends Error {
  readonly name = "NativeExecutionError";

  constructor(
    readonly code: NativeExecutionErrorCode,
    message = "Native execution was denied.",
  ) {
    super(message);
  }
}

export function toNativeExecutionError(error: unknown): NativeExecutionError {
  if (error instanceof NativeExecutionError) return error;
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    NATIVE_ERROR_CODE_SET.has(error.code)
  ) {
    return new NativeExecutionError(
      error.code as NativeExecutionErrorCode,
      "message" in error && typeof error.message === "string"
        ? error.message
        : "Native execution was denied.",
    );
  }
  return new NativeExecutionError(
    "PLATFORM_FAILURE",
    "The native host could not complete the request.",
  );
}

export type NativeTriggerSource =
  | "button-list"
  | "tool"
  | "widget"
  | "palette"
  | "quick-trigger"
  | "hotkey";

export interface NativeExecutionAuthorization {
  executionId: string;
  sessionToken: string;
}

export interface BeginNativeSessionRequest {
  executionId: string;
  expectedButtonId: string;
  subjectType: LiveAuthorizationSnapshot["subjectType"];
  subjectId: string;
  expectedRevisionHash: string;
  expectedGrantId: string;
  expectedCapabilities: Capability[];
  triggerSource: NativeTriggerSource;
  requestedTtlMs?: number;
  requestedMaxNativeCalls?: number;
}

export interface BeginNativeSessionResponse {
  executionId: string;
  buttonId: string;
  sessionToken: string;
  subjectType: LiveAuthorizationSnapshot["subjectType"];
  subjectId: string;
  revisionHash: string;
  grantId: string;
  capabilities: Capability[];
  expiresInMs: number;
  maxNativeCalls: number;
}

export interface NativeSessionStatus
  extends Omit<BeginNativeSessionResponse, "sessionToken" | "maxNativeCalls"> {
  triggerSource: NativeTriggerSource;
  createdAgoMs: number;
  remainingNativeCalls: number;
  cancelled: boolean;
}

export interface NativeSessionAPI {
  begin(request: BeginNativeSessionRequest): Promise<BeginNativeSessionResponse>;
  close(authorization: NativeExecutionAuthorization): Promise<void>;
  cancel(authorization: NativeExecutionAuthorization): Promise<void>;
  status(
    authorization: NativeExecutionAuthorization,
  ): Promise<NativeSessionStatus>;
  revalidate(
    authorization: NativeExecutionAuthorization,
  ): Promise<NativeSessionStatus>;
}

export interface NativeHotkeyTriggerResolution {
  buttonId: string;
  subjectType: LiveAuthorizationSnapshot["subjectType"];
  subjectId: string;
  revisionHash: string;
  grantId: string;
  capabilities: Capability[];
}

export function nativeSessionResponseMatches(
  response: BeginNativeSessionResponse,
  request: BeginNativeSessionRequest,
): boolean {
  const requestedTtlMs =
    request.requestedTtlMs ?? LEGACY_NATIVE_SESSION_DEFAULT_TTL_MS;
  if (
    !Number.isInteger(requestedTtlMs) ||
    requestedTtlMs < MIN_EXECUTION_TIMEOUT_MS ||
    requestedTtlMs > MAX_EXECUTION_TIMEOUT_MS
  ) {
    return false;
  }
  const requestedMaxNativeCalls = Math.max(
    1,
    Math.min(request.requestedMaxNativeCalls ?? 500, 1_000),
  );
  return (
    response.executionId === request.executionId &&
    response.buttonId === request.expectedButtonId &&
    response.subjectType === request.subjectType &&
    response.subjectId === request.subjectId &&
    response.revisionHash === request.expectedRevisionHash &&
    response.grantId === request.expectedGrantId &&
    Array.isArray(response.capabilities) &&
    response.capabilities.length === request.expectedCapabilities.length &&
    response.capabilities.every(
      (capability, index) =>
        capability === request.expectedCapabilities[index],
    ) &&
    typeof response.sessionToken === "string" &&
    response.sessionToken.length >= 43 &&
    Number.isFinite(response.expiresInMs) &&
    response.expiresInMs === requestedTtlMs &&
    Number.isInteger(response.maxNativeCalls) &&
    response.maxNativeCalls > 0 &&
    response.maxNativeCalls <= requestedMaxNativeCalls
  );
}

export function nativeSessionStatusMatches(
  status: NativeSessionStatus,
  request: BeginNativeSessionRequest,
  acceptedMaxNativeCalls = Math.max(
    1,
    Math.min(request.requestedMaxNativeCalls ?? 500, 1_000),
  ),
): boolean {
  const requestedTtlMs =
    request.requestedTtlMs ?? LEGACY_NATIVE_SESSION_DEFAULT_TTL_MS;
  if (
    !Number.isInteger(requestedTtlMs) ||
    requestedTtlMs < MIN_EXECUTION_TIMEOUT_MS ||
    requestedTtlMs > MAX_EXECUTION_TIMEOUT_MS
  ) {
    return false;
  }
  return (
    status.executionId === request.executionId &&
    status.buttonId === request.expectedButtonId &&
    status.subjectType === request.subjectType &&
    status.subjectId === request.subjectId &&
    status.revisionHash === request.expectedRevisionHash &&
    status.grantId === request.expectedGrantId &&
    status.triggerSource === request.triggerSource &&
    Array.isArray(status.capabilities) &&
    status.capabilities.length === request.expectedCapabilities.length &&
    status.capabilities.every(
      (capability, index) =>
        capability === request.expectedCapabilities[index],
    ) &&
    Number.isFinite(status.createdAgoMs) &&
    status.createdAgoMs >= 0 &&
    Number.isFinite(status.expiresInMs) &&
    status.expiresInMs > 0 &&
    status.expiresInMs <= requestedTtlMs &&
    Number.isInteger(status.remainingNativeCalls) &&
    status.remainingNativeCalls >= 0 &&
    status.remainingNativeCalls <= acceptedMaxNativeCalls &&
    status.cancelled === false
  );
}
