import {
  createAppLoggerFactory,
  type Logger,
  type LogLevel,
} from "./platform-core";
import { getWorkflowButtonsConfig } from "../config";

function resolveLogLevel(): LogLevel {
  return getWorkflowButtonsConfig().logLevel;
}

// Env-aware logger factory to keep levels consistent across environments.
const makeLogger = createAppLoggerFactory({
  app: "workflow-buttons",
  resolveLevel: resolveLogLevel,
});

export function createAppLogger(context: Record<string, unknown>): Logger {
  return makeLogger(context);
}
