#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getWorkflowButtonsConfig } from "../config";

const APP_ID = "workflow-buttons";

function isTauriRuntime(): boolean {
  const tauriGlobal = globalThis as unknown as { __TAURI__?: unknown };
  return Boolean(tauriGlobal.__TAURI__);
}

function printHelp(): void {
  console.log(`${APP_ID} CLI (stub)`);
  console.log("");
  console.log("Usage:");
  console.log(`  ${APP_ID} <command>`);
  console.log("");
  console.log("Commands:");
  console.log("  doctor   Print basic runtime info");
  console.log("  help     Show this message");
  console.log("");
  console.log("TODO:");
  console.log("  - run a workflow by ID");
  console.log("  - list collections/buttons");
  console.log("  - validate workflow JSON schema");
}

export function runCli(argv = process.argv.slice(2)): void {
  const cmd = argv[0];

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }

  if (cmd === "doctor") {
    const config = getWorkflowButtonsConfig();
    console.log(`${APP_ID} CLI (stub)`);
    console.log(`node: ${process.version}`);
    console.log(`tauri: ${isTauriRuntime() ? "yes" : "no"}`);
    console.log(`cwd: ${process.cwd()}`);
    console.log("config:");
    console.log(JSON.stringify(config, null, 2));
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 2;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

if (isDirectRun()) runCli();
