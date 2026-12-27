import { serializeError } from "@nobodyworld/contracts";
export const logLevels = ["debug", "info", "warn", "error", "fatal"];
const defaultSensitiveKey = (key) => /pass(word)?|token|secret|authorization|cookie|api[-_]?key/i.test(key);
const REDACTED = "[REDACTED]";
function sanitize(value, redactKey, seen, depth = 0) {
    if (depth > 8)
        return "[MAX_DEPTH]";
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean")
        return value;
    if (typeof value === "bigint")
        return value.toString();
    if (value instanceof Date)
        return value.toISOString();
    if (value instanceof Error)
        return serializeError(value);
    if (typeof value !== "object")
        return String(value);
    if (seen.has(value))
        return "[CIRCULAR]";
    seen.add(value);
    if (Array.isArray(value))
        return value.map((entry) => sanitize(entry, redactKey, seen, depth + 1));
    const output = {};
    for (const [key, entry] of Object.entries(value)) {
        output[key] = redactKey(key) ? REDACTED : sanitize(entry, redactKey, seen, depth + 1);
    }
    return output;
}
function sanitizeContext(context, redactKey) {
    return sanitize(context, redactKey, new WeakSet());
}
export function createLogger(options = {}) {
    const minimum = logLevels.indexOf(options.level ?? "info");
    const sinks = options.sinks ?? [createConsoleSink()];
    const now = options.now ?? (() => new Date());
    const redactKey = options.redactKey ?? defaultSensitiveKey;
    const baseContext = options.context ?? {};
    const pending = new Set();
    const emit = (level, message, context = {}, error) => {
        if (logLevels.indexOf(level) < minimum)
            return;
        const entry = {
            timestamp: now().toISOString(),
            level,
            message,
            context: sanitizeContext({ ...baseContext, ...context }, redactKey),
            ...(error === undefined ? {} : { error: serializeError(error) }),
        };
        for (const sink of sinks) {
            try {
                const result = sink.write(entry);
                if (result instanceof Promise) {
                    const tracked = result.catch((sinkError) => options.onSinkError?.(sinkError, entry)).finally(() => pending.delete(tracked));
                    pending.add(tracked);
                }
            }
            catch (sinkError) {
                options.onSinkError?.(sinkError, entry);
            }
        }
    };
    return {
        debug: (message, context) => emit("debug", message, context),
        info: (message, context) => emit("info", message, context),
        warn: (message, context) => emit("warn", message, context),
        error: (message, error, context) => emit("error", message, context, error),
        fatal: (message, error, context) => emit("fatal", message, context, error),
        child: (context) => createLogger({ ...options, context: { ...baseContext, ...context }, sinks, now, redactKey }),
        flush: async () => {
            await Promise.allSettled([...pending]);
            await Promise.allSettled(sinks.map(async (sink) => sink.flush?.()));
        },
    };
}
export function createConsoleSink(consoleLike = console) {
    return {
        write(entry) {
            const method = entry.level === "debug" ? "debug" : entry.level === "info" ? "info" : entry.level === "warn" ? "warn" : "error";
            consoleLike[method](`[${entry.timestamp}] ${entry.level.toUpperCase()} ${entry.message}`, entry.context, entry.error ?? "");
        },
    };
}
export function createMemorySink(capacity = 500) {
    if (!Number.isInteger(capacity) || capacity < 1)
        throw new RangeError("capacity must be a positive integer");
    const entries = [];
    return {
        get entries() { return entries; },
        write(entry) {
            entries.push(entry);
            if (entries.length > capacity)
                entries.splice(0, entries.length - capacity);
        },
        clear() { entries.splice(0, entries.length); },
    };
}
