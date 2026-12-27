import { afterEach, describe, expect, it, vi } from "vitest";
import type { Button, ButtonAction, Workflow } from "../src/lib/core";
import {
  CanonicalJsonError,
  canonicalJson,
  createExecutableProjection,
  deriveExecutableRevision,
  WorkflowRevisionError,
} from "../src/lib/security";

type TestWorkflow = Workflow & {
  createdAt?: string;
  updatedAt?: string;
};

function workflowFixture(): TestWorkflow {
  return {
    id: "workflow-1",
    name: "Revision fixture",
    description: "Non-executable description",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-02T00:00:00.000Z",
    variables: [
      {
        id: "variable-1",
        name: "message",
        type: "string",
        initialValue: { second: 2, first: 1 },
      },
    ],
    ops: [
      {
        id: "operation-1",
        kind: "assign",
        inputs: {
          value: {
            type: "literal",
            value: { second: "two", first: "one" },
          },
        },
        outputs: { result: "variable-1" },
        next: "operation-2",
      },
      {
        id: "operation-2",
        kind: "log",
        inputs: { message: { type: "var", varId: "variable-1" } },
        next: null,
      },
    ],
    entryOpId: "operation-1",
    layout: {
      "operation-1": { x: 10, y: 20, layer: "main" },
      "operation-2": { x: 30, y: 40 },
    },
  };
}

function workflowButton(): Button {
  return {
    id: "button-1",
    title: "Run revision fixture",
    icon: "play",
    triggers: [],
    context: {
      type: "app",
      match: {
        processPathContains: "Workflow Buttons",
        processName: "workflow-buttons.exe",
      },
    },
    workflow: { id: "workflow-1" },
    actions: [{ type: "clipboard_set", text: "dormant secret" }],
    isEnabled: true,
  };
}

function actionButton(actions?: ButtonAction[]): Button {
  return {
    id: "action-button-1",
    title: "Action revision fixture",
    icon: "automation",
    triggers: [],
    context: { type: "global" },
    actions:
      actions ??
      [
        { type: "delay", ms: 25 },
        { type: "clipboard_set", text: "hello" },
      ],
    isEnabled: true,
  };
}

async function workflowRevision(
  workflow = workflowFixture(),
  button = workflowButton(),
): Promise<string> {
  return (await deriveExecutableRevision(button, workflow)).revisionHash;
}

async function actionRevision(button = actionButton()): Promise<string> {
  return (await deriveExecutableRevision(button, undefined)).revisionHash;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("canonicalJson", () => {
  it("sorts object keys recursively without relying on insertion order", () => {
    const left = {
      outer: { zebra: 1, alpha: { two: 2, one: 1 } },
      array: [{ right: true, left: false }],
    };
    const right = {
      array: [{ left: false, right: true }],
      outer: { alpha: { one: 1, two: 2 }, zebra: 1 },
    };

    expect(canonicalJson(left)).toBe(canonicalJson(right));
    expect(canonicalJson(left)).toBe(
      '{"array":[{"left":false,"right":true}],"outer":{"alpha":{"one":1,"two":2},"zebra":1}}',
    );
  });

  it("preserves array order and explicit null while omitting undefined", () => {
    expect(
      canonicalJson({
        keep: null,
        omit: undefined,
        values: [3, undefined, 2, 1],
      }),
    ).toBe('{"keep":null,"values":[3,2,1]}');
  });

  it("normalizes negative zero and accepts null-prototype records", () => {
    const value = Object.create(null) as Record<string, unknown>;
    value.zero = -0;
    value.nested = Object.assign(Object.create(null), { accepted: true });

    expect(canonicalJson(value)).toBe(
      '{"nested":{"accepted":true},"zero":0}',
    );
  });

  it("preserves an own __proto__ key without mutating object prototypes", () => {
    const value = JSON.parse(
      '{"safe":1,"__proto__":{"polluted":true}}',
    ) as Record<string, unknown>;

    expect(Object.hasOwn(value, "__proto__")).toBe(true);
    expect(canonicalJson(value)).toBe(
      '{"__proto__":{"polluted":true},"safe":1}',
    );
    expect(
      (Object.prototype as { polluted?: unknown }).polluted,
    ).toBeUndefined();
  });

  it.each([
    ["function", () => undefined, "CANONICAL_JSON_UNSUPPORTED"],
    ["symbol", Symbol("unsupported"), "CANONICAL_JSON_UNSUPPORTED"],
    ["bigint", 1n, "CANONICAL_JSON_UNSUPPORTED"],
    ["NaN", Number.NaN, "CANONICAL_JSON_NON_FINITE"],
    ["positive infinity", Number.POSITIVE_INFINITY, "CANONICAL_JSON_NON_FINITE"],
    ["negative infinity", Number.NEGATIVE_INFINITY, "CANONICAL_JSON_NON_FINITE"],
    ["class instance", new Date(0), "CANONICAL_JSON_UNSUPPORTED"],
  ] as const)("rejects unsupported %s values with a typed error", (_, value, code) => {
    let thrown: unknown;
    try {
      canonicalJson({ nested: value });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(CanonicalJsonError);
    expect(thrown).toMatchObject({ code, path: "$.nested" });
  });

  it("rejects cyclic values with a typed path", () => {
    const value: Record<string, unknown> = {};
    value.self = value;

    expect(() => canonicalJson(value)).toThrow(CanonicalJsonError);
    try {
      canonicalJson(value);
    } catch (error) {
      expect(error).toMatchObject({
        code: "CANONICAL_JSON_CYCLE",
        path: "$.self",
      });
    }
  });

  it("rejects symbol-keyed objects", () => {
    const symbolKeyed = { visible: true };
    Object.defineProperty(symbolKeyed, Symbol("hidden"), { value: "secret" });

    expect(() => canonicalJson(symbolKeyed)).toThrowError(
      expect.objectContaining({
        code: "CANONICAL_JSON_UNSUPPORTED",
        path: "$",
      }),
    );
  });

  it.each([
    [
      "getter",
      () =>
        Object.defineProperty({}, "secret", {
          enumerable: true,
          get: () => "not evaluated",
        }),
    ],
    [
      "setter",
      () =>
        Object.defineProperty({}, "secret", {
          enumerable: true,
          set: () => undefined,
        }),
    ],
  ])("rejects an enumerable %s without evaluating it", (_, createValue) => {
    expect(() => canonicalJson(createValue())).toThrowError(
      expect.objectContaining({
        code: "CANONICAL_JSON_UNSUPPORTED",
        path: "$.secret",
      }),
    );
  });

  it("rejects top-level undefined", () => {
    expect(() => canonicalJson(undefined)).toThrowError(
      expect.objectContaining({
        code: "CANONICAL_JSON_UNSUPPORTED",
        path: "$",
      }),
    );
  });
});

describe("workflow executable revisions", () => {
  it("is stable across nested object-key insertion order", async () => {
    const leftWorkflow = workflowFixture();
    const rightWorkflow = workflowFixture();
    leftWorkflow.variables[0].initialValue = { second: 2, first: 1 };
    rightWorkflow.variables[0].initialValue = { first: 1, second: 2 };
    leftWorkflow.ops[0].inputs = {
      secondInput: { type: "literal", value: { second: 2, first: 1 } },
      firstInput: { type: "literal", value: true },
    };
    rightWorkflow.ops[0].inputs = {
      firstInput: { type: "literal", value: true },
      secondInput: { type: "literal", value: { first: 1, second: 2 } },
    };

    const leftButton = workflowButton();
    const rightButton = workflowButton();
    leftButton.context = {
      type: "app",
      match: {
        processPathContains: "Workflow Buttons",
        processName: "workflow-buttons.exe",
      },
    };
    rightButton.context = {
      type: "app",
      match: {
        processName: "workflow-buttons.exe",
        processPathContains: "Workflow Buttons",
      },
    };

    expect(await workflowRevision(leftWorkflow, leftButton)).toBe(
      await workflowRevision(rightWorkflow, rightButton),
    );
  });

  it("is stable when only layout and timestamps change", async () => {
    const original = workflowFixture();
    const visualOnlyEdit = workflowFixture();
    visualOnlyEdit.layout = {
      "operation-1": { x: 999, y: -50, layer: "moved" },
      "operation-2": { x: 0, y: 0 },
    };
    visualOnlyEdit.createdAt = "2030-01-01T00:00:00.000Z";
    visualOnlyEdit.updatedAt = "2030-01-02T00:00:00.000Z";

    expect(await workflowRevision(original)).toBe(
      await workflowRevision(visualOnlyEdit),
    );
  });

  it.each([
    [
      "variable definition",
      (workflow: TestWorkflow) => {
        workflow.variables[0].name = "renamed";
      },
    ],
    [
      "variable initial value",
      (workflow: TestWorkflow) => {
        workflow.variables[0].initialValue = { first: 99, second: 2 };
      },
    ],
    [
      "operation kind",
      (workflow: TestWorkflow) => {
        workflow.ops[0].kind = "log";
      },
    ],
    [
      "operation inputs",
      (workflow: TestWorkflow) => {
        workflow.ops[0].inputs = {
          value: { type: "literal", value: "changed" },
        };
      },
    ],
    [
      "operation outputs",
      (workflow: TestWorkflow) => {
        workflow.ops[0].outputs = { changed: "variable-1" };
      },
    ],
    [
      "control-flow edge",
      (workflow: TestWorkflow) => {
        workflow.ops[0].next = null;
      },
    ],
  ] as const)("changes after a material %s edit", async (_, mutate) => {
    const original = workflowFixture();
    const edited = workflowFixture();
    mutate(edited);

    expect(await workflowRevision(edited)).not.toBe(
      await workflowRevision(original),
    );
  });

  it("changes when the button context changes", async () => {
    const original = workflowButton();
    const edited = workflowButton();
    edited.context = { type: "global" };

    expect(await workflowRevision(workflowFixture(), edited)).not.toBe(
      await workflowRevision(workflowFixture(), original),
    );
  });

  it("includes normalized sorted unique workflow hotkey combinations", async () => {
    const left = workflowButton();
    left.triggers = [
      { type: "hotkey", hotkey: "  ctrl+alt+z  " },
      { type: "palette" },
      { type: "hotkey", hotkey: "SHIFT+F2" },
      { type: "hotkey", hotkey: "CTRL+ALT+Z" },
    ];
    const normalizedEquivalent = workflowButton();
    normalizedEquivalent.triggers = [
      { type: "hotkey", hotkey: " shift+f2 " },
      { type: "hotkey", hotkey: "ctrl+alt+z" },
    ];
    const changed = workflowButton();
    changed.triggers = [{ type: "hotkey", hotkey: "Ctrl+Alt+Y" }];

    expect(createExecutableProjection(left, workflowFixture())).toHaveProperty(
      "hotkeyTriggers",
      ["CTRL+ALT+Z", "SHIFT+F2"],
    );
    expect(await workflowRevision(workflowFixture(), left)).toBe(
      await workflowRevision(workflowFixture(), normalizedEquivalent),
    );
    expect(await workflowRevision(workflowFixture(), changed)).not.toBe(
      await workflowRevision(workflowFixture(), left),
    );
  });

  it("excludes dormant button actions when a workflow is referenced", async () => {
    const original = workflowButton();
    const dormantEdit = workflowButton();
    dormantEdit.actions = [
      { type: "run_command", command: "different dormant action", shell: true },
    ];

    expect(await workflowRevision(workflowFixture(), dormantEdit)).toBe(
      await workflowRevision(workflowFixture(), original),
    );
    expect(createExecutableProjection(dormantEdit, workflowFixture())).not.toHaveProperty(
      "actions",
    );
  });

  it.each([
    ["omitted workflow", undefined],
    [
      "mismatched workflow",
      { ...workflowFixture(), id: "different-workflow-id" },
    ],
  ] as const)("rejects a referenced %s", async (_, workflow) => {
    await expect(
      deriveExecutableRevision(workflowButton(), workflow),
    ).rejects.toMatchObject({
      name: "WorkflowRevisionError",
      code: "WORKFLOW_REVISION_INVALID",
    });
  });

  it("wraps unsupported executable values in a typed revision error", async () => {
    const workflow = workflowFixture();
    workflow.variables[0].initialValue = new Date(0);

    await expect(workflowRevision(workflow)).rejects.toMatchObject({
      name: "WorkflowRevisionError",
      code: "WORKFLOW_REVISION_INVALID",
    });
  });

  it("returns a typed error when Web Crypto is unavailable", async () => {
    vi.stubGlobal("crypto", undefined);

    await expect(workflowRevision()).rejects.toBeInstanceOf(
      WorkflowRevisionError,
    );
    await expect(workflowRevision()).rejects.toMatchObject({
      code: "WORKFLOW_CRYPTO_UNAVAILABLE",
    });
  });

  it("uses the versioned lowercase SHA-256 revision format", async () => {
    const revision = await workflowRevision();

    expect(revision).toMatch(/^wb1:[0-9a-f]{64}$/);
  });

  it("accepts an injected ArrayBuffer view digest for deterministic tests", async () => {
    const digest = vi.fn(async (bytes: Uint8Array) => {
      expect(new TextDecoder().decode(bytes)).toContain(
        '"projectionSchemaVersion":1',
      );
      return new Uint8Array(32).fill(15);
    });

    await expect(
      deriveExecutableRevision(workflowButton(), workflowFixture(), { digest }),
    ).resolves.toMatchObject({
      subjectType: "workflow",
      subjectId: "workflow-1",
      displayName: "Revision fixture",
      revisionHash: `wb1:${"0f".repeat(32)}`,
    });
    expect(digest).toHaveBeenCalledOnce();
  });

  it("rejects injected digests that are not exactly 32 bytes", async () => {
    await expect(
      deriveExecutableRevision(actionButton(), undefined, {
        digest: async () => new Uint8Array(31).buffer,
      }),
    ).rejects.toMatchObject({
      name: "WorkflowRevisionError",
      code: "WORKFLOW_REVISION_INVALID",
      message: "SHA-256 digest must contain exactly 32 bytes",
    });
  });

  it("wraps non-revision failures from an injected digest", async () => {
    const digestFailure = new Error("test digest failure");

    await expect(
      deriveExecutableRevision(actionButton(), undefined, {
        digest: async () => {
          throw digestFailure;
        },
      }),
    ).rejects.toMatchObject({
      name: "WorkflowRevisionError",
      code: "WORKFLOW_REVISION_INVALID",
      cause: digestFailure,
    });
  });
});

describe("action-only executable revisions", () => {
  it("changes when an executable action field changes", async () => {
    const edited = actionButton([
      { type: "delay", ms: 26 },
      { type: "clipboard_set", text: "hello" },
    ]);

    expect(await actionRevision(edited)).not.toBe(await actionRevision());
  });

  it("changes when action order changes", async () => {
    const reordered = actionButton([
      { type: "clipboard_set", text: "hello" },
      { type: "delay", ms: 25 },
    ]);

    expect(await actionRevision(reordered)).not.toBe(await actionRevision());
  });

  it("changes when action-button context changes", async () => {
    const edited = actionButton();
    edited.context = {
      type: "window",
      match: { titleContains: "Workflow Buttons" },
    };

    expect(await actionRevision(edited)).not.toBe(await actionRevision());
  });

  it("includes normalized sorted unique action-button hotkey combinations", async () => {
    const left = actionButton();
    left.triggers = [
      { type: "hotkey", hotkey: "  ctrl+shift+x  " },
      { type: "inline", command: "ignored-by-hotkey-projection" },
      { type: "hotkey", hotkey: "ALT+F3" },
      { type: "hotkey", hotkey: "CTRL+SHIFT+X" },
    ];
    const normalizedEquivalent = actionButton();
    normalizedEquivalent.triggers = [
      { type: "hotkey", hotkey: " alt+f3 " },
      { type: "hotkey", hotkey: "ctrl+shift+x" },
    ];
    const changed = actionButton();
    changed.triggers = [{ type: "hotkey", hotkey: "Ctrl+Shift+Y" }];

    expect(createExecutableProjection(left)).toHaveProperty(
      "hotkeyTriggers",
      ["ALT+F3", "CTRL+SHIFT+X"],
    );
    expect(await actionRevision(left)).toBe(
      await actionRevision(normalizedEquivalent),
    );
    expect(await actionRevision(changed)).not.toBe(await actionRevision(left));
  });

  it("projects every supported action field and omits editor-only labels", () => {
    const actions: ButtonAction[] = [
      {
        id: "launch-id",
        label: "Launch label",
        type: "launch_app",
        path: "C:\\Windows\\System32\\notepad.exe",
        args: ["safe.txt"],
        workingDirectory: "C:\\tmp",
      },
      {
        type: "run_command",
        command: "echo",
        args: ["safe"],
        shell: false,
      },
      {
        type: "focus_window",
        match: {
          processName: "notepad.exe",
          titleContains: "safe",
          classNameContains: "Notepad",
        },
        timeoutMs: 250,
      },
      { type: "keystrokes", sequence: "hello" },
      { type: "mouse_move", x: 10, y: 20, relative: "window" },
      { type: "mouse_click", button: "middle", double: true },
      { type: "delay", ms: 25 },
      { type: "clipboard_set", text: "hello" },
      { type: "clipboard_get", variableName: "clipboard" },
      {
        type: "http_request",
        method: "POST",
        url: "https://example.invalid",
        headers: { "content-type": "application/json" },
        body: { safe: true },
        timeoutMs: 500,
      },
      {
        type: "window_snap",
        position: "left",
        target: { processName: "notepad.exe", titleContains: "safe" },
      },
      {
        type: "window_resize",
        width: 640,
        height: 480,
        target: { processName: "notepad.exe", titleContains: "safe" },
      },
      {
        type: "click_region",
        relativeTo: "screen",
        x: 30,
        y: 40,
        target: { processName: "notepad.exe", titleContains: "safe" },
        button: "right",
      },
    ];

    const projection = createExecutableProjection(actionButton(actions));
    const expectedActions = actions.map((action) => {
      const projected = { ...action } as Record<string, unknown>;
      delete projected.id;
      delete projected.label;
      return projected;
    });

    expect(projection).toMatchObject({
      projectionSchemaVersion: 1,
      subjectType: "button-actions",
      buttonId: "action-button-1",
      actions: expectedActions,
    });
    expect(projection).not.toHaveProperty("actions.0.id");
    expect(projection).not.toHaveProperty("actions.0.label");
  });

  it("defaults an absent context to global and absent actions to empty", () => {
    const button = actionButton();
    delete button.context;
    delete button.actions;

    expect(createExecutableProjection(button)).toEqual({
      projectionSchemaVersion: 1,
      subjectType: "button-actions",
      buttonId: "action-button-1",
      buttonContext: { type: "global" },
      hotkeyTriggers: [],
      actions: [],
    });
  });
});
