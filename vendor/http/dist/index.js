import { serializeError } from "@nobodyworld/contracts";
export class HttpError extends Error {
    code;
    status;
    url;
    retryable;
    causeError;
    constructor(message, options) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = "HttpError";
        this.code = options.code;
        this.url = options.url;
        this.status = options.status;
        this.retryable = options.retryable ?? false;
        this.causeError = options.cause === undefined ? undefined : serializeError(options.cause);
    }
}
const defaultRetry = {
    maxAttempts: 3,
    baseDelayMs: 250,
    maxDelayMs: 3_000,
    retryableStatuses: new Set([408, 429, 500, 502, 503, 504]),
    retryUnsafeMethods: false,
};
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const defaultSleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
function resolveRetry(base, override) {
    if (override === false)
        return false;
    return { ...base, ...(override ?? {}) };
}
function combineAbortSignal(signal, timeoutMs) {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, "TimeoutError")), timeoutMs);
    return {
        signal: controller.signal,
        cleanup: () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        },
    };
}
async function readBounded(response, maxBytes) {
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
        throw new HttpError(`Response exceeds ${maxBytes} bytes`, { code: "RESPONSE_TOO_LARGE", url: response.url, status: response.status });
    }
    if (!response.body) {
        const text = await response.text();
        if (new TextEncoder().encode(text).byteLength > maxBytes) {
            throw new HttpError(`Response exceeds ${maxBytes} bytes`, { code: "RESPONSE_TOO_LARGE", url: response.url, status: response.status });
        }
        return text;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done)
            break;
        if (!value)
            continue;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            throw new HttpError(`Response exceeds ${maxBytes} bytes`, { code: "RESPONSE_TOO_LARGE", url: response.url, status: response.status });
        }
        chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
}
function retryDelay(attempt, policy, response) {
    const retryAfter = response?.headers.get("retry-after");
    if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds))
            return Math.min(policy.maxDelayMs, Math.max(0, seconds * 1_000));
        const date = Date.parse(retryAfter);
        if (Number.isFinite(date))
            return Math.min(policy.maxDelayMs, Math.max(0, date - Date.now()));
    }
    return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** Math.max(0, attempt - 1));
}
export function createHttpClient(options = {}) {
    const fetchLike = options.fetch ?? globalThis.fetch?.bind(globalThis);
    if (!fetchLike)
        throw new Error("No fetch implementation is available.");
    const timeoutMs = options.timeoutMs ?? 15_000;
    const maxResponseBytes = options.maxResponseBytes ?? 5_000_000;
    const defaultPolicy = resolveRetry(defaultRetry, options.retry);
    const sleep = options.sleep ?? defaultSleep;
    const resolveUrl = (input) => {
        if (input instanceof URL)
            return input;
        return options.baseUrl ? new URL(input, options.baseUrl) : new URL(input);
    };
    const request = async (input, requestOptions = {}) => {
        const { timeoutMs: requestTimeoutMs, maxResponseBytes: _requestMaxResponseBytes, retry: requestRetry, ...fetchOptions } = requestOptions;
        const url = resolveUrl(input);
        const method = (fetchOptions.method ?? "GET").toUpperCase();
        const policy = resolveRetry(defaultPolicy === false ? defaultRetry : defaultPolicy, requestRetry ?? defaultPolicy);
        const attempts = policy === false || (!safeMethods.has(method) && !policy.retryUnsafeMethods) ? 1 : policy.maxAttempts;
        let lastError;
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
            const combined = combineAbortSignal(fetchOptions.signal, requestTimeoutMs ?? timeoutMs);
            try {
                const headers = new Headers(options.defaultHeaders);
                new Headers(fetchOptions.headers).forEach((value, key) => headers.set(key, value));
                const response = await fetchLike(url, { ...fetchOptions, method, headers, signal: combined.signal });
                if (response.ok)
                    return response;
                const retryable = policy !== false && policy.retryableStatuses.has(response.status);
                if (!retryable || attempt === attempts) {
                    throw new HttpError(`HTTP ${response.status} ${response.statusText}`.trim(), {
                        code: "HTTP_STATUS",
                        url: url.toString(),
                        status: response.status,
                        retryable,
                    });
                }
                await sleep(retryDelay(attempt, policy, response));
            }
            catch (error) {
                if (error instanceof HttpError)
                    throw error;
                lastError = error;
                const aborted = combined.signal.aborted;
                const retryable = !aborted && policy !== false && attempt < attempts;
                if (!retryable) {
                    throw new HttpError(aborted ? "HTTP request was aborted" : "HTTP request failed", {
                        code: aborted ? (combined.signal.reason instanceof DOMException && combined.signal.reason.name === "TimeoutError" ? "TIMEOUT" : "ABORTED") : "NETWORK_ERROR",
                        url: url.toString(),
                        retryable: !aborted,
                        cause: error,
                    });
                }
                await sleep(retryDelay(attempt, policy));
            }
            finally {
                combined.cleanup();
            }
        }
        throw new HttpError("HTTP request failed", { code: "NETWORK_ERROR", url: url.toString(), cause: lastError });
    };
    const text = async (input, requestOptions = {}) => {
        const response = await request(input, requestOptions);
        return readBounded(response, requestOptions.maxResponseBytes ?? maxResponseBytes);
    };
    const json = async (input, requestOptions = {}) => {
        const body = await text(input, requestOptions);
        try {
            return JSON.parse(body);
        }
        catch (error) {
            throw new HttpError("Response was not valid JSON", { code: "INVALID_JSON", url: resolveUrl(input).toString(), cause: error });
        }
    };
    return {
        request,
        text,
        json,
        postJson: async (input, body, requestOptions = {}) => json(input, {
            ...requestOptions,
            method: "POST",
            headers: { "content-type": "application/json", ...Object.fromEntries(new Headers(requestOptions.headers)) },
            body: JSON.stringify(body),
        }),
    };
}
