export function ok(value) {
    return { ok: true, value };
}
export function err(error) {
    return { ok: false, error };
}
export function isOk(result) {
    return result.ok;
}
export function isErr(result) {
    return !result.ok;
}
export function createVersionedEnvelope(schema, version, payload, now = () => new Date()) {
    if (!schema.trim())
        throw new TypeError("schema must not be empty");
    if (!version.trim())
        throw new TypeError("version must not be empty");
    return { schema, version, createdAt: now().toISOString(), payload };
}
export function serializeError(error) {
    if (error instanceof Error) {
        const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
        return {
            name: error.name,
            message: error.message,
            ...(code ? { code } : {}),
            ...(error.stack ? { stack: error.stack } : {}),
        };
    }
    if (typeof error === "string")
        return { name: "Error", message: error };
    return { name: "UnknownError", message: "An unknown error occurred." };
}
