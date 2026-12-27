import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ButtonCollection, Workflow } from "../src/lib/core";
import { ButtonEngine } from "../src/lib/engine/engine";
import type {
  IEventLogger,
  IPatternMiner,
  PlatformAPI,
} from "../src/lib/engine/interfaces";
import {
  WINDOWS_SMOKE_FIXTURE_IDS,
  WindowsSmokeFixtureError,
  WindowsSmokeFixtureService,
  loadWindowsSmokeFixtureDefinition,
} from "../src/lib/acceptance/windows-smoke-fixtures";
import { InMemoryButtonStore } from "../src/lib/storage/memory-store";
import manifest from "./fixtures/windows-smoke-v1/manifest.json";
import notepad from "./fixtures/windows-smoke-v1/notepad.json";
import imageSuccess from "./fixtures/windows-smoke-v1/image-success.json";
import imageNotFound from "./fixtures/windows-smoke-v1/image-not-found.json";
import notepadControl from "./fixtures/windows-smoke-v1/notepad-control.json";

const unrelatedWorkflow: Workflow = {
  id: "unrelated-workflow",
  name: "Unrelated workflow",
  variables: [],
  ops: [{ id: "unrelated-op", kind: "assign", next: null }],
  entryOpId: "unrelated-op",
};

const unrelatedCollection: ButtonCollection = {
  id: "unrelated-collection",
  name: "Unrelated collection",
  isSystem: false,
  workflows: [unrelatedWorkflow],
  buttons: [
    {
      id: "unrelated-button",
      title: "Unrelated button",
      icon: "default",
      triggers: [],
      context: { type: "global" },
      workflow: { id: unrelatedWorkflow.id },
      isEnabled: true,
      collectionId: "unrelated-collection",
    },
  ],
};

function createSimulationPlatform(): PlatformAPI {
  return {
    keyboard: { sendKeystrokes: vi.fn(async () => undefined) },
    mouse: {
      move: vi.fn(async () => undefined),
      click: vi.fn(async () => undefined),
    },
    window: {
      focusWindow: vi.fn(async () => undefined),
      snapWindow: vi.fn(async () => undefined),
      resizeWindow: vi.fn(async () => undefined),
      getActiveWindowContext: vi.fn(async () => ({
        processName: "simulation.exe",
      })),
    },
    process: {
      launchApp: vi.fn(async () => undefined),
      runCommand: vi.fn(async () => undefined),
    },
    clipboard: {
      setText: vi.fn(async () => undefined),
      getText: vi.fn(async () => ""),
    },
    http: {
      request: vi.fn(async () => ({
        status: 200,
        body: null,
        headers: {},
      })),
    },
  };
}

describe("Windows smoke fixture integrity", () => {
  it("parses one schema-versioned stable fixture set with exact revisions and capabilities", async () => {
    const fixture = await loadWindowsSmokeFixtureDefinition();

    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.fixtureId).toBe(WINDOWS_SMOKE_FIXTURE_IDS.fixture);
    expect(fixture.collection.id).toBe(WINDOWS_SMOKE_FIXTURE_IDS.collection);
    expect(fixture.records.map((record) => record.workflow.id)).toEqual(
      WINDOWS_SMOKE_FIXTURE_IDS.workflows,
    );
    expect(fixture.records.map((record) => record.button.id)).toEqual(
      WINDOWS_SMOKE_FIXTURE_IDS.buttons,
    );
    expect(fixture.records.map((record) => record.expectedRevisionHash)).toEqual(
      manifest.records.map((record) => record.expectedRevisionHash),
    );
    expect(
      fixture.records.map((record) => record.expectedCapabilities),
    ).toEqual(manifest.records.map((record) => record.expectedCapabilities));
    expect(
      fixture.records.map((record) => ({
        workflowId: record.workflow.id,
        revision: record.expectedRevisionHash,
        capabilities: record.expectedCapabilities,
        operationCount: record.workflow.ops.length,
      })),
    ).toEqual([
      {
        workflowId: "wb-acceptance-notepad-v1",
        revision:
          "wb1:48db7a8444637234119ee56d064b12d8691fd50ee02c6b445bef81286ae1c050",
        capabilities: [
          "keyboard.input",
          "clipboard.read",
          "clipboard.write",
          "window.inspect",
          "window.control",
          "process.launch",
        ],
        operationCount: 8,
      },
      {
        workflowId: "wb-acceptance-image-success-v1",
        revision:
          "wb1:0734f97071e4466dca8e279330582c9b33c0c402978166465c29137abd661085",
        capabilities: ["image.match", "process.execute", "file.read"],
        operationCount: 1,
      },
      {
        workflowId: "wb-acceptance-image-not-found-v1",
        revision:
          "wb1:af95749f6704ecf578db3072e419b76ddcdb6d1b4a36e2d76bb7c80516a6b085",
        capabilities: ["image.match", "process.execute", "file.read"],
        operationCount: 1,
      },
      {
        workflowId: "wb-acceptance-notepad-control-v1",
        revision:
          "wb1:c07a840c6d2529c794f4ad6871356f1d94b505bae383baf66dff6be9e1b739ee",
        capabilities: ["window.inspect", "window.control", "process.launch"],
        operationCount: 4,
      },
    ]);
  });

  it("contains no absolute paths, secret-like values, hotkeys, or unstable graph identifiers", () => {
    const serialized = JSON.stringify({
      manifest,
      notepad,
      imageSuccess,
      imageNotFound,
      notepadControl,
    });

    expect(serialized).not.toMatch(/[A-Za-z]:[\\/]/);
    expect(serialized).not.toMatch(/(?:sk-|gh[opusr]_|password|bearer\s)/i);
    expect(
      [notepad, imageSuccess, imageNotFound, notepadControl].flatMap(
        (fixture) => fixture.button.triggers,
      ),
    ).toEqual([]);
    for (const fixture of [notepad, imageSuccess, imageNotFound, notepadControl]) {
      expect(
        new Set(fixture.workflow.ops.map((operation) => operation.id)).size,
      ).toBe(fixture.workflow.ops.length);
    }
  });

  it("keeps an attended image-cancellation window while preserving a bounded operation", () => {
    const operation = imageSuccess.workflow.ops.find(
      (candidate) => candidate.id === "image-success-match",
    );

    expect(operation?.inputs.timeoutMs).toEqual({
      type: "literal",
      value: 30_000,
    });
  });

  it("uses the supported argument-free Microsoft Notepad launch contract", () => {
    for (const fixture of [notepad, notepadControl]) {
      const launch = fixture.workflow.ops.find(
        (operation) => operation.kind === "launch_window_target",
      );

      expect(launch?.inputs).not.toHaveProperty("args");
      expect(launch?.inputs.match).toEqual({
        type: "literal",
        value: { processName: "notepad.exe" },
      });
    }
  });

  it("ships valid repository-owned PNG assets", () => {
    for (const path of Object.values(manifest.assets)) {
      const bytes = readFileSync(resolve(process.cwd(), path));
      expect([...bytes.subarray(0, 8)]).toEqual([
        137, 80, 78, 71, 13, 10, 26, 10,
      ]);
      expect(bytes.length).toBeLessThan(100_000);
    }
  });

  it("simulates all installed fixtures through the production engine without native side effects", async () => {
    const store = new InMemoryButtonStore();
    const service = new WindowsSmokeFixtureService({
      store,
      removeGrants: async () => 0,
      removeExecutions: async () => 0,
      syncHotkeys: async () => [],
    });
    await service.install();

    const platform = createSimulationPlatform();
    const eventLogger: IEventLogger = {
      log: vi.fn(async () => undefined),
      getRecentEvents: vi.fn(async () => []),
    };
    const patternMiner: IPatternMiner = {
      analyzeRecentEvents: vi.fn(async () => []),
    };
    const engine = new ButtonEngine(
      platform,
      store,
      eventLogger,
      patternMiner,
    );
    await engine.load();

    const fixture = await loadWindowsSmokeFixtureDefinition();
    for (const record of fixture.records) {
      const result = await engine.executeButton(record.button.id, {
        mode: "simulate",
      });
      expect(result).toMatchObject({
        mode: "simulate",
        valid: true,
        requiredCapabilities: record.expectedCapabilities,
      });
      expect(result.plannedOperations).toHaveLength(record.workflow.ops.length);
    }

    expect(platform.keyboard.sendKeystrokes).not.toHaveBeenCalled();
    expect(platform.mouse.move).not.toHaveBeenCalled();
    expect(platform.mouse.click).not.toHaveBeenCalled();
    expect(platform.window.focusWindow).not.toHaveBeenCalled();
    expect(platform.process.launchApp).not.toHaveBeenCalled();
    expect(platform.process.runCommand).not.toHaveBeenCalled();
    expect(platform.clipboard.setText).not.toHaveBeenCalled();
    expect(platform.clipboard.getText).not.toHaveBeenCalled();
    expect(platform.http.request).not.toHaveBeenCalled();
    expect(eventLogger.log).not.toHaveBeenCalled();
  });
});

describe("Windows smoke fixture install and reset", () => {
  it("installs once, repeats idempotently, and resets only stable fixture IDs", async () => {
    const store = new InMemoryButtonStore([structuredClone(unrelatedCollection)]);
    const removeGrants = vi.fn(async () => 2);
    const removeExecutions = vi.fn(async () => 3);
    const syncHotkeys = vi.fn(async () => []);
    const service = new WindowsSmokeFixtureService({
      store,
      removeGrants,
      removeExecutions,
      syncHotkeys,
    });

    await expect(service.install()).resolves.toMatchObject({
      created: true,
      workflowCount: 4,
      buttonCount: 4,
    });
    await expect(service.install()).resolves.toMatchObject({
      created: false,
      workflowCount: 0,
      buttonCount: 0,
    });
    expect(await service.inspect()).toMatchObject({
      installed: true,
      status: "installed",
    });

    const owned = await store.getCollection(
      WINDOWS_SMOKE_FIXTURE_IDS.collection,
    );
    expect(owned).toBeDefined();
    await store.saveCollection({
      ...owned!,
      workflows: [...(owned!.workflows ?? []), unrelatedWorkflow],
      buttons: [
        ...(owned!.buttons ?? []),
        {
          ...unrelatedCollection.buttons![0]!,
          collectionId: WINDOWS_SMOKE_FIXTURE_IDS.collection,
        },
      ],
    });

    await expect(service.reset()).resolves.toEqual({
      collectionRemoved: false,
      workflowsRemoved: 4,
      buttonsRemoved: 4,
      grantsRemoved: 2,
      executionsRemoved: 3,
      jobsRemoved: 0,
      jobLogsRemoved: 0,
      runsRemoved: 0,
      runLogsRemoved: 0,
      hotkeySyncRequired: false,
    });
    expect(await store.getCollection("unrelated-collection")).toEqual(
      unrelatedCollection,
    );
    const retained = await store.getCollection(
      WINDOWS_SMOKE_FIXTURE_IDS.collection,
    );
    expect(retained?.workflows?.map((workflow) => workflow.id)).toEqual([
      unrelatedWorkflow.id,
    ]);
    expect(retained?.buttons?.map((button) => button.id)).toEqual([
      "unrelated-button",
    ]);
    expect(removeGrants).toHaveBeenCalledWith([
      ...WINDOWS_SMOKE_FIXTURE_IDS.workflows,
      ...WINDOWS_SMOKE_FIXTURE_IDS.buttons,
    ]);
    expect(removeExecutions).toHaveBeenCalledWith(
      WINDOWS_SMOKE_FIXTURE_IDS.workflows,
    );
    expect(syncHotkeys).not.toHaveBeenCalled();
  });

  it("deletes the fixture collection only when no unrelated records remain", async () => {
    const store = new InMemoryButtonStore([structuredClone(unrelatedCollection)]);
    const service = new WindowsSmokeFixtureService({
      store,
      removeGrants: async () => 0,
      removeExecutions: async () => 0,
      syncHotkeys: async () => [],
    });
    await service.install();

    await expect(service.reset()).resolves.toMatchObject({
      collectionRemoved: true,
      workflowsRemoved: 4,
      buttonsRemoved: 4,
    });
    expect(
      await store.getCollection(WINDOWS_SMOKE_FIXTURE_IDS.collection),
    ).toBeUndefined();
    expect(await store.getCollection("unrelated-collection")).toEqual(
      unrelatedCollection,
    );
  });

  it("requires an explicit exact-ID reset before replacing the legacy three-record fixture set", async () => {
    const fixture = await loadWindowsSmokeFixtureDefinition();
    const legacyCollection: ButtonCollection = {
      ...structuredClone(fixture.collection),
      workflows: fixture.records.slice(0, 3).map((record) =>
        structuredClone(record.workflow),
      ),
      buttons: fixture.records.slice(0, 3).map((record) =>
        structuredClone(record.button),
      ),
    };
    const store = new InMemoryButtonStore([
      structuredClone(unrelatedCollection),
      legacyCollection,
    ]);
    const service = new WindowsSmokeFixtureService({
      store,
      removeGrants: async () => 0,
      removeExecutions: async () => 0,
      syncHotkeys: async () => [],
    });

    await expect(service.inspect()).resolves.toMatchObject({
      status: "conflict",
      detailCode: "FIXTURE_CONTENT_MISMATCH",
    });
    await expect(service.install()).rejects.toMatchObject({
      code: "FIXTURE_CONTENT_MISMATCH",
    });

    await expect(service.reset()).resolves.toMatchObject({
      collectionRemoved: true,
      workflowsRemoved: 3,
      buttonsRemoved: 3,
    });
    expect(
      await store.getCollection(WINDOWS_SMOKE_FIXTURE_IDS.collection),
    ).toBeUndefined();
    expect(await store.getCollection("unrelated-collection")).toEqual(
      unrelatedCollection,
    );

    await expect(service.install()).resolves.toMatchObject({
      created: true,
      workflowCount: 4,
      buttonCount: 4,
    });
  });

  it("fails closed on stable ID collisions outside the fixture collection", async () => {
    const colliding = structuredClone(unrelatedCollection);
    colliding.workflows![0]!.id = WINDOWS_SMOKE_FIXTURE_IDS.workflows[0];
    const service = new WindowsSmokeFixtureService({
      store: new InMemoryButtonStore([colliding]),
      removeGrants: async () => 0,
      removeExecutions: async () => 0,
      syncHotkeys: async () => [],
    });

    await expect(service.install()).rejects.toBeInstanceOf(
      WindowsSmokeFixtureError,
    );
    expect(await service.inspect()).toMatchObject({
      status: "conflict",
      detailCode: "FIXTURE_ID_COLLISION",
    });
  });
});
