import { z } from "zod";
import {
  ButtonCollectionSchema,
  ButtonSchema,
  type Button,
  type ButtonCollection,
  type Workflow,
} from "../core";
import { WorkflowSchema } from "../core/workflow-schema";
import type { IButtonStore } from "../engine";
import {
  canonicalizeCapabilities,
  deriveCapabilitiesForButton,
  type Capability,
} from "../engine/capabilities";
import { canonicalJson } from "../security/canonical-json";
import { deriveExecutableRevision } from "../security/workflow-revision";
import { CoreDbButtonStore } from "../storage";
import { syncAuthorizedGlobalHotkeys } from "../nw-bridge";
import { getCapabilityGrantService } from "../../services/capabilityGrantService";
import { WorkflowService } from "../../services/workflowService";
import {
  WindowsSmokeFixtureResetError,
  resetWindowsSmokeFixturesTransaction,
  serializeWindowsSmokeFixtureMutation,
  type WindowsSmokeResetDb,
  type WindowsSmokeResetDiagnostic,
  type WindowsSmokeResetResult,
  type WindowsSmokeResetStage,
} from "./windows-smoke-reset";
import manifestJson from "../../../tests/fixtures/windows-smoke-v1/manifest.json";
import notepadJson from "../../../tests/fixtures/windows-smoke-v1/notepad.json";
import imageSuccessJson from "../../../tests/fixtures/windows-smoke-v1/image-success.json";
import imageNotFoundJson from "../../../tests/fixtures/windows-smoke-v1/image-not-found.json";
import notepadControlJson from "../../../tests/fixtures/windows-smoke-v1/notepad-control.json";

const FixtureRecordSchema = z
  .object({
    file: z.enum([
      "notepad.json",
      "image-success.json",
      "image-not-found.json",
      "notepad-control.json",
    ]),
    workflowId: z.string().min(1),
    buttonId: z.string().min(1),
    expectedRevisionHash: z.string().regex(/^wb1:(?:pending|[a-f0-9]{64})$/),
    expectedCapabilities: z.array(z.string().min(1)),
  })
  .strict();

const FixtureManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    fixtureId: z.literal("windows-smoke-v1"),
    collectionId: z.string().min(1),
    collectionName: z.string().min(1),
    records: z.array(FixtureRecordSchema).length(4),
    assets: z
      .object({
        target: z.string().min(1),
        successScene: z.string().min(1),
        notFoundScene: z.string().min(1),
      })
      .strict(),
  })
  .strict();

const FixtureFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    fixtureId: z.literal("windows-smoke-v1"),
    workflow: z.unknown(),
    button: z.unknown(),
  })
  .strict();

export const WINDOWS_SMOKE_FIXTURE_IDS = {
  fixture: "windows-smoke-v1",
  collection: "wb-acceptance-windows-smoke-v1",
  workflows: [
    "wb-acceptance-notepad-v1",
    "wb-acceptance-image-success-v1",
    "wb-acceptance-image-not-found-v1",
    "wb-acceptance-notepad-control-v1",
  ],
  buttons: [
    "wb-acceptance-notepad-button-v1",
    "wb-acceptance-image-success-button-v1",
    "wb-acceptance-image-not-found-button-v1",
    "wb-acceptance-notepad-control-button-v1",
  ],
} as const;

export interface WindowsSmokeFixtureDefinition {
  schemaVersion: 1;
  fixtureId: "windows-smoke-v1";
  collection: ButtonCollection;
  records: Array<{
    file: string;
    workflow: Workflow;
    button: Button;
    expectedCapabilities: Capability[];
    expectedRevisionHash: string;
  }>;
  assets: {
    target: string;
    successScene: string;
    notFoundScene: string;
  };
}

export interface WindowsSmokeFixtureInspection {
  status: "absent" | "installed" | "conflict";
  installed: boolean;
  detailCode:
    | "FIXTURE_ABSENT"
    | "FIXTURE_INSTALLED"
    | "FIXTURE_ID_COLLISION"
    | "FIXTURE_CONTENT_MISMATCH";
}

export class WindowsSmokeFixtureError extends Error {
  readonly name = "WindowsSmokeFixtureError";

  constructor(
    readonly code:
      | "FIXTURE_INVALID"
      | "FIXTURE_ID_COLLISION"
      | "FIXTURE_CONTENT_MISMATCH",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const FIXTURE_FILES = new Map<string, unknown>([
  ["notepad.json", notepadJson],
  ["image-success.json", imageSuccessJson],
  ["image-not-found.json", imageNotFoundJson],
  ["notepad-control.json", notepadControlJson],
]);

function normalizedCollection(collection: ButtonCollection): ButtonCollection {
  return {
    ...collection,
    workflows: [...(collection.workflows ?? [])].sort((left, right) =>
      left.id.localeCompare(right.id),
    ),
    buttons: [...(collection.buttons ?? [])].sort((left, right) =>
      left.id.localeCompare(right.id),
    ),
  };
}

function collectionMatches(
  left: ButtonCollection,
  right: ButtonCollection,
): boolean {
  return (
    canonicalJson(normalizedCollection(left)) ===
    canonicalJson(normalizedCollection(right))
  );
}

export async function loadWindowsSmokeFixtureDefinition(): Promise<WindowsSmokeFixtureDefinition> {
  try {
    const manifest = FixtureManifestSchema.parse(manifestJson);
    if (
      manifest.collectionId !== WINDOWS_SMOKE_FIXTURE_IDS.collection ||
      new Set(manifest.records.map((record) => record.workflowId)).size !==
        manifest.records.length ||
      new Set(manifest.records.map((record) => record.buttonId)).size !==
        manifest.records.length
    ) {
      throw new Error("Stable fixture identifiers are invalid");
    }

    const records = await Promise.all(
      manifest.records.map(async (record) => {
        const raw = FIXTURE_FILES.get(record.file);
        const parsed = FixtureFileSchema.parse(raw);
        const workflow = WorkflowSchema.parse(parsed.workflow) as Workflow;
        const button = ButtonSchema.parse(parsed.button) as Button;
        if (
          workflow.id !== record.workflowId ||
          button.id !== record.buttonId ||
          button.workflow?.id !== workflow.id ||
          button.collectionId !== manifest.collectionId
        ) {
          throw new Error("Fixture record identifiers do not match manifest");
        }
        const expectedCapabilities = canonicalizeCapabilities(
          record.expectedCapabilities as Capability[],
        );
        const actualCapabilities = deriveCapabilitiesForButton(button, workflow);
        if (
          canonicalJson(actualCapabilities) !==
          canonicalJson(expectedCapabilities)
        ) {
          throw new Error("Fixture capability declaration is stale");
        }
        const revision = await deriveExecutableRevision(button, workflow);
        if (record.expectedRevisionHash !== revision.revisionHash) {
          throw new Error("Fixture revision declaration is stale");
        }
        return {
          file: record.file,
          workflow,
          button,
          expectedCapabilities,
          expectedRevisionHash: record.expectedRevisionHash,
        };
      }),
    );

    const collection = ButtonCollectionSchema.parse({
      id: manifest.collectionId,
      name: manifest.collectionName,
      description:
        "Repository-owned acceptance-only Windows smoke workflows. Install and reset explicitly from Settings.",
      isSystem: false,
      workflows: records.map((record) => record.workflow),
      buttons: records.map((record) => record.button),
    }) as ButtonCollection;

    return {
      schemaVersion: 1,
      fixtureId: manifest.fixtureId,
      collection,
      records,
      assets: manifest.assets,
    };
  } catch (error) {
    if (error instanceof WindowsSmokeFixtureError) throw error;
    throw new WindowsSmokeFixtureError(
      "FIXTURE_INVALID",
      "The bundled Windows smoke fixture is invalid.",
      { cause: error },
    );
  }
}

export interface WindowsSmokeFixtureServiceOptions {
  store?: IButtonStore;
  removeGrants?: (subjectIds: readonly string[]) => Promise<number>;
  removeExecutions?: (workflowIds: readonly string[]) => Promise<number>;
  syncHotkeys?: () => Promise<unknown>;
  refreshExecutionCache?: (
    workflowIds: readonly string[],
  ) => Promise<void>;
  db?: WindowsSmokeResetDb;
  injectFailure?: (
    stage: WindowsSmokeResetStage,
  ) => void | Promise<void>;
  onDevelopmentDiagnostic?: (
    diagnostic: WindowsSmokeResetDiagnostic,
  ) => void;
}

export class WindowsSmokeFixtureService {
  private readonly store: IButtonStore;
  private readonly removeGrants: (
    subjectIds: readonly string[],
  ) => Promise<number>;
  private readonly removeExecutions: (
    workflowIds: readonly string[],
  ) => Promise<number>;
  private readonly syncHotkeys: () => Promise<unknown>;
  private readonly refreshExecutionCache: (
    workflowIds: readonly string[],
  ) => Promise<void>;
  private readonly usesTransactionalReset: boolean;
  private readonly db?: WindowsSmokeResetDb;
  private readonly injectFailure?: (
    stage: WindowsSmokeResetStage,
  ) => void | Promise<void>;
  private readonly onDevelopmentDiagnostic?: (
    diagnostic: WindowsSmokeResetDiagnostic,
  ) => void;

  constructor(options: WindowsSmokeFixtureServiceOptions = {}) {
    this.store = options.store ?? new CoreDbButtonStore();
    this.usesTransactionalReset = !options.store || Boolean(options.db);
    this.db = options.db;
    this.injectFailure = options.injectFailure;
    this.onDevelopmentDiagnostic = options.onDevelopmentDiagnostic;
    this.removeGrants =
      options.removeGrants ??
      (async (subjectIds) => {
        const service = getCapabilityGrantService();
        if (!service.removeGrantsForSubjects) {
          throw new Error("Exact grant cleanup is unavailable");
        }
        return service.removeGrantsForSubjects(subjectIds);
      });
    this.removeExecutions =
      options.removeExecutions ??
      ((workflowIds) =>
        WorkflowService.removeExecutionsForWorkflows(workflowIds));
    this.syncHotkeys =
      options.syncHotkeys ?? (() => syncAuthorizedGlobalHotkeys());
    this.refreshExecutionCache =
      options.refreshExecutionCache ??
      ((workflowIds) =>
        WorkflowService.refreshExecutionCacheAfterExternalRemoval(
          workflowIds,
        ));
  }

  async inspect(): Promise<WindowsSmokeFixtureInspection> {
    const fixture = await loadWindowsSmokeFixtureDefinition();
    const collections = await this.store.getCollections();
    const owned = collections.find(
      (collection) => collection.id === fixture.collection.id,
    );
    const workflowIds = new Set(WINDOWS_SMOKE_FIXTURE_IDS.workflows);
    const buttonIds = new Set(WINDOWS_SMOKE_FIXTURE_IDS.buttons);
    const collision = collections
      .filter((collection) => collection.id !== fixture.collection.id)
      .some(
        (collection) =>
          (collection.workflows ?? []).some((workflow) =>
            workflowIds.has(
              workflow.id as (typeof WINDOWS_SMOKE_FIXTURE_IDS.workflows)[number],
            ),
          ) ||
          (collection.buttons ?? []).some((button) =>
            buttonIds.has(
              button.id as (typeof WINDOWS_SMOKE_FIXTURE_IDS.buttons)[number],
            ),
          ),
      );
    if (collision) {
      return {
        status: "conflict",
        installed: false,
        detailCode: "FIXTURE_ID_COLLISION",
      };
    }
    if (!owned) {
      return {
        status: "absent",
        installed: false,
        detailCode: "FIXTURE_ABSENT",
      };
    }
    if (!collectionMatches(owned, fixture.collection)) {
      return {
        status: "conflict",
        installed: false,
        detailCode: "FIXTURE_CONTENT_MISMATCH",
      };
    }
    return {
      status: "installed",
      installed: true,
      detailCode: "FIXTURE_INSTALLED",
    };
  }

  async install(): Promise<{
    created: boolean;
    collectionId: string;
    workflowCount: number;
    buttonCount: number;
  }> {
    return serializeWindowsSmokeFixtureMutation(async () => {
      const fixture = await loadWindowsSmokeFixtureDefinition();
      const inspection = await this.inspect();
      if (inspection.status === "conflict") {
        const conflictCode =
          inspection.detailCode === "FIXTURE_ID_COLLISION"
            ? "FIXTURE_ID_COLLISION"
            : "FIXTURE_CONTENT_MISMATCH";
        throw new WindowsSmokeFixtureError(
          conflictCode,
          "Stable fixture identifiers or content conflict with existing records.",
        );
      }
      if (inspection.installed) {
        return {
          created: false,
          collectionId: fixture.collection.id,
          workflowCount: 0,
          buttonCount: 0,
        };
      }
      await this.store.saveCollection(fixture.collection);
      return {
        created: true,
        collectionId: fixture.collection.id,
        workflowCount: fixture.records.length,
        buttonCount: fixture.records.length,
      };
    });
  }

  async reset(): Promise<WindowsSmokeResetResult> {
    return serializeWindowsSmokeFixtureMutation(() => this.resetUnlocked());
  }

  private async resetUnlocked(): Promise<WindowsSmokeResetResult> {
    if (this.usesTransactionalReset) {
      let result: WindowsSmokeResetResult;
      try {
        result = await resetWindowsSmokeFixturesTransaction(
          WINDOWS_SMOKE_FIXTURE_IDS,
          {
            db: this.db,
            injectFailure: this.injectFailure,
            onDevelopmentDiagnostic: this.onDevelopmentDiagnostic,
          },
        );
      } catch (error) {
        if (
          error instanceof WindowsSmokeFixtureResetError &&
          error.committed
        ) {
          try {
            await this.refreshExecutionCache(
              WINDOWS_SMOKE_FIXTURE_IDS.workflows,
            );
          } catch {
            // Preserve the original committed failure. The Settings surface
            // performs a full reload before reporting it.
          }
        }
        throw error;
      }

      try {
        await this.injectFailure?.("after_commit");
        await this.refreshExecutionCache(
          WINDOWS_SMOKE_FIXTURE_IDS.workflows,
        );
      } catch (error) {
        throw new WindowsSmokeFixtureResetError(
          "FIXTURE_RESET_REFRESH_FAILED",
          "ui_refresh",
          true,
          { cause: error },
          {
            rootCauseClass: "POST_COMMIT_REFRESH_FAILURE",
            operation: "post-commit-refresh",
            rollbackSucceeded: null,
          },
        );
      }
      if (result.hotkeySyncRequired) {
        try {
          await this.injectFailure?.("during_hotkey_cleanup");
          await this.syncHotkeys();
        } catch (error) {
          throw new WindowsSmokeFixtureResetError(
            "FIXTURE_RESET_HOTKEY_SYNC_FAILED",
            "during_hotkey_cleanup",
            true,
            { cause: error },
          );
        }
      }
      return result;
    }

    const owned = await this.store.getCollection(
      WINDOWS_SMOKE_FIXTURE_IDS.collection,
    );
    const workflowIds = new Set<string>(WINDOWS_SMOKE_FIXTURE_IDS.workflows);
    const buttonIds = new Set<string>(WINDOWS_SMOKE_FIXTURE_IDS.buttons);
    const keptWorkflows = (owned?.workflows ?? []).filter(
      (workflow) => !workflowIds.has(workflow.id),
    );
    const keptButtons = (owned?.buttons ?? []).filter(
      (button) => !buttonIds.has(button.id),
    );
    const workflowsRemoved =
      (owned?.workflows?.length ?? 0) - keptWorkflows.length;
    const buttonsRemoved = (owned?.buttons?.length ?? 0) - keptButtons.length;
    let collectionRemoved = false;

    const removedButtons = (owned?.buttons ?? []).filter((button) =>
      buttonIds.has(button.id),
    );
    if (owned && keptWorkflows.length === 0 && keptButtons.length === 0) {
      await this.store.saveCollection({
        ...owned,
        workflows: [],
        buttons: [],
      });
      await this.store.deleteCollection(owned.id);
      collectionRemoved = true;
    } else if (owned && (workflowsRemoved > 0 || buttonsRemoved > 0)) {
      await this.store.saveCollection({
        ...owned,
        workflows: keptWorkflows,
        buttons: keptButtons,
      });
    }

    const subjectIds = [
      ...WINDOWS_SMOKE_FIXTURE_IDS.workflows,
      ...WINDOWS_SMOKE_FIXTURE_IDS.buttons,
    ];
    const grantsRemoved = await this.removeGrants(subjectIds);
    const executionsRemoved = await this.removeExecutions(
      WINDOWS_SMOKE_FIXTURE_IDS.workflows,
    );
    const hotkeySyncRequired = removedButtons.some(
      (button) => typeof button.hotkey === "string" && button.hotkey.length > 0,
    );
    if (hotkeySyncRequired) {
      await this.syncHotkeys();
    }
    return {
      collectionRemoved,
      workflowsRemoved,
      buttonsRemoved,
      grantsRemoved,
      executionsRemoved,
      jobsRemoved: 0,
      jobLogsRemoved: 0,
      runsRemoved: 0,
      runLogsRemoved: 0,
      hotkeySyncRequired,
    };
  }
}
