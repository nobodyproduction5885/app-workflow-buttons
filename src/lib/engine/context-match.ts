import type { ButtonContext } from "../core";
import type { RuntimeAppContext } from "./interfaces";

export function matchesButtonContext(
  context: ButtonContext | undefined,
  runtime: RuntimeAppContext,
): boolean {
  const resolved = context ?? { type: "global" as const };
  if (resolved.type === "global") return true;

  if (resolved.type === "app") {
    const { processName, processPathContains } = resolved.match;
    if (
      processName &&
      processName.toLowerCase() !== runtime.processName.toLowerCase()
    ) {
      return false;
    }
    if (
      processPathContains &&
      !runtime.processPath
        ?.toLowerCase()
        .includes(processPathContains.toLowerCase())
    ) {
      return false;
    }
    return true;
  }

  if (resolved.type === "window") {
    const { match } = resolved;
    if (
      match.processName &&
      match.processName.toLowerCase() !== runtime.processName.toLowerCase()
    ) {
      return false;
    }
    if (
      match.titleContains &&
      !runtime.windowTitle
        ?.toLowerCase()
        .includes(match.titleContains.toLowerCase())
    ) {
      return false;
    }
    if (
      match.classNameContains &&
      !runtime.windowClassName
        ?.toLowerCase()
        .includes(match.classNameContains.toLowerCase())
    ) {
      return false;
    }
    return true;
  }

  return false;
}
