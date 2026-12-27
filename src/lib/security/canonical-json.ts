export type CanonicalJsonErrorCode =
  | "CANONICAL_JSON_UNSUPPORTED"
  | "CANONICAL_JSON_CYCLE"
  | "CANONICAL_JSON_NON_FINITE";

export class CanonicalJsonError extends Error {
  constructor(
    readonly code: CanonicalJsonErrorCode,
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = "CanonicalJsonError";
  }
}

const OMIT = Symbol("canonical-json-omit");

function fail(
  code: CanonicalJsonErrorCode,
  path: string,
  detail: string,
): never {
  throw new CanonicalJsonError(
    code,
    `Cannot canonicalize ${detail} at ${path}`,
    path,
  );
}

function normalize(
  value: unknown,
  path: string,
  ancestors: Set<object>,
): unknown | typeof OMIT {
  if (value === undefined) return OMIT;
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return fail("CANONICAL_JSON_NON_FINITE", path, "a non-finite number");
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint"
  ) {
    return fail(
      "CANONICAL_JSON_UNSUPPORTED",
      path,
      `unsupported ${typeof value} value`,
    );
  }
  if (typeof value !== "object") {
    return fail("CANONICAL_JSON_UNSUPPORTED", path, "an unsupported value");
  }
  if (ancestors.has(value)) {
    return fail("CANONICAL_JSON_CYCLE", path, "a cyclic value");
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const output: unknown[] = [];
      value.forEach((item, index) => {
        const normalized = normalize(item, `${path}[${index}]`, ancestors);
        if (normalized !== OMIT) output.push(normalized);
      });
      return output;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return fail(
        "CANONICAL_JSON_UNSUPPORTED",
        path,
        "an unsupported class instance",
      );
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return fail(
        "CANONICAL_JSON_UNSUPPORTED",
        path,
        "an object with symbol keys",
      );
    }

    // A normal object would route an own "__proto__" key through
    // Object.prototype's legacy setter and silently drop it. Canonical JSON
    // must preserve every supported own enumerable string key.
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor?.get || descriptor?.set) {
        return fail(
          "CANONICAL_JSON_UNSUPPORTED",
          `${path}.${key}`,
          "an accessor property",
        );
      }
      const normalized = normalize(
        (value as Record<string, unknown>)[key],
        `${path}.${key}`,
        ancestors,
      );
      if (normalized !== OMIT) output[key] = normalized;
    }
    return output;
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalJson(value: unknown): string {
  const normalized = normalize(value, "$", new Set());
  if (normalized === OMIT) {
    fail("CANONICAL_JSON_UNSUPPORTED", "$", "a top-level undefined value");
  }
  return JSON.stringify(normalized);
}
