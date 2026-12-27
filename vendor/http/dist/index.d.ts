import { type SerializedError } from "@nobodyworld/contracts";
export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type Sleep = (milliseconds: number) => Promise<void>;
export interface RetryPolicy {
    readonly maxAttempts: number;
    readonly baseDelayMs: number;
    readonly maxDelayMs: number;
    readonly retryableStatuses: ReadonlySet<number>;
    readonly retryUnsafeMethods: boolean;
}
export interface HttpClientOptions {
    readonly baseUrl?: string;
    readonly fetch?: FetchLike;
    readonly defaultHeaders?: HeadersInit;
    readonly timeoutMs?: number;
    readonly maxResponseBytes?: number;
    readonly retry?: Partial<RetryPolicy> | false;
    readonly sleep?: Sleep;
}
export interface HttpRequestOptions extends Omit<RequestInit, "body"> {
    readonly timeoutMs?: number;
    readonly maxResponseBytes?: number;
    readonly retry?: Partial<RetryPolicy> | false;
    readonly body?: BodyInit | null;
}
export declare class HttpError extends Error {
    readonly code: string;
    readonly status: number | undefined;
    readonly url: string;
    readonly retryable: boolean;
    readonly causeError: SerializedError | undefined;
    constructor(message: string, options: {
        code: string;
        url: string;
        status?: number;
        retryable?: boolean;
        cause?: unknown;
    });
}
export interface HttpClient {
    request(input: string | URL, options?: HttpRequestOptions): Promise<Response>;
    text(input: string | URL, options?: HttpRequestOptions): Promise<string>;
    json<T>(input: string | URL, options?: HttpRequestOptions): Promise<T>;
    postJson<TResponse, TBody = unknown>(input: string | URL, body: TBody, options?: HttpRequestOptions): Promise<TResponse>;
}
export declare function createHttpClient(options?: HttpClientOptions): HttpClient;
