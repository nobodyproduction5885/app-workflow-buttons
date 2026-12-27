import type { ToolDefinition } from "../lib/platform-orchestrator";
import { workflowButtonsToolDefinitions } from "./index";

export type ToolJsonSchema = {
    name: string;
    description?: string;
    jsonSchema: {
        type: "object";
        additionalProperties: false;
        properties: Record<string, unknown>;
        required?: string[];
    };
};

function parameterTypeToJsonSchema(param: {
    type: string;
    description?: string;
    default?: unknown;
}): Record<string, unknown> {
    const base: Record<string, unknown> = {};

    switch (param.type) {
        case "string":
            base.type = "string";
            break;
        case "number":
            base.type = "number";
            break;
        case "boolean":
            base.type = "boolean";
            break;
        case "object":
            base.type = "object";
            break;
        case "array":
            base.type = "array";
            // ToolDefinition doesn't currently encode item type; default to string.
            base.items = { type: "string" };
            break;
        default:
            // Fall back to permissive schema if tool param types evolve.
            base.type = ["string", "number", "boolean", "object", "array", "null"];
            break;
    }

    if (param.description) base.description = param.description;
    if (param.default !== undefined) base.default = param.default;
    return base;
}

export function toolDefinitionToJsonSchema(def: ToolDefinition): ToolJsonSchema {
    const params = def.parameters;
    const jsonSchema: ToolJsonSchema["jsonSchema"] = Array.isArray(params)
        ? (() => {
            const properties: Record<string, unknown> = {};
            const required: string[] = [];

            for (const param of params) {
                properties[param.name] = parameterTypeToJsonSchema(param);
                if (param.required) required.push(param.name);
            }

            return {
                type: "object",
                additionalProperties: false,
                properties,
                required: required.length > 0 ? required : undefined,
            };
        })()
        : {
            type: "object",
            additionalProperties: false,
            properties: (params ?? {}) as Record<string, unknown>,
        };

    return {
        name: def.name,
        description: def.description,
        jsonSchema,
    };
}

/**
 * JSON Schema-ish representations of the Workflow Buttons tool args.
 *
 * Useful for docs, UI forms, or future runtime validation.
 */
export const workflowButtonsToolJsonSchemas: ToolJsonSchema[] =
    workflowButtonsToolDefinitions.map(toolDefinitionToJsonSchema);
