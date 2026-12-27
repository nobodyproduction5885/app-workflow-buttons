/**
 * Widget Registration
 *
 * Registers Workflow Buttons widgets in the application-owned catalog.
 */

import { registerWidgets } from "../lib/platform-core";
import {
  buttonGridWidgetMeta,
  buttonPaletteWidgetMeta,
  recentExecutionsWidgetMeta,
} from "./index";

type WidgetDefinition = Parameters<typeof registerWidgets>[0][number];

let widgetsRegistered = false;

export function registerWorkflowButtonsWidgets(): void {
  if (widgetsRegistered) return;

  const widgetDefinitions: WidgetDefinition[] = [
    {
      id: recentExecutionsWidgetMeta.id,
      appId: "workflow-buttons",
      displayName: recentExecutionsWidgetMeta.name,
      description: recentExecutionsWidgetMeta.description,
      icon: "clock",
      configSchema: {
        type: "object",
        properties: {
          projectTagId: {
            type: "string",
            description: "Limit to a project tag ID",
          },
          limit: { type: "number", minimum: 3, maximum: 50, default: 10 },
        },
      },
    },
    {
      id: buttonGridWidgetMeta.id,
      appId: "workflow-buttons",
      displayName: buttonGridWidgetMeta.name,
      description: buttonGridWidgetMeta.description,
      icon: "grid",
      configSchema: {
        type: "object",
        properties: {
          projectTagId: {
            type: "string",
            description: "Optional project tag ID filter",
          },
          collection: {
            type: "string",
            description: "Collection ID to filter",
          },
        },
      },
    },
    {
      id: buttonPaletteWidgetMeta.id,
      appId: "workflow-buttons",
      displayName: buttonPaletteWidgetMeta.name,
      description: buttonPaletteWidgetMeta.description,
      icon: "palette",
      configSchema: {
        type: "object",
        properties: {
          projectTagId: {
            type: "string",
            description: "Optional project tag ID filter",
          },
          collection: {
            type: "string",
            description: "Collection ID to filter",
          },
        },
      },
    },
  ];

  registerWidgets(widgetDefinitions);
  widgetsRegistered = true;
}

export function __resetWidgetRegistration(): void {
  widgetsRegistered = false;
}

