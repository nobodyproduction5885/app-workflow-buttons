export interface ToolContext extends Record<string, unknown> {
  readonly projectTagId?: string;
  readonly projectSlug?: string;
}

export interface ToolParameter {
  readonly name: string;
  readonly type: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly default?: unknown;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly parameters: readonly ToolParameter[] | Readonly<Record<string, unknown>>;
  readonly returns?: Readonly<Record<string, unknown>>;
  readonly requiresConfirmation?: boolean;
  readonly category?: string;
  readonly source?: string;
  readonly ontologyEntities?: readonly string[];
}

export interface ToolResult {
  readonly success: boolean;
  readonly data?: unknown;
  readonly error?: string;
  readonly code?: string;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolContext,
) => Promise<ToolResult>;

interface RegisteredTool {
  readonly definition: ToolDefinition;
  readonly handler: ToolHandler;
}

const registry = new Map<string, RegisteredTool>();

export function registerTool(definition: ToolDefinition, handler: ToolHandler): void {
  registry.set(definition.name, { definition, handler });
}

export function getRegisteredTool(name: string): RegisteredTool | undefined {
  return registry.get(name);
}

export function getRegisteredTools(): readonly RegisteredTool[] {
  return [...registry.values()];
}
