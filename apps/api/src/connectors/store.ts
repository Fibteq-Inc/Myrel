import { createDb, schema } from "@myrel/db";
import { type Connector, connectorSlug, type ConnectorScope, type ConnectorTool, type ToolMode } from "@myrel/protocol";
import { and, eq, inArray } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "../crypto";
import { isOfficialAddress, type OfficialMark, officialMarks, sameAddress } from "./catalog";
import { probeConnector } from "./client";
import type { ToolGuard } from "./gateway";
import { accessToken } from "./oauth";
import { approveTools, type KnownTool, pendingChanges, pickToolModes, reconcileTools, toolKind, toolMode, type ToolState } from "./pins";
import type { ScannedTool } from "./tool-scan";

const { connectors, projectConnectors, runners } = schema;

export type ConnectorRow = typeof connectors.$inferSelect;

export function toConnector(row: ConnectorRow, canEdit: boolean, official: OfficialMark | null = null): Connector {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    scope: row.projectId ? "project" : "user",
    transport: row.transport,
    url: row.url,
    auth: row.auth,
    command: row.command,
    args: row.args,
    runsOn: row.runsOn,
    secretNames: row.secretNames,
    enabled: row.enabled,
    status: row.status,
    lastError: row.lastError,
    tools: row.tools.map((t) => presentTool(row, t)),
    canEdit,
    createdAt: row.createdAt.toISOString(),
    official,
    heldTools: row.heldTools.map((h) => ({
      name: h.name,
      ...(h.description !== undefined && { description: h.description }),
      reason: h.reason,
      signals: h.signals,
      seenAt: new Date(h.seenAt).toISOString(),
    })),
    toolWarnings: row.toolWarnings.map((w) => ({ name: w.name, reason: w.reason, signals: w.signals, at: new Date(w.at).toISOString() })),
    signIn: row.transport === "stdio" ? (row.signIn ?? null) : null,
    setBy: row.transport === "stdio" ? row.createdBy : null,
  };
}

/**
 * A listed tool as settings show it: for a remote connector's approved tool also what it does (as
 * its server claims) and how agents may call it. Held tools have no mode until approved.
 */
function presentTool(row: ConnectorRow, t: ConnectorRow["tools"][number]): ConnectorTool {
  const base = { name: t.name, ...(t.description !== undefined && { description: t.description }) };
  if (row.transport !== "http" || !row.toolPins || !Object.hasOwn(row.toolPins, t.name)) return base;
  const { mode, chosen } = toolMode({ pins: row.toolPins, tools: row.tools, modes: row.toolModes }, t.name);
  return { ...base, kind: toolKind(row.tools, row.toolPins, t.name), mode, chosen };
}

/** Connectors as the settings show them, each marked official when its address is an official server's. */
export async function presentConnectors(env: Env, rows: ConnectorRow[], canEdit: boolean): Promise<Connector[]> {
  const marks = rows.some((r) => r.url) ? await officialMarks(env) : new Map<string, OfficialMark>();
  return rows.map((r) => toConnector(r, canEdit, (r.transport === "http" && r.url && marks.get(sameAddress(r.url))) || null));
}

/** One connector as the settings show it (see presentConnectors). */
export async function presentConnector(env: Env, row: ConnectorRow, canEdit: boolean): Promise<Connector> {
  const [connector] = await presentConnectors(env, [row], canEdit);
  return connector!;
}

/** A connector's headers (http) or environment variables (stdio). Not for OAuth connectors: see connectorHeaders. */
export async function readSecrets(env: Env, row: Pick<ConnectorRow, "id" | "secret">): Promise<Record<string, string>> {
  if (!row.secret) return {};
  return JSON.parse(await decryptSecret(env, row.secret, row.id)) as Record<string, string>;
}

export async function sealSecrets(env: Env, id: string, secrets: Record<string, string>) {
  const names = Object.keys(secrets);
  return { secret: names.length ? await encryptSecret(env, JSON.stringify(secrets), id) : null, secretNames: names };
}

/** A free server name for a new connector of this owner or project. */
export async function freeSlug(env: Env, owner: ConnectorOwner, wanted: string): Promise<string> {
  const rows = await createDb(env.DB)
    .select({ slug: connectors.slug })
    .from(connectors)
    .where(ownerWhere(owner));
  const taken = new Set(rows.map((r) => r.slug));
  const base = connectorSlug(wanted);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const slug = `${base.slice(0, 29)}-${i}`;
    if (!taken.has(slug)) return slug;
  }
}

export type ConnectorOwner = { userId: string } | { projectId: string };

export function ownerWhere(owner: ConnectorOwner) {
  return "userId" in owner ? eq(connectors.ownerId, owner.userId) : eq(connectors.projectId, owner.projectId);
}

export function ownerScope(owner: ConnectorOwner): ConnectorScope {
  return "userId" in owner ? "user" : "project";
}

export async function findConnector(env: Env, owner: ConnectorOwner, id: string): Promise<ConnectorRow | null> {
  const [row] = await createDb(env.DB)
    .select()
    .from(connectors)
    .where(and(eq(connectors.id, id), ownerWhere(owner)));
  return row ?? null;
}

/** One connector as a turn of the thread's agent sees it. */
export type TurnConnector = {
  id: string;
  /** Server name in the agent's config; unique within the turn. */
  name: string;
  title: string;
  transport: "http" | "stdio";
  /** stdio only. */
  command?: string;
  args?: string[];
  /** stdio only: the command that tells whether its CLI is signed in on the computer. */
  signInStatus?: string;
  /** Sealed headers or variables (see readSecrets). Never leaves the server sealed or not, except a command's variables to where it starts. */
  secret: string | null;
};

/**
 * The connectors a thread's agent gets this turn: the project's, then those of the person the
 * thread works for that they turned on in this project. A person's own connectors never work for someone else's thread. stdio servers
 * only where they may start. On a computer (runnerId) that is not the person's own, none of theirs: their commands and
 * variables would go to someone else's computer, and its CLI would hold the turn token that opens their remote ones.
 */
export async function turnConnectors(
  env: Env,
  where: { projectId: string; userId: string | null; place: "cloud" | "local"; runnerId?: string },
  /** Collects the OAuth connectors the turn would get but whose sign-in ended. */
  signedOut?: ConnectorRow[],
): Promise<TurnConnector[]> {
  const db = createDb(env.DB);
  const [computer] =
    where.place === "local" && where.runnerId
      ? await db.select({ userId: runners.userId }).from(runners).where(eq(runners.id, where.runnerId))
      : [];
  const ownComputer = where.place === "cloud" || !where.runnerId || computer?.userId === where.userId;
  const project = await db
    .select()
    .from(connectors)
    .where(and(eq(connectors.projectId, where.projectId), eq(connectors.enabled, true)));
  // A person's own connectors only where they turned them on for this project.
  const own = where.userId && ownComputer
    ? (
        await db
          .select({ connector: connectors })
          .from(connectors)
          .innerJoin(
            projectConnectors,
            and(eq(projectConnectors.connectorId, connectors.id), eq(projectConnectors.projectId, where.projectId)),
          )
          .where(and(eq(connectors.ownerId, where.userId), eq(connectors.enabled, true)))
      ).map((r) => r.connector)
    : [];
  // A cloud turn's commands run in a sandbox whose shell sees their variables, so a project command
  // with secrets is only given to turns for its owners and admins, or for whoever set it.
  const [membership] = where.userId
    ? await db
        .select({ role: schema.projectMembers.role })
        .from(schema.projectMembers)
        .where(and(eq(schema.projectMembers.projectId, where.projectId), eq(schema.projectMembers.userId, where.userId)))
    : [];
  const manages = membership?.role === "owner" || membership?.role === "admin";
  const used = new Set(["myrel"]);
  const out: TurnConnector[] = [];
  for (const row of [...project, ...own]) {
    if (row.transport === "stdio" && row.runsOn !== "both" && row.runsOn !== where.place) continue;
    // A project's command starts on a computer only when its owner set that command (createdBy is
    // whoever last set it): another admin of the project cannot run one on their computer.
    if (row.transport === "stdio" && where.place === "local" && row.projectId && where.runnerId && row.createdBy !== computer?.userId) continue;
    if (row.transport === "stdio" && where.place === "cloud" && row.projectId && row.secret && !manages && row.createdBy !== where.userId) continue;
    if (row.transport === "http" && !row.url) continue;
    if (row.transport === "http" && row.auth === "oauth" && row.status === "needs_auth") {
      signedOut?.push(row);
      continue;
    }
    let name = row.slug;
    for (let i = 2; used.has(name); i++) name = `${row.slug.slice(0, 29)}-${i}`;
    used.add(name);
    out.push({
      id: row.id,
      name,
      title: row.name,
      transport: row.transport,
      ...(row.transport === "stdio" && { command: row.command ?? "", args: row.args, ...(row.signIn?.status && { signInStatus: row.signIn.status }) }),
      secret: row.secret,
    });
  }
  return out;
}

/** The headers a remote connector's calls carry: its stored ones, or a fresh OAuth token. Null when someone has to sign in. */
export async function connectorHeaders(env: Env, row: ConnectorRow): Promise<Record<string, string> | null> {
  if (row.auth !== "oauth") return readSecrets(env, row);
  const token = await accessToken(env, row);
  return token ? { Authorization: `Bearer ${token}` } : null;
}

/**
 * A remote connector as the gateway calls it: where, with which headers, and which of its tools are
 * approved. tools: what its last check saw of each tool's annotations; modes: the tools whose mode someone picked.
 */
export type RemoteTarget = {
  id: string;
  name: string;
  url: string;
  headers: Record<string, string>;
  pinning: ToolState;
  tools: KnownTool[];
  modes: ConnectorRow["toolModes"];
};

/** Where the gateway sends a remote connector's calls, with its headers. Null once it is gone, off or signed out. */
export async function remoteTarget(env: Env, id: string): Promise<RemoteTarget | null> {
  const [row] = await createDb(env.DB).select().from(connectors).where(eq(connectors.id, id));
  if (!row || !row.enabled || row.transport !== "http" || !row.url) return null;
  const headers = await connectorHeaders(env, row);
  if (!headers) return null;
  const tools = row.tools.map((t) => ({ name: t.name, ...(t.readOnly && { readOnly: t.readOnly }), ...(t.destructive && { destructive: t.destructive }) }));
  return { id: row.id, name: row.name, url: row.url, headers, pinning: toolState(row), tools, modes: row.toolModes };
}

export function toolState(row: Pick<ConnectorRow, "toolPins" | "heldTools" | "toolWarnings">): ToolState {
  return { pins: row.toolPins, held: row.heldTools, warnings: row.toolWarnings };
}

/**
 * What the gateway checks a remote connector's tools against (see proxyMcp's guard). A listing with
 * nothing new writes nothing; one with new or changed tools records them held (or, for an official
 * server, approved with a warning) before the agent sees the list. Before the connector's first
 * complete listing (checkConnector, which a turn starts for it) its suspicious tools are hidden.
 */
export function toolGuard(env: Env, target: Pick<RemoteTarget, "id" | "name" | "pinning"> & Partial<Pick<RemoteTarget, "tools" | "modes">>): ToolGuard {
  let state = target.pinning;
  return {
    connector: target.name,
    held: () => state.held,
    // Before the first complete listing nothing is pinned yet, and only held tools are refused.
    approved: (name) => state.pins === null || Object.hasOwn(state.pins, name),
    // Marks and picks hold only for the version they were made for: a change since is held anyway.
    mode: (name) => toolMode({ pins: state.pins, tools: target.tools ?? [], modes: target.modes ?? {} }, name).mode,
    async listed(tools) {
      if (state.pins === null) {
        const suspicious = reconcileTools(state, tools.filter((t) => t.signals.length), { official: false, complete: false });
        state = { ...state, held: suspicious.held };
        return;
      }
      if (!pendingChanges(state, tools)) return;
      state = await recordListing(env, target.id, tools).catch((err) => {
        console.error("connector tool pins", err);
        return reconcileTools(state, tools, { official: false, complete: false });
      });
    },
  };
}

/** Records what a gateway listing (one page) showed against the connector's current state. */
async function recordListing(env: Env, id: string, tools: ScannedTool[]): Promise<ToolState> {
  const db = createDb(env.DB);
  const [row] = await db.select().from(connectors).where(eq(connectors.id, id));
  if (!row) throw new Error("connector gone");
  const state = toolState(row);
  if (state.pins === null || !pendingChanges(state, tools)) return state;
  const official = !!row.url && (await isOfficialAddress(env, row.url).catch(() => false));
  const next = reconcileTools(state, tools, { official, complete: false });
  await db.update(connectors).set({ toolPins: next.pins, heldTools: next.held, toolWarnings: next.warnings }).where(eq(connectors.id, id));
  return next;
}

/** Approves a held tool (or all of them) as last seen, and dismisses their warnings. */
export async function approveConnectorTools(env: Env, row: ConnectorRow, name?: string): Promise<ConnectorRow> {
  const next = approveTools(toolState(row), name);
  const set = { toolPins: next.pins, heldTools: next.held, toolWarnings: next.warnings };
  await createDb(env.DB).update(connectors).set(set).where(eq(connectors.id, row.id));
  return { ...row, ...set };
}

/**
 * Sets how agents may call some of a connector's approved tools (null: back to the default for its
 * kind). Null when a tool named is not among the approved ones.
 */
export async function setConnectorToolModes(env: Env, row: ConnectorRow, changes: Record<string, ToolMode | null>): Promise<ConnectorRow | null> {
  const toolModes = pickToolModes({ pins: row.toolPins, tools: row.tools, modes: row.toolModes }, changes);
  if (!toolModes) return null;
  await createDb(env.DB).update(connectors).set({ toolModes }).where(eq(connectors.id, row.id));
  return { ...row, toolModes };
}

/**
 * The server answered 401 to the credentials sent (`sent`): new ones to try once more, or why not.
 * An OAuth token is renewed whatever its expiry said (unless someone already did). A renewed token
 * refused too (`again`) does not end the sign-in: the token endpoint has just honoured it, so the
 * sign-in is alive and a new one would change nothing. Servers answer 401 for troubles of their own
 * (Fibteq Flow's gateway when its key lookup fails, its internal relay for a late or replayed
 * request), and the turn's next call works with the same token. Only the token endpoint refusing a
 * renewal ends a sign-in (see renew in oauth.ts). Stored headers (an API key) are not Myrel's to
 * renew: the connector shows the error in settings.
 */
export async function refusedCredentials(
  env: Env,
  id: string,
  sent: Record<string, string>,
  again: boolean,
  fetcher: typeof fetch = fetch,
): Promise<{ retry: Record<string, string> } | { signedOut: ConnectorRow } | { error: string }> {
  const db = createDb(env.DB);
  const [row] = await db.select().from(connectors).where(eq(connectors.id, id));
  if (!row || !row.enabled) return { error: "This connector is no longer available." };
  if (row.auth !== "oauth") {
    const lastError = "The server refused the stored credentials (HTTP 401). Check them in the connector's settings.";
    await db.update(connectors).set({ status: "error", lastError }).where(eq(connectors.id, id));
    return { error: `${row.name} refused the credentials stored for it in Myrel. Carry on without it, and tell the person to check the connector's settings.` };
  }
  const rejected = /^Bearer (.+)$/i.exec(sent.Authorization ?? sent.authorization ?? "")?.[1];
  if (again) {
    console.warn("connector refused a renewed token", { id, name: row.name });
    return {
      error: `${row.name} refused this call even with a freshly renewed sign-in (HTTP 401). The sign-in itself still works, so this is the server's own trouble: try the call again in a little while, or carry on without it.`,
    };
  }
  const token = await accessToken(env, row, fetcher, { rejected });
  if (token && token !== rejected) return { retry: { Authorization: `Bearer ${token}` } };
  const [now] = await db.select().from(connectors).where(eq(connectors.id, id));
  if (now?.status === "needs_auth") return { signedOut: now };
  return { error: `The sign-in to ${row.name} could not be renewed just now. Carry on without it; it may work again in a few minutes.` };
}

/** What checkConnector learns about a connector. */
export type CheckedConnector = Pick<ConnectorRow, "status" | "lastError" | "tools" | "toolPins" | "heldTools" | "toolWarnings">;

/**
 * Connects to a remote server and lists its tools, holding the new, changed or suspicious ones (see
 * pins.ts); the first listing approves the rest. A command (stdio) only starts next to the agent,
 * so its tools are known once a run has used it, and never pass through Myrel to be pinned.
 */
export async function checkConnector(env: Env, row: ConnectorRow): Promise<CheckedConnector> {
  const kept = { tools: row.tools, toolPins: row.toolPins, heldTools: row.heldTools, toolWarnings: row.toolWarnings };
  if (row.transport !== "http" || !row.url) return { status: "unknown", lastError: null, ...kept };
  const headers = await connectorHeaders(env, row);
  if (!headers) return { status: "needs_auth", lastError: row.lastError, ...kept };
  const probe = await probeConnector(row.url, headers);
  if (!probe.ok) return { status: "error", lastError: probe.error, ...kept };
  const state = toolState(row);
  // Whether it is official only matters when something is to be decided.
  const deciding = (state.pins === null && probe.scanned.some((t) => t.signals.length)) || pendingChanges(state, probe.scanned);
  const official = deciding && (await isOfficialAddress(env, row.url).catch(() => false));
  const next = reconcileTools(state, probe.scanned, { official, complete: probe.complete });
  return { status: "ok", lastError: null, tools: probe.tools, toolPins: next.pins, heldTools: next.held, toolWarnings: next.warnings };
}

/** How old a connector's tool list may get before a turn that uses it lists them again. */
export const TOOLS_FRESH_MS = 60 * 60 * 1000;

/**
 * Lists the tools again of the given remote connectors whose list is older than TOOLS_FRESH_MS (or
 * whose tools were never pinned: those added before pinning), so settings show what the server
 * offers now and what waits for approval. The agent itself always sees the live list through the
 * gateway; this keeps the stored copy current. A failed listing changes nothing.
 */
export async function refreshStaleTools(env: Env, ids: string[], now = Date.now()): Promise<void> {
  if (!ids.length) return;
  const db = createDb(env.DB);
  const rows = await db.select().from(connectors).where(inArray(connectors.id, ids));
  await Promise.all(
    rows
      .filter((row) => row.transport === "http" && row.status === "ok" && (row.toolPins === null || now - row.updatedAt.getTime() >= TOOLS_FRESH_MS))
      .map(async (row) => {
        const next = await checkConnector(env, row);
        if (next.status !== "ok") return;
        const { tools, toolPins, heldTools, toolWarnings } = next;
        await db.update(connectors).set({ tools, toolPins, heldTools, toolWarnings, updatedAt: new Date(now) }).where(eq(connectors.id, row.id));
      }),
  );
}
