import type { HotkeyString } from "./button-schema";

export interface HotkeyTrigger {
  type: "hotkey";
  hotkey: HotkeyString;
}

export interface PaletteTrigger {
  type: "palette";
}

export interface InlineTrigger {
  type: "inline";
  command: string;
}

export type ButtonTrigger = HotkeyTrigger | PaletteTrigger | InlineTrigger;
