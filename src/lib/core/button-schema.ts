import { z } from "zod";
import type { ButtonAction } from "./actions";
import type { ButtonContext } from "./context";
import type { ButtonTrigger } from "./triggers";
import type { Workflow } from "./workflow";

export type ButtonId = string;
export type ButtonCollectionId = string;

export type HotkeyString = string; // e.g. "Ctrl+Alt+D" (normalized)

export type IconName =
  | "default"
  | "play"
  | "launch"
  | "edit"
  | "code"
  | "window"
  | "keyboard"
  | "mouse"
  | "automation"
  | string;

const GlobalContextSchema = z.object({
  type: z.literal("global"),
});

const AppContextSchema = z.object({
  type: z.literal("app"),
  match: z.object({
    processName: z.string().optional(),
    processPathContains: z.string().optional(),
  }),
});

const WindowContextSchema = z.object({
  type: z.literal("window"),
  match: z.object({
    processName: z.string().optional(),
    titleContains: z.string().optional(),
    classNameContains: z.string().optional(),
  }),
});

const ButtonContextSchema = z.union([
  GlobalContextSchema,
  AppContextSchema,
  WindowContextSchema,
]);

const HotkeyTriggerSchema = z.object({
  type: z.literal("hotkey"),
  hotkey: z.string(),
});

const PaletteTriggerSchema = z.object({
  type: z.literal("palette"),
});

const InlineTriggerSchema = z.object({
  type: z.literal("inline"),
  command: z.string(),
});

const ButtonTriggerSchema = z.union([
  HotkeyTriggerSchema,
  PaletteTriggerSchema,
  InlineTriggerSchema,
]);

const WorkflowRefSchema = z.object({
  id: z.string(),
});

const PositionSchema = z.object({
  x: z.number(),
  y: z.number(),
  unit: z.enum(["px", "percent"]).default("px"),
});

const SizeSchema = z.object({
  width: z.number(),
  height: z.number(),
  unit: z.enum(["px", "percent"]).default("px"),
});

const PlacementSchema = z.object({
  mode: z.enum(["inline", "floating", "window"]).default("inline"),
  anchor: z.enum(["screen", "window"]).default("screen"),
  position: PositionSchema.optional(),
  size: SizeSchema.optional(),
  opacity: z.number().min(0).max(1).optional(),
  alwaysOnTop: z.boolean().optional(),
  transparent: z.boolean().optional(),
});

const QuickPhraseSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.string(),
  valueType: z.enum(["text", "pv_prompt_id"]).optional(),
});

const SwitchboardSchema = z.object({
  panelId: z.string().optional(),
  columns: z.number().int().positive().max(8).optional(),
  tileSize: z.enum(["xs", "sm", "md", "lg"]).default("md"),
  allowSearch: z.boolean().optional(),
  phrases: z.array(QuickPhraseSchema).optional(),
});

export const ButtonSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  description: z.string().optional(),
  icon: z.string().default("default"),
  hotkey: z.string().optional(),
  triggers: z.array(ButtonTriggerSchema).optional().default([]),
  context: ButtonContextSchema.optional().default({ type: "global" }),
  workflow: WorkflowRefSchema.optional(),
  actions: z.array(z.custom<ButtonAction>()).optional(),
  isEnabled: z.boolean().optional().default(true),
  collectionId: z.string().optional(),
  style: z
    .object({
      color: z.string().optional(),
      backgroundColor: z.string().optional(),
    })
    .optional(),
  placement: PlacementSchema.optional(),
  switchboard: SwitchboardSchema.optional(),
});

export type Button = z.output<typeof ButtonSchema> & {
  triggers?: ButtonTrigger[];
  context?: ButtonContext;
  actions?: ButtonAction[];
  workflow?: { id: string };
  placement?: ButtonPlacement;
  switchboard?: SwitchboardConfig;
};

export type ButtonInput = z.input<typeof ButtonSchema> & {
  triggers?: ButtonTrigger[];
  context?: ButtonContext;
  actions?: ButtonAction[];
  workflow?: { id: string };
  placement?: ButtonPlacementInput;
  switchboard?: SwitchboardConfigInput;
};

export const ButtonCollectionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().optional(),
  isSystem: z.boolean().default(false),
  workflows: z.array(z.custom<Workflow>()).optional(),
  buttons: z.array(ButtonSchema).default([]),
});

export type ButtonCollection = z.output<typeof ButtonCollectionSchema> & {
  workflows?: Workflow[];
};

export type ButtonCollectionInput = z.input<typeof ButtonCollectionSchema> & {
  workflows?: Workflow[];
};

export type ButtonPlacement = z.output<typeof PlacementSchema>;
export type ButtonPlacementInput = z.input<typeof PlacementSchema>;
export type SwitchboardConfig = z.output<typeof SwitchboardSchema>;
export type SwitchboardConfigInput = z.input<typeof SwitchboardSchema>;
export type QuickPhrase = z.output<typeof QuickPhraseSchema>;
