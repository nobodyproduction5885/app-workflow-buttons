import type { Workflow, WorkflowOp, ValueRef } from "../core";
import type {
  PlatformAPI,
  RuntimeAppContext,
  WindowMatchCriteria,
} from "./interfaces";
import { maybeRunPythonImageMatch } from "./python-image-bridge";
import { createAppLogger } from "../logger";
import {
  db,
  type DocSection,
  type Document,
  type DocumentSearchResult,
} from "../platform-core";

const runnerLogger = createAppLogger({
  app: "workflow-buttons",
  component: "workflow-runner",
});

export interface WorkflowRunHooks {
  onOpStart?: (
    op: WorkflowOp,
    inputs: Record<string, unknown>,
  ) => Promise<void> | void;
  onOpSuccess?: (
    op: WorkflowOp,
    outputs: Record<string, unknown> | undefined,
  ) => Promise<void> | void;
  onOpError?: (op: WorkflowOp, error: WorkflowOpError) => Promise<void> | void;
  shouldAbort?: (op: WorkflowOp) => Promise<boolean> | boolean;
}

export interface WorkflowRunOptions {
  /** Global wall-clock timeout for the run. */
  timeoutMs?: number;
  /** Safety limit on number of ops executed. */
  maxSteps?: number;
  /** How often long waits should poll for cancellation. */
  cancelPollMs?: number;
}

export class WorkflowOpError extends Error {
  constructor(
    public readonly opId: string,
    public readonly opKind: string,
    message: string,
    public readonly cause?: unknown,
    public readonly code: string = "OPERATION_FAILED",
  ) {
    super(message);
    this.name = "WorkflowOpError";
  }
}

type ImageTarget =
  | { kind: "snip"; data: string }
  | { kind: "file"; path: string }
  | string;
type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

type PromptVaultPromptResponse = {
  prompt?: {
    body?: string | null;
    latestVersion?: { body?: string | null } | null;
  };
};

export class WorkflowRunner {
  private forEachState: Map<string, { list: unknown[]; index: number }> =
    new Map();
  private loopState: Map<string, { count: number; index: number }> = new Map();

  constructor(private readonly platform: PlatformAPI) { }

  private normalizeImageTarget(
    target: ImageTarget,
  ): { kind: "snip"; data: string } | { kind: "file"; path: string } {
    if (typeof target === "string") return { kind: "file", path: target };
    if (target.kind === "snip") return target;
    if (target.kind === "file") return { kind: "file", path: target.path };
    throw new WorkflowOpError(
      "normalizeImageTarget",
      "image",
      "Unsupported image target kind",
    );
  }

  async run(
    workflow: Workflow,
    initialContext: RuntimeAppContext,
    hooks?: WorkflowRunHooks,
    options?: WorkflowRunOptions,
  ): Promise<void> {
    const startedAt = Date.now();
    const timeoutMs =
      typeof options?.timeoutMs === "number" && options.timeoutMs > 0
        ? options.timeoutMs
        : undefined;
    const deadlineAt = timeoutMs ? startedAt + timeoutMs : undefined;
    const maxSteps =
      typeof options?.maxSteps === "number" && options.maxSteps > 0
        ? options.maxSteps
        : undefined;
    const cancelPollMs =
      typeof options?.cancelPollMs === "number" && options.cancelPollMs > 0
        ? options.cancelPollMs
        : 200;

    const varMap: Map<string, unknown> = new Map();

    for (const v of workflow.variables) {
      if (v.initialValue !== undefined) {
        varMap.set(v.id, v.initialValue);
      }
    }

    let currentOpId: string | null = workflow.entryOpId;

    // Reset loop trackers per run
    this.forEachState.clear();
    this.loopState.clear();

    let stepsExecuted = 0;

    while (currentOpId) {
      const op = workflow.ops.find((o: WorkflowOp) => o.id === currentOpId);
      if (!op)
        throw new WorkflowOpError(
          currentOpId,
          "unknown",
          `Op not found: ${currentOpId}`,
        );

      stepsExecuted += 1;
      if (maxSteps && stepsExecuted > maxSteps) {
        throw new WorkflowOpError(
          op.id,
          op.kind,
          `Max steps exceeded (${maxSteps})`,
          undefined,
          "MAX_STEPS_EXCEEDED",
        );
      }

      if (deadlineAt && Date.now() > deadlineAt) {
        throw new WorkflowOpError(
          op.id,
          op.kind,
          "Workflow timed out",
          undefined,
          "TIMEOUT",
        );
      }

      if (hooks?.shouldAbort && (await hooks.shouldAbort(op))) {
        throw new WorkflowOpError(
          op.id,
          op.kind,
          "Workflow cancelled",
          undefined,
          "CANCELLED",
        );
      }

      try {
        currentOpId = await this.executeOp(
          op,
          workflow,
          varMap,
          initialContext,
          hooks,
          { deadlineAt, cancelPollMs },
        );
      } catch (error) {
        const wrapped =
          error instanceof WorkflowOpError
            ? error
            : new WorkflowOpError(
              op.id,
              op.kind,
              (error as Error)?.message ?? "Workflow op failed",
              error,
            );
        if (hooks?.onOpError) await hooks.onOpError(op, wrapped);
        throw wrapped;
      }
    }
  }

  private async executeOp(
    op: WorkflowOp,
    _workflow: Workflow,
    vars: Map<string, unknown>,
    ctx: RuntimeAppContext,
    hooks?: WorkflowRunHooks,
    runControl?: { deadlineAt?: number; cancelPollMs: number },
  ): Promise<string | null> {
    let produced: Record<string, unknown> | undefined;
    let next: string | null = op.next ?? null;

    const evalInput = (ref?: ValueRef): unknown => {
      if (!ref) return undefined;
      switch (ref.type) {
        case "literal":
          return ref.value;
        case "var":
          return vars.get(ref.varId);
        case "context":
          return this.resolveContextPath(ctx, ref.path);
        default:
          return undefined;
      }
    };

    const inputs = Object.fromEntries(
      Object.entries(op.inputs ?? {}).map(([k, v]) => [k, evalInput(v)]),
    );

    if (hooks?.onOpStart) await hooks.onOpStart(op, inputs);

    switch (op.kind) {
      case "mouse_move": {
        const pos = inputs["to"] as
          | { x: number; y: number; relative?: "screen" | "window" }
          | undefined;
        if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number") {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "mouse_move requires a {x,y} position",
          );
        }
        await this.platform.mouse.move(pos.x, pos.y, pos.relative ?? "screen");
        produced = { position: pos };
        break;
      }

      case "mouse_click": {
        const button =
          (inputs["button"] as "left" | "right" | "middle" | undefined) ??
          "left";
        await this.platform.mouse.click(button, {});
        produced = { button };
        break;
      }

      case "key_sequence": {
        const sequence = String(inputs["sequence"] ?? "");
        await this.platform.keyboard.sendKeystrokes(sequence);
        produced = { sequence };
        break;
      }

      case "key_chord": {
        if (!this.platform.keyboard.sendKeyChord) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Key chord API unavailable",
            undefined,
            "PLATFORM_UNAVAILABLE",
          );
        }
        const chord = String(inputs["chord"] ?? "").trim().toUpperCase();
        if (!chord) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "key_chord requires a chord",
            undefined,
            "INVALID_INPUT",
          );
        }
        await this.platform.keyboard.sendKeyChord(chord);
        produced = { chord };
        break;
      }

      case "window_focus": {
        const match = inputs["match"] as WindowMatchCriteria | undefined;
        if (match) {
          await this.platform.window.focusWindow(match);
          produced = { match };
        }
        break;
      }

      case "window_snap": {
        const position =
          (inputs["position"] as
            | "left"
            | "right"
            | "top"
            | "bottom"
            | "maximize"
            | "center"
            | undefined) ?? "left";
        const match = inputs["match"] as WindowMatchCriteria | undefined;
        await this.platform.window.snapWindow(match, position);
        produced = { position };
        break;
      }

      case "window_resize": {
        const width = Number(inputs["width"]);
        const height = Number(inputs["height"]);
        if (Number.isNaN(width) || Number.isNaN(height)) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "window_resize requires width/height numbers",
          );
        }
        await this.platform.window.resizeWindow(
          inputs["match"] as WindowMatchCriteria | undefined,
          width,
          height,
        );
        produced = { width, height };
        break;
      }

      case "assert_bound_target": {
        if (!this.platform.window.assertBoundTarget) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Bound-target assertion API unavailable",
            undefined,
            "PLATFORM_UNAVAILABLE",
          );
        }
        await this.platform.window.assertBoundTarget();
        break;
      }

      case "launch_app": {
        await this.awaitWithinExecutionDeadline(
          op,
          () => this.platform.process.launchApp(
            String(inputs["path"] ?? ""),
            inputs["args"] as string[] | undefined,
            inputs["cwd"] as string | undefined,
          ),
          runControl?.deadlineAt,
        );
        produced = { path: inputs["path"] };
        break;
      }

      case "launch_window_target": {
        if (!this.platform.process.launchWindowTarget) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Launch-and-bind API unavailable",
            undefined,
            "PLATFORM_UNAVAILABLE",
          );
        }
        const path = String(inputs["path"] ?? "");
        const match = inputs["match"] as WindowMatchCriteria | undefined;
        const timeoutMs = Number(inputs["timeoutMs"]);
        if (
          !path ||
          !match ||
          !Number.isFinite(timeoutMs) ||
          timeoutMs < 1 ||
          timeoutMs > 30_000
        ) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "launch_window_target requires path, match, and timeoutMs between 1 and 30000",
            undefined,
            "INVALID_INPUT",
          );
        }
        const boundedTimeoutMs = this.remainingOperationTimeout(
          op,
          timeoutMs,
          runControl?.deadlineAt,
        );
        const result =
          inputs["terminateOnSessionEnd"] === true
            ? await this.platform.process.launchWindowTarget(
                path,
                inputs["args"] as string[] | undefined,
                match,
                boundedTimeoutMs,
                { terminateOnSessionEnd: true },
              )
            : await this.platform.process.launchWindowTarget(
                path,
                inputs["args"] as string[] | undefined,
                match,
                boundedTimeoutMs,
              );
        produced = { processId: result.processId };
        break;
      }

      case "run_command": {
        await this.awaitWithinExecutionDeadline(
          op,
          () => this.platform.process.runCommand(
            String(inputs["command"] ?? ""),
            inputs["args"] as string[] | undefined,
            { shell: false },
          ),
          runControl?.deadlineAt,
        );
        produced = { command: inputs["command"] };
        break;
      }

      case "http_request": {
        const method = (inputs["method"] as HttpMethod | undefined) ?? "GET";
        const response = await this.awaitWithinExecutionDeadline(
          op,
          () => this.platform.http.request({
            method,
            url: String(inputs["url"] ?? ""),
            headers: inputs["headers"] as Record<string, string> | undefined,
            body: inputs["body"] as unknown,
            timeoutMs: this.boundedHttpTimeout(
              op,
              inputs["timeoutMs"],
              runControl?.deadlineAt,
            ),
          }),
          runControl?.deadlineAt,
        );
        produced = { response };
        break;
      }

      case "clipboard_get": {
        const text = await this.platform.clipboard.getText();
        produced = { text };
        break;
      }

      case "clipboard_set": {
        const text = String(inputs["text"] ?? "");
        await this.platform.clipboard.setText(text);
        produced = { text };
        break;
      }

      case "file_read": {
        if (!this.platform.fs)
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "File system API unavailable",
          );
        const path = String(inputs["path"] ?? "");
        const contents = await this.platform.fs.readFile(
          path,
          inputs["encoding"] as string | undefined,
        );
        produced = { contents, path };
        break;
      }

      case "file_write": {
        if (!this.platform.fs)
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "File system API unavailable",
          );
        const path = String(inputs["path"] ?? "");
        const contents = String(inputs["contents"] ?? "");
        await this.platform.fs.writeFile(
          path,
          contents,
          inputs["encoding"] as string | undefined,
        );
        produced = { path };
        break;
      }

      case "kb_search": {
        const query = String(inputs["query"] ?? "").trim();
        if (!query) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "kb_search requires a non-empty query",
          );
        }
        const projectTagIdRaw = inputs["projectTagId"];
        const projectTagId =
          projectTagIdRaw === undefined ||
            projectTagIdRaw === null ||
            String(projectTagIdRaw).trim() === ""
            ? undefined
            : String(projectTagIdRaw);

        const limitRaw = inputs["limit"];
        const limitNum =
          typeof limitRaw === "number" ? limitRaw : Number(limitRaw);
        const limit =
          Number.isFinite(limitNum) && limitNum > 0
            ? Math.floor(limitNum)
            : undefined;

        const rows = await db.documents.search(query, { projectTagId, limit });
        const results = (rows ?? []).map((row: DocumentSearchResult) => ({
          docId: row.document_id,
          sectionId: row.section_id,
          title: row.title,
          heading: row.heading ?? null,
          snippet:
            typeof row.content === "string" ? row.content.slice(0, 200) : null,
          rank: row.rank ?? null,
        }));

        produced = { results };
        break;
      }

      case "kb_get_doc": {
        const docId = String(inputs["docId"] ?? "").trim();
        if (!docId) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "kb_get_doc requires docId",
          );
        }
        const docRow: Document | null = await db.documents.getById(docId);
        if (!docRow) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            `Document not found: ${docId}`,
          );
        }
        const sections: DocSection[] =
          await db.docSections.getForDocument(docId);
        const sorted = [...(sections ?? [])].sort(
          (a, b) => Number(a.section_index) - Number(b.section_index),
        );
        const content = sorted
          .map((s) => String(s.content ?? ""))
          .filter(Boolean)
          .join("\n\n");

        produced = { title: String(docRow.title ?? ""), content };
        break;
      }

      case "pv_prompt_get": {
        const promptId = String(inputs["promptId"] ?? "").trim();
        if (!promptId) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "pv_prompt_get requires promptId",
          );
        }

        const baseUrlRaw = inputs["baseUrl"];
        const baseUrl = (
          typeof baseUrlRaw === "string" && baseUrlRaw.trim()
            ? baseUrlRaw
            : (process.env.PROMPT_VAULT_BASE_URL ?? "http://localhost:3001")
        ).replace(/\/$/, "");
        const url = `${baseUrl}/api/prompts/${encodeURIComponent(promptId)}`;

        const response = await this.awaitWithinExecutionDeadline(
          op,
          () => this.platform.http.request({
            method: "GET",
            url,
            headers: { Accept: "application/json" },
            timeoutMs: this.boundedHttpTimeout(op, undefined, runControl?.deadlineAt),
          }),
          runControl?.deadlineAt,
        );

        if (response.status < 200 || response.status >= 300) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            `Prompt Vault request failed (${response.status})`,
          );
        }

        const json: PromptVaultPromptResponse =
          typeof response.body === "string"
            ? (JSON.parse(response.body) as PromptVaultPromptResponse)
            : (response.body as PromptVaultPromptResponse);

        const body =
          typeof json?.prompt?.latestVersion?.body === "string"
            ? json.prompt.latestVersion.body
            : typeof json?.prompt?.body === "string"
              ? json.prompt.body
              : "";

        produced = { body, prompt: json?.prompt ?? null };
        break;
      }

      case "pv_prompt_render": {
        const promptId = String(inputs["promptId"] ?? "").trim();
        if (!promptId) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "pv_prompt_render requires promptId",
          );
        }

        const baseUrlRaw = inputs["baseUrl"];
        const baseUrl = (
          typeof baseUrlRaw === "string" && baseUrlRaw.trim()
            ? baseUrlRaw
            : (process.env.PROMPT_VAULT_BASE_URL ?? "http://localhost:3001")
        ).replace(/\/$/, "");
        const url = `${baseUrl}/api/prompts/${encodeURIComponent(promptId)}`;

        const response = await this.awaitWithinExecutionDeadline(
          op,
          () => this.platform.http.request({
            method: "GET",
            url,
            headers: { Accept: "application/json" },
            timeoutMs: this.boundedHttpTimeout(op, undefined, runControl?.deadlineAt),
          }),
          runControl?.deadlineAt,
        );

        if (response.status < 200 || response.status >= 300) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            `Prompt Vault request failed (${response.status})`,
          );
        }

        const json: PromptVaultPromptResponse =
          typeof response.body === "string"
            ? (JSON.parse(response.body) as PromptVaultPromptResponse)
            : (response.body as PromptVaultPromptResponse);

        const body =
          typeof json?.prompt?.latestVersion?.body === "string"
            ? json.prompt.latestVersion.body
            : typeof json?.prompt?.body === "string"
              ? json.prompt.body
              : "";

        const varsRaw = inputs["vars"];
        const vars: Record<string, unknown> = (() => {
          if (varsRaw && typeof varsRaw === "object" && !Array.isArray(varsRaw))
            return varsRaw as Record<string, unknown>;
          if (typeof varsRaw === "string" && varsRaw.trim()) {
            try {
              const parsed = JSON.parse(varsRaw);
              if (
                parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
              )
                return parsed as Record<string, unknown>;
            } catch {
              // ignore
            }
          }
          return {};
        })();

        const resolvePath = (
          obj: Record<string, unknown>,
          path: string,
        ): unknown => {
          const parts = path.split(".").filter(Boolean);
          let current: unknown = obj;
          for (const part of parts) {
            if (!current || typeof current !== "object") return undefined;
            current = (current as Record<string, unknown>)[part];
          }
          return current;
        };

        const text = body.replace(
          /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
          (_match, key: string) => {
            const value = resolvePath(vars, key);
            if (value === null || value === undefined) return "";
            return String(value);
          },
        );

        produced = { text, body };
        break;
      }

      case "pv_execute_prompt": {
        const promptId = String(inputs["promptId"] ?? "").trim();
        if (!promptId) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "pv_execute_prompt requires promptId",
          );
        }

        const baseUrlRaw = inputs["baseUrl"];
        const baseUrl = (
          typeof baseUrlRaw === "string" && baseUrlRaw.trim()
            ? baseUrlRaw
            : (process.env.PROMPT_VAULT_BASE_URL ?? "http://localhost:3001")
        ).replace(/\/$/, "");
        const url = `${baseUrl}/api/prompts/${encodeURIComponent(promptId)}/execute`;

        const varsRaw = inputs["vars"];
        const vars: Record<string, unknown> = (() => {
          if (varsRaw && typeof varsRaw === "object" && !Array.isArray(varsRaw))
            return varsRaw as Record<string, unknown>;
          if (typeof varsRaw === "string" && varsRaw.trim()) {
            try {
              const parsed = JSON.parse(varsRaw);
              if (
                parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
              )
                return parsed as Record<string, unknown>;
            } catch {
              // ignore
            }
          }
          return {};
        })();

        const response = await this.awaitWithinExecutionDeadline(
          op,
          () => this.platform.http.request({
            method: "POST",
            url,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(vars),
            timeoutMs: this.boundedHttpTimeout(op, undefined, runControl?.deadlineAt),
          }),
          runControl?.deadlineAt,
        );

        if (response.status < 200 || response.status >= 300) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            `Prompt Vault execute request failed (${response.status})`,
          );
        }

        const result =
          typeof response.body === "string"
            ? JSON.parse(response.body)
            : response.body;
        if (
          result &&
          typeof result === "object" &&
          "success" in result &&
          !result.success
        ) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            `Prompt execution failed: ${result.error || "Unknown error"}`,
          );
        }

        const rendered =
          result && typeof result === "object" && "data" in result
            ? String(result.data)
            : "";
        produced = { rendered };
        break;
      }

      case "browser_open": {
        if (!this.platform.browser)
          throw new WorkflowOpError(op.id, op.kind, "Browser API unavailable");
        await this.platform.browser.open(String(inputs["url"] ?? ""));
        produced = { url: inputs["url"] };
        break;
      }

      case "browser_click": {
        if (!this.platform.browser)
          throw new WorkflowOpError(op.id, op.kind, "Browser API unavailable");
        const selector = String(inputs["selector"] ?? "");
        await this.platform.browser.click(selector);
        produced = { selector };
        break;
      }

      case "browser_type": {
        if (!this.platform.browser)
          throw new WorkflowOpError(op.id, op.kind, "Browser API unavailable");
        const selector = String(inputs["selector"] ?? "");
        const text = String(inputs["text"] ?? "");
        await this.platform.browser.type(selector, text);
        produced = { selector, text };
        break;
      }

      case "find_image": {
        const target = inputs["target"] as ImageTarget | undefined;
        if (!target)
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "find_image requires a target image",
          );
        const normalizedTarget = this.normalizeImageTarget(target);

        const regionRaw = inputs["region"] as
          | { x: number; y: number; width: number; height: number }
          | undefined;
        const region =
          regionRaw &&
            typeof regionRaw.x === "number" &&
            typeof regionRaw.y === "number" &&
            typeof regionRaw.width === "number" &&
            typeof regionRaw.height === "number"
            ? regionRaw
            : undefined;

        const thresholdRaw = inputs["threshold"] as number | string | undefined;
        const thresholdNum =
          thresholdRaw === undefined ? undefined : Number(thresholdRaw);
        const threshold =
          thresholdNum === undefined ||
            (Number.isFinite(thresholdNum) &&
              thresholdNum >= 0 &&
              thresholdNum <= 1)
            ? thresholdNum
            : undefined;

        const matchOptions =
          region || threshold !== undefined ? { region, threshold } : undefined;
        if (this.platform.image) {
          const found = await this.platform.image.findTemplate(
            normalizedTarget,
            matchOptions,
          );
          if (!found)
            throw new WorkflowOpError(op.id, op.kind, "image not found");
          produced = { position: found };
        } else {
          const fallback = await maybeRunPythonImageMatch(
            normalizedTarget,
            this.platform.process,
          );
          if (fallback.status === "ok") {
            produced = { position: fallback.position };
          } else if (fallback.status === "not_found") {
            throw new WorkflowOpError(op.id, op.kind, "image not found");
          } else {
            throw new WorkflowOpError(
              op.id,
              op.kind,
              `image match failed: ${fallback.message}`,
            );
          }
        }
        break;
      }

      case "find_image_in_file": {
        if (!this.platform.image?.findTemplateInFiles) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "File-backed image matching is unavailable",
            undefined,
            "PLATFORM_UNAVAILABLE",
          );
        }
        const targetPath = String(inputs["targetPath"] ?? "");
        const scenePath = String(inputs["scenePath"] ?? "");
        const threshold = Number(inputs["threshold"]);
        const timeoutMs = Number(inputs["timeoutMs"]);
        if (
          !targetPath ||
          !scenePath ||
          !Number.isFinite(threshold) ||
          threshold < 0 ||
          threshold > 1 ||
          !Number.isFinite(timeoutMs) ||
          timeoutMs < 1 ||
          timeoutMs > 30_000
        ) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "find_image_in_file requires bounded file, threshold, and timeout inputs",
            undefined,
            "INVALID_INPUT",
          );
        }
        const match = await this.platform.image.findTemplateInFiles(
          targetPath,
          scenePath,
          {
            threshold,
            timeoutMs: this.remainingOperationTimeout(
              op,
              timeoutMs,
              runControl?.deadlineAt,
            ),
          },
        );
        if (match.status === "not_found") {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Image target was not found",
            undefined,
            "IMAGE_NOT_FOUND",
          );
        }
        if (!match.position) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Image matcher returned invalid metadata",
            undefined,
            "IMAGE_MATCH_INVALID",
          );
        }
        produced = {
          position: match.position,
          confidence: match.position.confidence,
          targetWidth: match.targetWidth,
          targetHeight: match.targetHeight,
          sceneWidth: match.sceneWidth,
          sceneHeight: match.sceneHeight,
        };
        break;
      }

      case "vision_click": {
        const target = inputs["target"] as ImageTarget | undefined;
        const button =
          (inputs["button"] as "left" | "right" | "middle" | undefined) ??
          "left";
        if (!target)
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "vision_click requires a target image",
          );
        const normalizedTarget = this.normalizeImageTarget(target);

        const regionRaw = inputs["region"] as
          | { x: number; y: number; width: number; height: number }
          | undefined;
        const region =
          regionRaw &&
            typeof regionRaw.x === "number" &&
            typeof regionRaw.y === "number" &&
            typeof regionRaw.width === "number" &&
            typeof regionRaw.height === "number"
            ? regionRaw
            : undefined;

        const thresholdRaw = inputs["threshold"] as number | string | undefined;
        const thresholdNum =
          thresholdRaw === undefined ? undefined : Number(thresholdRaw);
        const threshold =
          thresholdNum === undefined ||
            (Number.isFinite(thresholdNum) &&
              thresholdNum >= 0 &&
              thresholdNum <= 1)
            ? thresholdNum
            : undefined;

        const matchOptions =
          region || threshold !== undefined ? { region, threshold } : undefined;
        const found = this.platform.image
          ? await this.platform.image.findTemplate(
            normalizedTarget,
            matchOptions,
          )
          : await maybeRunPythonImageMatch(
            normalizedTarget,
            this.platform.process,
          );

        if (found && "status" in found) {
          if (found.status === "ok") {
            await this.platform.mouse.move(
              found.position.x,
              found.position.y,
              "screen",
            );
            await this.platform.mouse.click(button, {});
            produced = { position: found.position, button };
          } else {
            throw new WorkflowOpError(
              op.id,
              op.kind,
              `vision_click failed: ${found.status === "not_found" ? "image not found" : found.message}`,
            );
          }
        } else {
          if (!found)
            throw new WorkflowOpError(op.id, op.kind, "image not found");
          await this.platform.mouse.move(found.x, found.y, "screen");
          await this.platform.mouse.click(button, {});
          produced = { position: found, button };
        }
        break;
      }

      case "capture_snip": {
        const regionRaw = inputs["region"] as
          | { x: number; y: number; width: number; height: number }
          | undefined;
        const region =
          regionRaw &&
            typeof regionRaw.x === "number" &&
            typeof regionRaw.y === "number" &&
            typeof regionRaw.width === "number" &&
            typeof regionRaw.height === "number"
            ? regionRaw
            : undefined;

        if (!this.platform.screen) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Screen capture API unavailable",
          );
        }

        const screenshotB64 = await this.platform.screen.capture(region);
        produced = { snip: { kind: "snip", data: screenshotB64 } };
        break;
      }

      case "move_mouse_to_icon": {
        const target = inputs["target"] as ImageTarget | undefined;
        if (!target)
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "move_mouse_to_icon requires a target image",
          );
        const normalizedTarget = this.normalizeImageTarget(target);

        const regionRaw = inputs["region"] as
          | { x: number; y: number; width: number; height: number }
          | undefined;
        const region =
          regionRaw &&
            typeof regionRaw.x === "number" &&
            typeof regionRaw.y === "number" &&
            typeof regionRaw.width === "number" &&
            typeof regionRaw.height === "number"
            ? regionRaw
            : undefined;

        const thresholdRaw = inputs["threshold"] as number | string | undefined;
        const thresholdNum =
          thresholdRaw === undefined ? undefined : Number(thresholdRaw);
        const threshold =
          thresholdNum === undefined ||
            (Number.isFinite(thresholdNum) &&
              thresholdNum >= 0 &&
              thresholdNum <= 1)
            ? thresholdNum
            : undefined;

        const matchOptions =
          region || threshold !== undefined ? { region, threshold } : undefined;
        const found = this.platform.image
          ? await this.platform.image.findTemplate(
            normalizedTarget,
            matchOptions,
          )
          : await maybeRunPythonImageMatch(
            normalizedTarget,
            this.platform.process,
          );

        if (found && "status" in found) {
          if (found.status === "ok") {
            await this.platform.mouse.move(
              found.position.x,
              found.position.y,
              "screen",
            );
            produced = { position: found.position };
          } else if (found.status === "not_found") {
            throw new WorkflowOpError(op.id, op.kind, "image not found");
          } else {
            throw new WorkflowOpError(
              op.id,
              op.kind,
              `image match failed: ${found.message}`,
            );
          }
        } else {
          if (!found)
            throw new WorkflowOpError(op.id, op.kind, "image not found");
          await this.platform.mouse.move(found.x, found.y, "screen");
          produced = { position: found };
        }
        break;
      }

      case "if": {
        const condition = Boolean(inputs["condition"]);
        produced = { condition };
        next = condition
          ? (op.nextTrue ?? op.next ?? null)
          : (op.nextFalse ?? null);
        break;
      }

      case "for_each": {
        const listValue = inputs["list"];
        const list = Array.isArray(listValue) ? listValue : [];
        const state = this.forEachState.get(op.id);

        if (!state) {
          if (list.length === 0) {
            produced = { list, done: true };
            next = op.next ?? null;
            break;
          }
          this.forEachState.set(op.id, { list, index: 0 });
          produced = { list, item: list[0], index: 0 };
          next = op.nextLoop ?? op.next ?? null;
          break;
        }

        const nextIndex = state.index + 1;
        if (nextIndex >= state.list.length) {
          this.forEachState.delete(op.id);
          produced = { list: state.list, done: true };
          next = op.next ?? null;
          break;
        }

        state.index = nextIndex;
        produced = {
          list: state.list,
          item: state.list[nextIndex],
          index: nextIndex,
        };
        next = op.nextLoop ?? op.next ?? null;
        break;
      }

      case "assign": {
        produced = { value: inputs["value"] };
        break;
      }

      case "format_execution_id": {
        const executionId = ctx.executionId;
        if (!executionId) {
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Execution ID is unavailable",
            undefined,
            "EXECUTION_ID_UNAVAILABLE",
          );
        }
        produced = { text: `${String(inputs["prefix"] ?? "")}${executionId}` };
        break;
      }

      case "assert_equal": {
        const expected = inputs["expected"];
        const actual = inputs["actual"];
        const equal = Object.is(expected, actual);
        const expectedLength =
          typeof expected === "string" || Array.isArray(expected)
            ? expected.length
            : undefined;
        const actualLength =
          typeof actual === "string" || Array.isArray(actual)
            ? actual.length
            : undefined;
        produced = { equal, expectedLength, actualLength };
        if (!equal) {
          runnerLogger.warn("workflow_assertion_failed", {
            opKind: op.kind,
            equal: false,
            expectedLength,
            actualLength,
            mismatchCode: "ASSERTION_FAILED",
          });
          throw new WorkflowOpError(
            op.id,
            op.kind,
            "Exact equality assertion failed",
            undefined,
            "ASSERTION_FAILED",
          );
        }
        break;
      }

      case "wait": {
        const ms = Number(inputs["ms"] ?? 0);
        const clamped = Number.isFinite(ms) && ms > 0 ? ms : 0;
        await this.sleepWithAbort(op, clamped, hooks, {
          cancelPollMs: runControl?.cancelPollMs ?? 200,
          deadlineAt: runControl?.deadlineAt,
        });
        produced = { waitedMs: clamped };
        break;
      }

      case "log": {
        const value = inputs["value"] ?? inputs["message"];
        runnerLogger.info("workflow_log", {
          opKind: op.kind,
          valueType:
            value === null
              ? "null"
              : Array.isArray(value)
                ? "array"
                : typeof value,
        });
        produced = { value };
        break;
      }

      case "noop":
      case "sort":
      case "list":
      case "by":
      case "last":
      case "letter":
      case "table":
      case "filter":
      case "map":
      case "reduce":
      case "column":
      case "loop": {
        const countInput = Number(inputs["count"] ?? 0);
        const existing = this.loopState.get(op.id);

        if (!existing) {
          const count =
            Number.isFinite(countInput) && countInput > 0 ? countInput : 0;
          if (count === 0) {
            produced = { count: 0, done: true };
            next = op.next ?? null;
            break;
          }
          this.loopState.set(op.id, { count, index: 0 });
          produced = { index: 0, count, remaining: count - 1 };
          next = op.nextLoop ?? op.next ?? null;
          break;
        }

        const nextIndex = existing.index + 1;
        if (nextIndex >= existing.count) {
          this.loopState.delete(op.id);
          produced = {
            index: existing.index,
            count: existing.count,
            done: true,
          };
          next = op.next ?? null;
          break;
        }

        existing.index = nextIndex;
        produced = {
          index: nextIndex,
          count: existing.count,
          remaining: existing.count - nextIndex - 1,
        };
        next = op.nextLoop ?? op.next ?? null;
        break;
      }
      case "break": {
        // Exit current loop context; fall through to next op
        next = op.next ?? null;
        break;
      }
      case "continue": {
        // Jump to the loop body/start if provided
        next = op.nextLoop ?? op.next ?? null;
        break;
      }

      default:
        throw new WorkflowOpError(op.id, op.kind, `Unsupported op kind: ${op.kind}`);
    }

    this.writeOutputs(op, vars, produced);

    if (hooks?.shouldAbort && (await hooks.shouldAbort(op))) {
      throw new WorkflowOpError(
        op.id,
        op.kind,
        "Workflow cancelled",
        undefined,
        "CANCELLED",
      );
    }

    if (hooks?.onOpSuccess) await hooks.onOpSuccess(op, produced);

    return next;
  }

  private boundedHttpTimeout(
    op: WorkflowOp,
    requested: unknown,
    deadlineAt?: number,
  ): number | undefined {
    const requestedMs =
      typeof requested === "number" &&
      Number.isFinite(requested) &&
      requested > 0
        ? Math.floor(requested)
        : undefined;
    if (!deadlineAt) return requestedMs;
    const remainingMs = Math.floor(deadlineAt - Date.now());
    return this.remainingOperationTimeout(
      op,
      requestedMs ?? Math.max(1, remainingMs),
      deadlineAt,
    );
  }

  /**
   * A platform adapter may not expose cancellation for an in-flight call.
   * This race still makes the runner terminal at the one execution deadline,
   * so it cannot begin a later operation; the engine then invalidates the
   * exact native session. Bounded adapters additionally receive the remaining
   * timeout directly (for example HTTP, target launch, and file image match).
   */
  private async awaitWithinExecutionDeadline<T>(
    op: WorkflowOp,
    operation: () => Promise<T>,
    deadlineAt?: number,
  ): Promise<T> {
    if (!deadlineAt) return operation();
    const timeoutMs = this.remainingOperationTimeout(
      op,
      Math.max(1, Math.floor(deadlineAt - Date.now())),
      deadlineAt,
    );
    // Compute the remaining budget before invoking a platform adapter. This
    // prevents a dispatch that starts after the execution deadline.
    const dispatched = operation();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        dispatched,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new WorkflowOpError(
                op.id,
                op.kind,
                "Workflow timed out",
                undefined,
                "TIMEOUT",
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private remainingOperationTimeout(
    op: WorkflowOp,
    requestedMs: number,
    deadlineAt?: number,
  ): number {
    if (!deadlineAt) return Math.floor(requestedMs);
    const remainingMs = Math.floor(deadlineAt - Date.now());
    if (remainingMs <= 0) {
      throw new WorkflowOpError(
        op.id,
        op.kind,
        "Workflow timed out",
        undefined,
        "TIMEOUT",
      );
    }
    return Math.max(1, Math.min(Math.floor(requestedMs), remainingMs));
  }

  private resolveContextPath(ctx: RuntimeAppContext, path: string): unknown {
    switch (path) {
      case "window.title":
        return ctx.windowTitle;
      case "window.processName":
        return ctx.processName;
      default:
        return undefined;
    }
  }

  private writeOutputs(
    op: WorkflowOp,
    vars: Map<string, unknown>,
    produced?: Record<string, unknown>,
  ): void {
    if (!op.outputs || !produced) return;
    const outputs = Object.entries(op.outputs).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    for (const [name, varId] of outputs) {
      if (Object.prototype.hasOwnProperty.call(produced, name)) {
        vars.set(varId, produced[name]);
      }
    }
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async sleepWithAbort(
    op: WorkflowOp,
    ms: number,
    hooks: WorkflowRunHooks | undefined,
    opts: { cancelPollMs: number; deadlineAt?: number },
  ): Promise<void> {
    let remaining = ms;
    const pollMs = Math.min(1_000, Math.max(25, Math.floor(opts.cancelPollMs)));

    while (remaining > 0) {
      if (opts.deadlineAt && Date.now() > opts.deadlineAt) {
        throw new WorkflowOpError(
          op.id,
          op.kind,
          "Workflow timed out",
          undefined,
          "TIMEOUT",
        );
      }

      if (hooks?.shouldAbort && (await hooks.shouldAbort(op))) {
        throw new WorkflowOpError(
          op.id,
          op.kind,
          "Workflow cancelled",
          undefined,
          "CANCELLED",
        );
      }

      const untilDeadline = opts.deadlineAt
        ? Math.max(0, opts.deadlineAt - Date.now())
        : undefined;
      const chunk = Math.max(
        1,
        Math.min(
          remaining,
          pollMs,
          typeof untilDeadline === "number" ? untilDeadline : pollMs,
        ),
      );

      await this.sleep(chunk);
      remaining -= chunk;
    }
  }
}
