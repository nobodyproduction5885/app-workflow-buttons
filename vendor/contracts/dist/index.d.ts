export type Brand<TValue, TBrand extends string> = TValue & {
    readonly __brand: TBrand;
};
export interface SerializedError {
    readonly name: string;
    readonly message: string;
    readonly code?: string;
    readonly stack?: string;
    readonly details?: Readonly<Record<string, unknown>>;
}
export type Result<TValue, TError = SerializedError> = {
    readonly ok: true;
    readonly value: TValue;
} | {
    readonly ok: false;
    readonly error: TError;
};
export declare function ok<TValue>(value: TValue): Result<TValue, never>;
export declare function err<TError>(error: TError): Result<never, TError>;
export declare function isOk<TValue, TError>(result: Result<TValue, TError>): result is {
    ok: true;
    value: TValue;
};
export declare function isErr<TValue, TError>(result: Result<TValue, TError>): result is {
    ok: false;
    error: TError;
};
export interface VersionedEnvelope<TPayload> {
    readonly schema: string;
    readonly version: string;
    readonly createdAt: string;
    readonly payload: TPayload;
}
export interface CapabilityDescriptor {
    readonly id: string;
    readonly version: string;
    readonly description?: string;
    readonly optional?: boolean;
}
export interface ExtensionManifest {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly apiVersion: string;
    readonly description?: string;
    readonly capabilities?: readonly CapabilityDescriptor[];
    readonly metadata?: Readonly<Record<string, string>>;
}
export interface OperationMetadata {
    readonly operationId?: string;
    readonly requestId?: string;
    readonly actorId?: string;
    readonly startedAt?: string;
}
export declare function createVersionedEnvelope<TPayload>(schema: string, version: string, payload: TPayload, now?: () => Date): VersionedEnvelope<TPayload>;
export declare function serializeError(error: unknown): SerializedError;
