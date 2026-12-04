import { createDb, schema } from "@myrel/db";
import {
  type CatalogCategory,
  type CatalogConnector,
  type CatalogPage,
  guessCatalogCategory,
  OFFICIAL_CATALOG,
  OFFICIAL_CATALOG_IDS,
} from "@myrel/protocol";
import { and, asc, count, desc, eq, getTableColumns, inArray, type SQLWrapper, sql } from "drizzle-orm";
import { blockedUrl } from "./client";

const { connectorCatalog, connectorCatalogSync } = schema;

/**
 * The connector catalog: a copy of the remote servers in the official MCP Registry, which is open
 * for clients and sub-registries to read (https://registry.modelcontextprotocol.io/docs). A cron
 * copies it every hour (syncCatalog); the settings search the copy (searchCatalog).
 */
export const DEFAULT_REGISTRY_URL = "https://registry.modelcontextprotocol.io";
const SYNC_ID = "registry";
const PAGE_SIZE = 100;
/** A run stops here and the next one continues; the first copy is ~200 pages. */
const MAX_PAGES = 400;
const TIMEOUT_MS = 20_000;

/** The parts of a registry entry the catalog reads (server.schema.json). */
type RegistryEntry = {
  server: {
    name: string;
    title?: string;
    description?: string;
    version: string;
    websiteUrl?: string;
    icons?: { src: string; mimeType?: string; theme?: string }[];
    remotes?: {
      type: string;
      url: string;
      headers?: { name: string; description?: string; isRequired?: boolean; isSecret?: boolean; placeholder?: string }[];
      variables?: Record<string, unknown>;
    }[];
  };
  _meta?: { "io.modelcontextprotocol.registry/official"?: { status?: string; updatedAt?: string; isLatest?: boolean } };
};

type CatalogRow = typeof connectorCatalog.$inferInsert;

/** A registry entry as a catalog row, or null when Myrel cannot add it (no public streamable HTTP address). */
export function catalogRow(entry: RegistryEntry, now: Date): CatalogRow | null {
  const s = entry.server;
  const meta = entry._meta?.["io.modelcontextprotocol.registry/official"];
  if (meta?.status && meta.status !== "active") return null;
  // The gateway speaks streamable HTTP; an address with {placeholders} needs values the registry doesn't give.
  const remote = s.remotes?.find((r) => r.type === "streamable-http" && !/[{}]/.test(r.url) && !r.variables && !blockedUrl(r.url));
  if (!remote) return null;
  const header = remote.headers?.find((h) => h.isRequired);
  const title = clip(cleanTitle(s.title?.trim() || titleFromName(s.name)), 80);
  const description = clip(s.description?.trim() ?? "", 300);
  const icon = s.icons?.find((i) => i.src.startsWith("https://") && i.theme !== "dark") ?? s.icons?.find((i) => i.src.startsWith("https://"));
  return {
    id: s.name,
    title,
    description,
    websiteUrl: s.websiteUrl?.startsWith("https://") ? clip(s.websiteUrl, 500) : null,
    iconUrl: icon ? clip(icon.src, 500) : null,
    url: remote.url,
    auth: header ? "headers" : "oauth",
    headerName: header?.name ?? null,
    headerPlaceholder: header ? clip(header.placeholder || header.description || "", 200) : null,
    // The namespace (often io.github.<someone>) says who published it, not what it does.
    category: OFFICIAL_CATALOG.find((p) => p.id === s.name)?.category ?? guessCatalogCategory(`${title} ${s.name.split("/")[1] ?? ""} ${description}`),
    version: s.version,
    registryUpdatedAt: meta?.updatedAt ?? now.toISOString(),
    syncedAt: now,
  };
}

/** "com.notion/mcp" → "Notion", "app.linear/linear" → "Linear", "io.github.acme/weather-tools" → "Weather Tools". */
export function titleFromName(name: string): string {
  const [namespace = "", server = ""] = name.split("/");
  const generic = /^(mcp|mcp-server|server|remote|remote-mcp|api)$/i.test(server);
  const domain = namespace.split(".");
  const word = generic || !server ? (domain[1] ?? domain[0] ?? name) : server;
  return word
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

/** "Figma MCP Server" → "Figma", "Vercel Mcp" → "Vercel": every catalog entry is an MCP server. */
export function cleanTitle(title: string): string {
  const short = title.replace(/[\s:–—-]*\b(remote\s+)?mcp(\s+server)?\s*$/i, "").trim();
  return short || title;
}

function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Copies what changed in the registry since the last finished run (everything on the first run).
 * Removed, deprecated and no longer reachable servers leave the catalog. Returns how many entries
 * were read and kept.
 */
export async function syncCatalog(env: Env, fetcher: typeof fetch = fetch, now = new Date()) {
  const db = createDb(env.DB);
  const base = (env.CONNECTOR_REGISTRY_URL || DEFAULT_REGISTRY_URL).replace(/\/$/, "");
  const [state] = await db.select().from(connectorCatalogSync).where(eq(connectorCatalogSync.id, SYNC_ID));
  // Changes made while a run reads are picked up by the next one: it starts from this run's start.
  const startedAt = new Date(now.getTime() - 60_000).toISOString();
  let cursor = state?.cursor ?? null;
  let read = 0;
  let kept = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${base}/v0/servers`);
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("version", "latest");
    if (state?.since) url.searchParams.set("updated_since", state.since);
    if (cursor) url.searchParams.set("cursor", cursor);
    const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`The MCP Registry answered HTTP ${res.status}.`);
    const body = (await res.json()) as { servers?: RegistryEntry[]; metadata?: { nextCursor?: string } };
    const entries = body.servers ?? [];
    read += entries.length;
    const rows = entries.map((e) => catalogRow(e, now));
    const keep = rows.filter((r): r is CatalogRow => !!r);
    const drop = entries.filter((_, i) => !rows[i]).map((e) => e.server.name);
    kept += keep.length;
    await saveRows(db, keep, drop);
    cursor = body.metadata?.nextCursor || null;
    // Remember the page, so a run that stops early (time, an error) continues from it.
    await saveState(db, { since: state?.since ?? null, cursor });
    if (!cursor || !entries.length) {
      await saveState(db, { since: startedAt, cursor: null });
      break;
    }
  }
  return { read, kept };
}

async function saveRows(db: ReturnType<typeof createDb>, rows: CatalogRow[], drop: string[]) {
  // D1 takes up to 100 bound values per statement (local SQLite takes more, so tests can't catch
  // an overflow): fit as many rows as the column count allows.
  const perStatement = Math.floor(100 / Object.keys(getTableColumns(connectorCatalog)).length);
  const statements = [];
  for (let i = 0; i < rows.length; i += perStatement) {
    const chunk = rows.slice(i, i + perStatement);
    statements.push(
      db
        .insert(connectorCatalog)
        .values(chunk)
        .onConflictDoUpdate({
          target: connectorCatalog.id,
          set: Object.fromEntries(
            ["title", "description", "website_url", "icon_url", "url", "auth", "header_name", "header_placeholder", "category", "version", "registry_updated_at", "synced_at"].map((c) => [
              toCamel(c),
              sql.raw(`excluded.${c}`),
            ]),
          ),
        }),
    );
  }
  for (let i = 0; i < drop.length; i += 90) statements.push(db.delete(connectorCatalog).where(inArray(connectorCatalog.id, drop.slice(i, i + 90))));
  if (statements.length) await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
}

function toCamel(column: string) {
  return column.replace(/_(\w)/g, (_, ch: string) => ch.toUpperCase());
}

async function saveState(db: ReturnType<typeof createDb>, state: { since: string | null; cursor: string | null }) {
  const row = { id: SYNC_ID, ...state, updatedAt: new Date() };
  await db.insert(connectorCatalogSync).values(row).onConflictDoUpdate({ target: connectorCatalogSync.id, set: row });
}

/**
 * Searches the catalog. Without a query the official servers come first, in their order, then
 * servers with an icon and a website (usually real products) before the rest.
 */
export async function searchCatalog(
  env: Env,
  opts: { q?: string; category?: CatalogCategory; offset?: number; limit?: number },
): Promise<CatalogPage> {
  const db = createDb(env.DB);
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 60);
  const offset = Math.max(opts.offset ?? 0, 0);
  const q = opts.q?.trim().slice(0, 100);
  const pattern = q ? `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
  const like = (column: SQLWrapper) => sql`${column} like ${pattern} escape '\\'`;
  const officialRank = sql`case ${connectorCatalog.id} ${sql.join(
    OFFICIAL_CATALOG_IDS.map((id, i) => sql`when ${id} then ${i}`),
    sql` `,
  )} else ${OFFICIAL_CATALOG_IDS.length} end`;
  // A name match ranks above a match in the description.
  const titleMatch = pattern ? [sql`case when ${like(connectorCatalog.title)} then 0 else 1 end`] : [];
  const rows = await db
    .select()
    .from(connectorCatalog)
    .where(
      and(
        pattern ? sql`(${like(connectorCatalog.title)} or ${like(connectorCatalog.id)} or ${like(connectorCatalog.description)})` : undefined,
        opts.category ? eq(connectorCatalog.category, opts.category) : undefined,
      ),
    )
    .orderBy(
      officialRank,
      ...titleMatch,
      desc(sql`${connectorCatalog.iconUrl} is not null and ${connectorCatalog.websiteUrl} is not null`),
      // Names that start with a letter before "00Widget", ".prompts" and emoji.
      desc(sql`lower(substr(${connectorCatalog.title}, 1, 1)) between 'a' and 'z'`),
      asc(sql`lower(${connectorCatalog.title})`),
      asc(connectorCatalog.id),
    )
    .limit(limit + 1)
    .offset(offset);
  const [state] = await db.select().from(connectorCatalogSync).where(eq(connectorCatalogSync.id, SYNC_ID));
  const counts = await db
    .select({ id: connectorCatalog.category, count: count() })
    .from(connectorCatalog)
    .groupBy(connectorCatalog.category);
  const official = new Set(OFFICIAL_CATALOG_IDS);
  return {
    connectors: rows.slice(0, limit).map(
      (r): CatalogConnector => ({
        id: r.id,
        title: r.title,
        description: r.description,
        websiteUrl: r.websiteUrl,
        iconUrl: r.iconUrl,
        url: r.url,
        auth: r.auth,
        headerHint: r.headerName ? { name: r.headerName, placeholder: r.headerPlaceholder ?? "" } : null,
        category: r.category as CatalogCategory,
        official: official.has(r.id),
      }),
    ),
    nextOffset: rows.length > limit ? offset + limit : null,
    // A finished run leaves `since`; until the first one finishes the catalog is still filling.
    syncedAt: state?.since ? state.updatedAt.toISOString() : null,
    categories: counts.map((c) => ({ id: c.id as CatalogCategory, count: c.count })),
  };
}

/** How many servers the catalog has; for tests and diagnostics. */
export async function catalogSize(env: Env) {
  const [row] = await createDb(env.DB).select({ n: count() }).from(connectorCatalog);
  return row?.n ?? 0;
}

/** An official server's catalog entry, as an added connector shows it. */
export type OfficialMark = { id: string; title: string; iconUrl: string | null };

/** "https://mcp.notion.com/mcp/" and "https://MCP.notion.com/mcp" are the same address. */
export function sameAddress(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url;
  }
}

/**
 * The official servers' entries by address. A connector counts as official only when its address
 * is one of these: its name, description or what the server says of itself never make it so.
 */
export async function officialMarks(env: Env): Promise<Map<string, OfficialMark>> {
  const rows = await createDb(env.DB)
    .select({ id: connectorCatalog.id, title: connectorCatalog.title, iconUrl: connectorCatalog.iconUrl, url: connectorCatalog.url })
    .from(connectorCatalog)
    .where(inArray(connectorCatalog.id, OFFICIAL_CATALOG_IDS));
  return new Map(rows.map((r) => [sameAddress(r.url), { id: r.id, title: r.title, iconUrl: r.iconUrl }]));
}

/** Whether this address is an official server's (see officialMarks). */
export async function isOfficialAddress(env: Env, url: string): Promise<boolean> {
  return (await officialMarks(env)).has(sameAddress(url));
}
