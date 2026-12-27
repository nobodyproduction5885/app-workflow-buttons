/**
 * Workflow Buttons - Hub Widgets
 *
 * Exportable widget components for Hub integration.
 */

export { ButtonPaletteWidget } from "./ButtonPaletteWidget";
export { RecentExecutionsWidget } from "./RecentExecutionsWidget";
export { QuickTriggerWidget } from "./QuickTriggerWidget";
export { WorkflowHealthWidget } from "./WorkflowHealthWidget";
export { WorkflowBoardWidget } from "./WorkflowBoardWidget";
export { ButtonGridWidget } from "./ButtonGridWidget";

export { registerWorkflowButtonsWidgets } from "./register";

export const recentExecutionsWidgetMeta = {
  id: "workflow-buttons:recent",
  name: "Recent Executions",
  description: "Recently executed workflows.",
};

export const buttonGridWidgetMeta = {
  id: "workflow-buttons:grid",
  name: "Button Grid",
  description: "Grid of workflow buttons.",
};

export const buttonPaletteWidgetMeta = {
  id: "workflow-buttons:palette",
  name: "Button Palette",
  description: "Palette-style workflow launchers.",
};

// Widget manifest for Hub registration
export const widgetManifest = {
  appId: "workflow-buttons" as const,
  version: "1.0.0",
  widgets: [
    {
      id: recentExecutionsWidgetMeta.id,
      name: recentExecutionsWidgetMeta.name,
      description: recentExecutionsWidgetMeta.description,
      component: "RecentExecutionsWidget",
      defaultSize: { width: 400, height: 250 },
    },
    {
      id: buttonGridWidgetMeta.id,
      name: buttonGridWidgetMeta.name,
      description: buttonGridWidgetMeta.description,
      component: "ButtonGridWidget",
      defaultSize: { width: 400, height: 300 },
    },
    {
      id: buttonPaletteWidgetMeta.id,
      name: buttonPaletteWidgetMeta.name,
      description: buttonPaletteWidgetMeta.description,
      component: "ButtonPaletteWidget",
      defaultSize: { width: 500, height: 400 },
    },
  ],
};

export const workflowButtonsWidgets = [
  { ...buttonGridWidgetMeta, component: "ButtonGridWidget" },
  { ...buttonPaletteWidgetMeta, component: "ButtonPaletteWidget" },
  { ...recentExecutionsWidgetMeta, component: "RecentExecutionsWidget" },
];
