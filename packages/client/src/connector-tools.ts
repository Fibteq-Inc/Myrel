import { type ConnectorTool, TOOL_KINDS, type ToolKind, type ToolMode } from "@myrel/protocol";

/** A remote connector's approved tools of one kind, as settings group them, and the group's mode ("mixed" when they differ). */
export type ToolGroup = { kind: ToolKind; tools: ConnectorTool[]; mode: ToolMode | "mixed" };

/**
 * A connector's tools that have a mode (a remote connector's approved ones), grouped by what they
 * claim to do: read, write, then destructive. Empty groups are left out; within one, the server's order.
 */
export function toolGroups(tools: readonly ConnectorTool[]): ToolGroup[] {
  return TOOL_KINDS.flatMap((kind) => {
    const of = tools.filter((t) => t.mode && (t.kind ?? "write") === kind);
    if (!of.length) return [];
    const modes = new Set(of.map((t) => t.mode));
    return [{ kind, tools: of, mode: modes.size === 1 ? of[0]!.mode! : "mixed" }];
  });
}

/** The change that gives `tools` a mode, for setConnectorToolModes: only tools that have one, and whose mode differs. */
export function toolModeChange(tools: readonly ConnectorTool[], mode: ToolMode): Record<string, ToolMode> {
  return Object.fromEntries(tools.filter((t) => t.mode && t.mode !== mode).map((t) => [t.name, mode]));
}

/** Whether giving `tools` the mode lets a destructive tool run without asking, which settings confirm first. */
export function unlocksDestructive(tools: readonly ConnectorTool[], mode: ToolMode): boolean {
  return mode === "auto" && tools.some((t) => t.kind === "destructive" && t.mode !== "auto");
}
