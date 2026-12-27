import type { Capability } from "../engine/capabilities";

const DESCRIPTIONS: Record<Capability, string> = {
  "keyboard.input": "Send keyboard input to another application.",
  "mouse.input": "Move or click the mouse pointer.",
  "clipboard.read": "Read text currently stored on the clipboard.",
  "clipboard.write": "Replace text currently stored on the clipboard.",
  "screen.capture": "Capture pixels from the screen.",
  "image.match": "Analyze captured pixels to locate an image.",
  "window.inspect": "Read the active window and window metadata.",
  "window.control": "Focus, resize, or move application windows.",
  "process.launch": "Launch an approved desktop application.",
  "process.execute": "Execute a local process.",
  "shell.execute": "Execute commands through a system shell.",
  "file.read": "Read local file contents.",
  "file.write": "Create or replace local file contents.",
  "knowledge.read": "Read documents from the local knowledge base.",
  "http.request": "Send an HTTP request.",
  "browser.control": "Control a browser session.",
  "secrets.read": "Read a stored secret.",
  "hotkey.global": "Register or respond to an operating-system hotkey.",
};

const HIGH_RISK = new Set<Capability>([
  "keyboard.input",
  "mouse.input",
  "clipboard.read",
  "screen.capture",
  "window.control",
  "process.launch",
  "process.execute",
  "shell.execute",
  "file.write",
  "browser.control",
  "secrets.read",
  "hotkey.global",
]);

export function capabilityDescription(capability: Capability): string {
  return DESCRIPTIONS[capability];
}

export function isHighRiskCapability(capability: Capability): boolean {
  return HIGH_RISK.has(capability);
}

export function abbreviateRevision(revisionHash: string): string {
  return `${revisionHash.slice(0, 12)}…${revisionHash.slice(-8)}`;
}
