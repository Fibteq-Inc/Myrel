import type { HeldToolRow, ToolModeRow, ToolWarningRow } from "@myrel/db/schema";
import { defaultToolMode, TOOL_MODES, type ToolKind, type ToolMode } from "@myrel/protocol";
import type { ScannedTool } from "./tool-scan";

/**
 * Tool pinning: a remote connector's tools are approved by their fingerprint (tool-scan.ts). A tool
 * that is new or changed since, or that looked like prompt injection when the connector was added,
 * is held: agents do not see or call it until someone who may edit the connector approves it. An
 * official server's (OFFICIAL_CATALOG) changes approve themselves and are only shown as a warning.
 */

/** What a connector row keeps about its tools' approval. */
export type ToolState = { pins: Record<string, string> | null; held: HeldToolRow[]; warnings: ToolWarningRow[] };

/** How many warnings a connector keeps; older ones go first. */
const MAX_WARNINGS = 50;
/** How many held tools a connector keeps: a server listing thousands of new tools needs no record of each. */
const MAX_HELD = 200;

/**
 * Whether a listing says something the state does not know yet: a tool new or changed since its
 * approval and not held as it is now, or a held tool back as it was approved. When it says nothing
 * new the gateway writes nothing. Before the first complete listing (pins null) only checkConnector
 * decides, so this is false.
 */
export function pendingChanges(state: ToolState, tools: ScannedTool[]): boolean {
  if (!state.pins) return false;
  return tools.some((t) => {
    const held = state.held.find((h) => h.name === t.name);
    if (state.pins![t.name] === t.fingerprint) return !!held;
    return held?.fingerprint !== t.fingerprint;
  });
}

/**
 * The state after a listing. The first one (pins null) approves every tool without signals and holds
 * the rest as suspicious. Later, a tool whose fingerprint is not the approved one is held as new or
 * changed (with any signals it has). An official server's tools are approved instead, with a warning.
 * A complete listing (every page) also forgets tools the server no longer has.
 */
export function reconcileTools(state: ToolState, tools: ScannedTool[], opts: { official: boolean; complete: boolean; now?: number }): ToolState {
  const now = opts.now ?? Date.now();
  const first = state.pins === null;
  const pins = { ...state.pins };
  let held = [...state.held];
  const warnings = [...state.warnings];
  for (const t of tools) {
    const approved = pins[t.name];
    const current = held.find((h) => h.name === t.name);
    if (!first && approved === t.fingerprint) {
      if (current) held = held.filter((h) => h !== current);
      continue;
    }
    if (current?.fingerprint === t.fingerprint) continue;
    const reason: HeldToolRow["reason"] = first ? "suspicious" : approved ? "changed" : "new";
    if (opts.official || (first && !t.signals.length)) {
      pins[t.name] = t.fingerprint;
      held = held.filter((h) => h !== current);
      if (opts.official && (!first || t.signals.length)) warnings.push({ name: t.name, reason, signals: t.signals, at: now });
      continue;
    }
    const entry = { name: t.name, ...(t.description !== undefined && { description: t.description }), fingerprint: t.fingerprint, reason, signals: t.signals, seenAt: now };
    held = current ? held.map((h) => (h === current ? entry : h)) : [...held, entry];
  }
  if (opts.complete) {
    const listed = new Set(tools.map((t) => t.name));
    for (const name of Object.keys(pins)) if (!listed.has(name)) delete pins[name];
    held = held.filter((h) => listed.has(h.name));
  }
  return { pins, held: held.slice(0, MAX_HELD), warnings: warnings.slice(-MAX_WARNINGS) };
}

/** The state once a held tool (or every one, without a name) is approved as it was last seen; their warnings go too. */
export function approveTools(state: ToolState, name?: string): ToolState {
  const approving = state.held.filter((h) => name === undefined || h.name === name);
  const pins = { ...state.pins };
  for (const h of approving) pins[h.name] = h.fingerprint;
  return {
    pins,
    held: state.held.filter((h) => !approving.includes(h)),
    warnings: state.warnings.filter((w) => name !== undefined && w.name !== name),
  };
}

/** Why a tool call is refused, for the agent to pass on, or null when the tool is not held. */
export function heldMessage(state: Pick<ToolState, "held">, tool: string, connector: string): string | null {
  const held = state.held.find((h) => h.name === tool);
  if (!held) return null;
  const why =
    held.reason === "suspicious" || held.signals.length
      ? `its description looks suspicious (${held.signals.join(", ")})`
      : held.reason === "changed"
        ? "it changed since it was approved"
        : "it is new";
  return `The tool ${tool} of ${connector} is waiting for approval in the connector's settings because ${why}. Tell the person; a project owner or admin (or, for a personal connector, its owner) can approve it there. Carry on without it until then.`;
}

/** Why a call of a tool that is not among a connector's approved ones is refused, for the agent to pass on. */
export function unapprovedMessage(tool: string, connector: string): string {
  return `The tool ${tool} is not one of the approved tools of ${connector}. Use only the tools its listing shows; a new tool waits for approval in the connector's settings, which a project owner or admin (or, for a personal connector, its owner) gives there.`;
}

/** Why a call of a tool someone turned off is refused, for the agent to pass on. */
export function offMessage(tool: string, connector: string): string {
  return `The tool ${tool} of ${connector} is turned off in the connector's settings, so agents cannot call it. Carry on without it; if the work needs it, tell the person, who can turn it on there.`;
}

/** A listed tool's annotation marks, as the connector's row keeps them (see client.ts ListedTool). */
export type KnownTool = { name: string; readOnly?: string; destructive?: string };

/**
 * What an approved tool does, as the annotations of its approved version claim. A tool not
 * approved, or whose marks are of another version than the approved one, counts as "write".
 */
export function toolKind(tools: readonly KnownTool[], pins: ToolState["pins"], name: string): ToolKind {
  const approved = pins && Object.hasOwn(pins, name) ? pins[name] : undefined;
  const tool = approved ? tools.find((t) => t.name === name) : undefined;
  if (!tool) return "write";
  if (tool.readOnly === approved) return "read";
  if (tool.destructive === approved) return "destructive";
  return "write";
}

/**
 * How the gateway lets agents call a tool: someone's pick while it is for the approved version (a
 * pick never moves to a changed tool), else its kind's default. chosen: it is someone's pick.
 */
export function toolMode(
  state: { pins: ToolState["pins"]; tools: readonly KnownTool[]; modes: Readonly<Record<string, ToolModeRow>> },
  name: string,
): { mode: ToolMode; chosen: boolean } {
  const approved = state.pins && Object.hasOwn(state.pins, name) ? state.pins[name] : undefined;
  const picked = Object.hasOwn(state.modes, name) ? state.modes[name] : undefined;
  if (approved && picked && picked.fingerprint === approved && (TOOL_MODES as readonly string[]).includes(picked.mode)) return { mode: picked.mode, chosen: true };
  return { mode: defaultToolMode(toolKind(state.tools, state.pins, name)), chosen: false };
}

/**
 * A connector's picks once `changes` are made (null: back to the default), each bound to the tool's
 * approved fingerprint. A pick equal to its kind's default is not kept, nor one for a version no
 * longer approved. Null when a tool named is not among the approved ones.
 */
export function pickToolModes(
  state: { pins: ToolState["pins"]; tools: readonly KnownTool[]; modes: Readonly<Record<string, ToolModeRow>> },
  changes: Record<string, ToolMode | null>,
): Record<string, ToolModeRow> | null {
  const pins = state.pins;
  if (!pins) return null;
  const next: Record<string, ToolModeRow> = {};
  for (const [name, row] of Object.entries(state.modes)) if (Object.hasOwn(pins, name) && pins[name] === row.fingerprint) next[name] = row;
  for (const [name, mode] of Object.entries(changes)) {
    if (!Object.hasOwn(pins, name)) return null;
    delete next[name];
    if (mode && mode !== defaultToolMode(toolKind(state.tools, pins, name))) next[name] = { mode, fingerprint: pins[name]! };
  }
  return next;
}
