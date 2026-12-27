import { createEventBus } from "@nobodyworld/events";
import { createHttpClient } from "@nobodyworld/http";
import {
  createLogger,
  type LogSink,
  type LogLevel as PackageLogLevel,
} from "@nobodyworld/logging";
import {
  getWorkflowButtonsDb,
  workflowButtonsDb,
  type DocSection,
  type Document,
  type DocumentSearchResult,
} from "./storage/app-database";

export type { DocSection, Document, DocumentSearchResult };

export type LogLevel = Exclude<PackageLogLevel, "fatal">;

export interface Logger {
  debug(message: string, context?: Readonly<Record<string, unknown>>): void;
  info(message: string, context?: Readonly<Record<string, unknown>>): void;
  warn(message: string, context?: Readonly<Record<string, unknown>>): void;
  error(message: string, context?: Readonly<Record<string, unknown>>): void;
  fatal(message: string, context?: Readonly<Record<string, unknown>>): void;
  flush(): Promise<void>;
}

export interface Tag {
  id: string | number;
  name?: string;
  color?: string;
  description?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PlatformEventMap {
  "tag:created": { tag: Tag };
  "tag:updated": { tag: Tag };
  "tag:deleted": { tagId: string | number };
  "hub:project_changed": { projectTagId: string | number | null };
  "wb:button_triggered": { buttonId?: string; workflowId?: string; error?: string };
  "wb:workflow_started": { buttonId?: string; workflowId?: string; error?: string };
  "wb:workflow_completed": { buttonId?: string; workflowId?: string; error?: string };
  "wb:workflow_failed": { buttonId?: string; workflowId?: string; error?: string };
}

const eventBus = createEventBus<PlatformEventMap>();

export function getEventBus() {
  return eventBus;
}

export const db = workflowButtonsDb;
export const getCoreDb = getWorkflowButtonsDb;

export interface HttpFetchOptions {
  readonly timeoutMs?: number;
}

export async function httpFetch(
  input: string | URL,
  init: RequestInit = {},
  options: HttpFetchOptions = {},
): Promise<Response> {
  const client = createHttpClient({ timeoutMs: options.timeoutMs, retry: false });
  return client.request(input, {
    ...init,
    timeoutMs: options.timeoutMs,
    retry: false,
  });
}

export function createAppLoggerFactory(options: {
  readonly app: string;
  readonly resolveLevel: () => LogLevel;
}): (context: Record<string, unknown>) => Logger {
  return (context) => {
    const sink: LogSink = {
      write(entry) {
        console.log(
          `[${entry.level.toUpperCase()}] ${entry.message}`,
          entry.context,
        );
      },
    };
    const base = createLogger({
      level: options.resolveLevel(),
      sinks: [sink],
    });
    const metadata = (value?: Readonly<Record<string, unknown>>) => ({
      app: options.app,
      ...context,
      meta: value ?? {},
    });
    return {
      debug: (message, value) => base.debug(message, metadata(value)),
      info: (message, value) => base.info(message, metadata(value)),
      warn: (message, value) => base.warn(message, metadata(value)),
      error: (message, value) => base.error(message, undefined, metadata(value)),
      fatal: (message, value) => base.fatal(message, undefined, metadata(value)),
      flush: () => base.flush(),
    };
  };
}

export interface WidgetDefinition {
  readonly id: string;
  readonly appId: string;
  readonly displayName: string;
  readonly description?: string;
  readonly icon?: string;
  readonly configSchema?: Readonly<Record<string, unknown>>;
}

const widgetRegistry = new Map<string, WidgetDefinition>();

export function registerWidgets(widgets: readonly WidgetDefinition[]): void {
  for (const widget of widgets) widgetRegistry.set(widget.id, widget);
}

export function getRegisteredWidgets(): readonly WidgetDefinition[] {
  return [...widgetRegistry.values()];
}
