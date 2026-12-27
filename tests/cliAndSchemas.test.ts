import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli";
import {
  toolDefinitionToJsonSchema,
  workflowButtonsToolJsonSchemas,
} from "../src/tools/schemas";

describe("workflow-buttons CLI", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    delete (globalThis as { __TAURI__?: unknown }).__TAURI__;
    process.exitCode = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { __TAURI__?: unknown }).__TAURI__;
    process.exitCode = 0;
  });

  afterAll(() => {
    process.exitCode = 0;
  });

  it.each([[], ["help"], ["--help"], ["-h"]])(
    "prints help for %j",
    (argv) => {
      runCli(argv);
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining("workflow-buttons CLI"),
      );
    },
  );

  it("reports Node runtime details outside Tauri", () => {
    runCli(["doctor"]);
    expect(console.log).toHaveBeenCalledWith("tauri: no");
    expect(console.log).toHaveBeenCalledWith(`node: ${process.version}`);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('"appId": "workflow-buttons"'),
    );
  });

  it("recognizes the Tauri runtime", () => {
    (globalThis as { __TAURI__?: unknown }).__TAURI__ = {};
    runCli(["doctor"]);
    expect(console.log).toHaveBeenCalledWith("tauri: yes");
  });

  it("sets a stable exit code for an unknown command", () => {
    runCli(["not-a-command"]);
    expect(console.error).toHaveBeenCalledWith(
      "Unknown command: not-a-command",
    );
    expect(process.exitCode).toBe(2);
  });
});

describe("tool JSON schemas", () => {
  it("maps every supported parameter type, metadata, and fallback", () => {
    const schema = toolDefinitionToJsonSchema({
      name: "test_tool",
      description: "Test tool",
      parameters: [
        {
          name: "text",
          type: "string",
          description: "Some text",
          required: true,
        },
        { name: "count", type: "number", default: 3 },
        { name: "enabled", type: "boolean" },
        { name: "metadata", type: "object" },
        { name: "items", type: "array" },
        { name: "future", type: "future" },
      ],
    } as never);

    expect(schema).toEqual({
      name: "test_tool",
      description: "Test tool",
      jsonSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          text: {
            type: "string",
            description: "Some text",
          },
          count: { type: "number", default: 3 },
          enabled: { type: "boolean" },
          metadata: { type: "object" },
          items: { type: "array", items: { type: "string" } },
          future: {
            type: ["string", "number", "boolean", "object", "array", "null"],
          },
        },
        required: ["text"],
      },
    });
  });

  it("preserves object-form schemas and omits an empty required list", () => {
    const objectSchema = toolDefinitionToJsonSchema({
      name: "object_tool",
      parameters: { value: { type: "integer" } },
    } as never);
    const emptySchema = toolDefinitionToJsonSchema({
      name: "empty_tool",
      parameters: [],
    } as never);

    expect(objectSchema.jsonSchema.properties).toEqual({
      value: { type: "integer" },
    });
    expect(emptySchema.jsonSchema.required).toBeUndefined();
    expect(workflowButtonsToolJsonSchemas.length).toBeGreaterThan(0);
    expect(
      workflowButtonsToolJsonSchemas.every(
        (schema) => schema.jsonSchema.additionalProperties === false,
      ),
    ).toBe(true);
  });
});
