import { createDb, schema } from "@myrel/db";
import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "../crypto";
import { blockedUrl } from "./client";
import type { ConnectorRow } from "./store";

const { connectors } = schema;

/**
 * Signing in to a remote MCP server the way MCP clients do (OAuth 2.1 with PKCE): find the server's
 * authorization server, make Myrel known there as a client (by registering, or with its client
 * metadata document), send the person to sign in, and keep and refresh the token. Everything lives
 * sealed in the connector's `secret`; the agent never sees it.
 */
export type OAuthState = {
  clientId: string;
  clientSecret?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  /** The authorization server's identifier, as the MCP server names it (sign-ins set up before it was kept have none). */
  issuer?: string;
  /** The MCP server's URL, sent as the RFC 8707 resource so the token is for it alone. */
  resource: string;
  scope?: string;
  redirectUri: string;
  /** A sign-in in progress, and who started it (sign-ins from before that was kept have none). */
  pending?: { state: string; verifier: string; by?: string; back?: SignInReturn; app?: true };
  accessToken?: string;
  refreshToken?: string;
  /** Epoch ms; absent when the server did not say. */
  expiresAt?: number;
};

/** A sign-in started from a suggestion card in a thread: the person goes back there, and the card learns the result. */
export type SignInReturn = { projectId: string; threadId: string; suggestionId: string; offerId: string };

/**
 * Where a sign-in goes once done: `back` to a suggestion card's thread, and `app` when the desktop
 * or mobile app started it, so the page it ends on is marked ?app (no plans or purchases there).
 */
export type SignInOptions = { back?: SignInReturn; app?: boolean };

/** Where the authorization server sends the person back to. */
export const CALLBACK_PATH = "/api/connectors/oauth/callback";

/** Where this server publishes its client metadata document (see clientMetadata). */
export const CLIENT_METADATA_PATH = "/api/connectors/oauth/client.json";

/**
 * Who Myrel is, for authorization servers that read it from the client instead of registering it
 * (OAuth Client ID Metadata Documents, MCP's preferred way since 2025-11-25): the document's own
 * address is the client id, so `origin` must be the one sign-ins start from.
 */
export function clientMetadata(origin: string) {
  return {
    client_id: `${origin}${CLIENT_METADATA_PATH}`,
    client_name: "Myrel",
    client_uri: origin,
    redirect_uris: [`${origin}${CALLBACK_PATH}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

const TIMEOUT_MS = 15_000;

export async function readOAuth(env: Env, row: Pick<ConnectorRow, "id" | "secret">): Promise<OAuthState | null> {
  if (!row.secret) return null;
  try {
    return JSON.parse(await decryptSecret(env, row.secret, row.id)) as OAuthState;
  } catch {
    return null;
  }
}

async function saveOAuth(env: Env, id: string, state: OAuthState, extra: Partial<ConnectorRow> = {}) {
  await createDb(env.DB)
    .update(connectors)
    .set({
      secret: await encryptSecret(env, JSON.stringify(state), id),
      secretNames: [],
      tokenExpiresAt: state.expiresAt ? new Date(state.expiresAt) : null,
      updatedAt: new Date(),
      ...extra,
    })
    .where(eq(connectors.id, id));
}

/**
 * Starts a sign-in: discovers the server and makes Myrel known to it on first use, then returns the
 * link that sends the person to the server's sign-in page. `origin` is this server's public address;
 * `by` is the person signing in, whose account the answer must come back to (see pendingSignIn).
 */
export async function startAuthorization(
  env: Env,
  row: ConnectorRow,
  origin: string,
  by: string,
  fetcher: typeof fetch = fetch,
  { back, app }: SignInOptions = {},
): Promise<string> {
  if (!row.url) throw new Error("This connector has no address.");
  const redirectUri = `${origin}${CALLBACK_PATH}`;
  let state = await readOAuth(env, row);
  if (!state || state.redirectUri !== redirectUri || state.resource !== row.url) {
    state = await identify(row.url, origin, fetcher);
  } else if (!state.refreshToken && !hasScope(state.scope, "offline_access")) {
    // A registration made before Myrel asked for offline_access (or before the server offered it)
    // is turned down when it asks for it now, and without it the server hands out no refresh
    // token: every sign-in would end with its first access token. Register afresh if the server
    // offers it today; a server that does not, or cannot be read, keeps the registration it has.
    const found = await discover(row.url, fetcher).catch(() => null);
    if (found && hasScope(found.scope, "offline_access")) {
      const old = state;
      state = await identify(row.url, origin, fetcher, found)
        .then((fresh) => ({ ...fresh, accessToken: old.accessToken, expiresAt: old.expiresAt }))
        .catch(() => old);
    }
  }
  const verifier = randomToken();
  const pending = { state: `${row.id}.${randomToken()}`, verifier, by, ...(back && { back }), ...(app && { app: true as const }) };
  await saveOAuth(env, row.id, { ...state, pending });
  const url = new URL(state.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", state.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", await challenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", pending.state);
  url.searchParams.set("resource", state.resource);
  if (state.scope) url.searchParams.set("scope", state.scope);
  return url.toString();
}

/**
 * The sign-in a callback's state names, while it is in progress: its connector and who started it.
 * The callback finishes it only for that person, so a link someone else started cannot put the
 * clicker's account into the starter's connector.
 */
export async function pendingSignIn(env: Env, stateParam: string | undefined): Promise<{ id: string; by: string | null } | null> {
  const id = stateParam?.split(".")[0] ?? "";
  const [row] = id ? await createDb(env.DB).select().from(connectors).where(eq(connectors.id, id)) : [];
  const state = row ? await readOAuth(env, row) : null;
  if (!state?.pending || state.pending.state !== stateParam) return null;
  return { id, by: state.pending.by ?? null };
}

/**
 * The person came back from signing in. Returns the connector it was for, or why it failed.
 * The state ties the answer to the sign-in Myrel started, so no session is needed here.
 */
export async function finishAuthorization(
  env: Env,
  params: { code?: string; state?: string; error?: string; iss?: string },
  fetcher: typeof fetch = fetch,
): Promise<
  | { ok: true; id: string; by?: string; back?: SignInReturn; app?: true }
  | { ok: false; id: string | null; error: string; back?: SignInReturn; app?: true }
> {
  const id = params.state?.split(".")[0] ?? "";
  const [row] = id ? await createDb(env.DB).select().from(connectors).where(eq(connectors.id, id)) : [];
  if (!row) return { ok: false, id: null, error: "unknown_sign_in" };
  const state = await readOAuth(env, row);
  if (!state?.pending || state.pending.state !== params.state) return { ok: false, id, error: "unknown_sign_in" };
  const { back, by, app } = state.pending;
  if (params.error || !params.code) {
    await saveOAuth(env, id, { ...state, pending: undefined }, { status: "needs_auth", lastError: params.error ?? "Sign-in was cancelled." });
    return { ok: false, id, error: params.error ?? "cancelled", back, app };
  }
  try {
    if (params.iss && !answersFor(state, params.iss)) {
      throw new Error("The sign-in came back from another server than the one it was started for. Sign in again.");
    }
    const tokens = await tokenRequest(state, {
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: state.redirectUri,
      code_verifier: state.pending.verifier,
    }, fetcher);
    await saveOAuth(env, id, { ...withTokens(state, tokens), pending: undefined }, { status: "ok", lastError: null });
    return { ok: true, id, by, back, app };
  } catch (err) {
    const message = errorText(err);
    await saveOAuth(env, id, { ...state, pending: undefined }, { status: "needs_auth", lastError: message });
    return { ok: false, id, error: message, back, app };
  }
}

/**
 * Whether `iss`, the server that says it signed the person in (RFC 9207), is the one this sign-in
 * was for. Every server that reads Myrel's metadata document knows it by the same client id, so one
 * server could send the person on to another and get that one's code: the code only goes to the
 * server that gave it. One whose metadata names it differently still passes on its own host.
 */
function answersFor(state: OAuthState, iss: string): boolean {
  if (!state.issuer || iss.replace(/\/$/, "") === state.issuer.replace(/\/$/, "")) return true;
  try {
    return new URL(iss).origin === new URL(state.tokenEndpoint).origin;
  } catch {
    return false;
  }
}

/**
 * A valid access token for the connector, renewed when it is about to expire, or when the server
 * refused it (`rejected`: the token it turned down). Null when the person has to sign in again (the
 * connector is marked so), or when the server could not be reached to renew it (the next call tries
 * again).
 */
export async function accessToken(
  env: Env,
  row: ConnectorRow,
  fetcher: typeof fetch = fetch,
  { rejected }: { rejected?: string } = {},
): Promise<string | null> {
  const state = await readOAuth(env, row);
  if (!state?.accessToken) return null;
  if (state.accessToken !== rejected && usable(state, 60_000)) return state.accessToken;
  return renewal(env, row.id, state.accessToken, fetcher);
}

/** Whether the token is still good for at least `margin` ms (one with no expiry always is). */
function usable(state: OAuthState, margin = 0): boolean {
  return !!state.accessToken && (!state.expiresAt || state.expiresAt > Date.now() + margin);
}

/**
 * Renews the connector's token unless someone already replaced `stale`. A turn's first calls (the
 * CLI's and the tool-list check) come at once: in one isolate they share one renewal, and across
 * isolates (other threads, settings, the cron) the lease in D1 lets only one of them ask.
 */
function renewal(env: Env, id: string, stale: string, fetcher: typeof fetch): Promise<string | null> {
  let pending = renewals.get(id);
  if (!pending) {
    pending = renewOnce(env, id, stale, fetcher).finally(() => renewals.delete(id));
    renewals.set(id, pending);
  }
  return pending;
}

const renewals = new Map<string, Promise<string | null>>();

/** How long one renewal may hold the lease: its token request gives up after TIMEOUT_MS. */
export const RENEW_LEASE_MS = TIMEOUT_MS + 5_000;

async function renewOnce(env: Env, id: string, stale: string, fetcher: typeof fetch): Promise<string | null> {
  const db = createDb(env.DB);
  const giveUp = Date.now() + RENEW_LEASE_MS + 5_000;
  for (;;) {
    const [row] = await db.select().from(connectors).where(eq(connectors.id, id));
    const state = row ? await readOAuth(env, row) : null;
    if (!row?.secret || !state?.accessToken) return null;
    // Someone renewed it (or the person signed in again) meanwhile.
    if (state.accessToken !== stale && usable(state)) return state.accessToken;
    if (row.status === "needs_auth") return null;
    // The server honours a refresh token only once, and many end the whole sign-in when one comes
    // back: take the lease, on the secret as read, so nobody else asks with the same refresh token.
    const now = Date.now();
    const [held] = await db
      .update(connectors)
      .set({ renewingUntil: new Date(now + RENEW_LEASE_MS) })
      .where(
        and(
          eq(connectors.id, id),
          eq(connectors.secret, row.secret),
          or(isNull(connectors.renewingUntil), lt(connectors.renewingUntil, new Date(now))),
        ),
      )
      .returning({ id: connectors.id });
    if (held) return renew(env, row, state, fetcher);
    if (Date.now() > giveUp) return null;
    await sleep(500);
  }
}

/** Renews with the refresh token, holding the lease; always lets go of it. */
async function renew(env: Env, row: ConnectorRow, state: OAuthState, fetcher: typeof fetch): Promise<string | null> {
  const db = createDb(env.DB);
  const release = () => db.update(connectors).set({ renewingUntil: null }).where(eq(connectors.id, row.id));
  if (!state.refreshToken) {
    // Nothing to renew with: the server gave no refresh token when the person signed in.
    const lastError = "The sign-in expired, and the server gave no refresh token to renew it. Sign in again.";
    await db.update(connectors).set({ status: "needs_auth", lastError, renewingUntil: null }).where(eq(connectors.id, row.id));
    return null;
  }
  try {
    const tokens = await tokenRequest(state, { grant_type: "refresh_token", refresh_token: state.refreshToken }, fetcher);
    const next = withTokens(state, tokens);
    // updatedAt stays: it says how old the stored tool list is (see refreshStaleTools).
    await saveOAuth(env, row.id, next, { status: "ok", lastError: null, renewingUntil: null, updatedAt: row.updatedAt });
    return next.accessToken!;
  } catch (err) {
    // The person may have signed in again while it was refused: wait a little for that token
    // before calling the sign-in gone.
    for (let i = 0; i < 4; i++) {
      const [fresh] = await db.select().from(connectors).where(eq(connectors.id, row.id));
      const now = fresh ? await readOAuth(env, fresh) : null;
      if (now?.accessToken && now.accessToken !== state.accessToken && usable(now)) {
        await release();
        return now.accessToken;
      }
      if (!(err instanceof Refused) || !fresh || fresh.secret !== row.secret) break;
      await sleep(500);
    }
    // Only the server saying no ends the sign-in; an outage, a timeout or "too many requests" does not.
    if (err instanceof Refused) {
      await db
        .update(connectors)
        .set({ status: "needs_auth", lastError: `The sign-in could not be renewed: ${errorText(err)}` })
        .where(and(eq(connectors.id, row.id), row.secret ? eq(connectors.secret, row.secret) : undefined));
    }
    await release();
    return null;
  }
}

/** Connectors the hourly cron renews at most per run, one after another. */
const CRON_RENEWALS = 100;
/** The cron renews tokens that would expire before its next run (hourly), with some room. */
export const RENEW_AHEAD_MS = 75 * 60_000;

/**
 * The hourly cron: renews OAuth tokens that expire before the next run, so turns start with a fresh
 * token instead of renewing at once, and sign-ins nobody used for a while keep their refresh token
 * alive. Tokens saved before their expiry was copied out of the secret get it copied here.
 */
export async function renewExpiringConnectors(env: Env, fetcher: typeof fetch = fetch, now = Date.now()): Promise<{ renewed: number; failed: number }> {
  const db = createDb(env.DB);
  const rows = await db
    .select()
    .from(connectors)
    .where(
      and(
        eq(connectors.auth, "oauth"),
        eq(connectors.enabled, true),
        ne(connectors.status, "needs_auth"),
        or(isNull(connectors.tokenExpiresAt), lt(connectors.tokenExpiresAt, new Date(now + RENEW_AHEAD_MS))),
      ),
    )
    .limit(CRON_RENEWALS);
  let renewed = 0;
  let failed = 0;
  for (const row of rows) {
    const state = await readOAuth(env, row);
    if (!state?.accessToken || !state.refreshToken || !state.expiresAt) continue;
    if (state.expiresAt > now + RENEW_AHEAD_MS) {
      if (!row.tokenExpiresAt) await db.update(connectors).set({ tokenExpiresAt: new Date(state.expiresAt) }).where(eq(connectors.id, row.id));
      continue;
    }
    if (await renewal(env, row.id, state.accessToken, fetcher)) renewed++;
    else failed++;
  }
  return { renewed, failed };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The token endpoint turned the request down (as opposed to not answering, or asking to wait). */
class Refused extends Error {}

type TokenAnswer = { access_token: string; refresh_token?: string; expires_in?: number };

function withTokens(state: OAuthState, t: TokenAnswer): OAuthState {
  return {
    ...state,
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? state.refreshToken,
    expiresAt: typeof t.expires_in === "number" ? Date.now() + t.expires_in * 1000 : undefined,
  };
}

async function tokenRequest(state: OAuthState, params: Record<string, string>, fetcher: typeof fetch): Promise<TokenAnswer> {
  const body = new URLSearchParams({ ...params, client_id: state.clientId, resource: state.resource });
  if (state.clientSecret) body.set("client_secret", state.clientSecret);
  const res = await fetcher(state.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  type TokenError = { error?: unknown; error_description?: unknown };
  const answer = ((await res.json().catch(() => null)) ?? {}) as Partial<TokenAnswer> & TokenError & { detail?: TokenError | null };
  if (!res.ok || typeof answer.access_token !== "string") {
    // Some servers (FastAPI's error pages, as ElevenLabs sends them) wrap the error in `detail`.
    const { error, error_description } = typeof answer.error === "string" ? answer : (answer.detail ?? {});
    const said = [error_description, error].find((v): v is string => typeof v === "string");
    // Only the authorization server's own error answer (RFC 6749 §5.2: JSON with an `error`) says the
    // grant is no good. 408 and 429 ask to come back later, and a 4xx page without one (a firewall,
    // a proxy, a route that moved) says nothing about the sign-in.
    const refused = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429 && typeof error === "string";
    throw new (refused ? Refused : Error)(said ?? `The token endpoint answered HTTP ${res.status}.`);
  }
  return answer as TokenAnswer;
}

/** Where and how a server signs people in, read from its metadata. */
type Discovery = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  /** Where new clients register (RFC 7591), if they can. */
  registration: string | null;
  /** Whether it reads clients' metadata documents (see clientMetadata). */
  readsClientMetadata: boolean;
  scope?: string;
};

/** Finds the server's authorization server (RFC 9728, RFC 8414) and the scopes Myrel asks for there. */
async function discover(resource: string, fetcher: typeof fetch): Promise<Discovery> {
  const base = new URL(resource);
  const path = base.pathname.replace(/\/$/, "");
  const metadata =
    (await getJson(`${base.origin}/.well-known/oauth-protected-resource${path}`, fetcher)) ??
    (await getJson(`${base.origin}/.well-known/oauth-protected-resource`, fetcher)) ??
    (await getJson(await resourceMetadataFromChallenge(resource, fetcher), fetcher));
  const issuer = firstString(metadata?.authorization_servers) ?? base.origin;
  const server = await authorizationServer(issuer, fetcher);
  if (!server) {
    throw new Error(
      metadata
        ? "This server's sign-in settings could not be read. Check the address, or add it with a header (an API key) instead."
        : "This server does not say how to sign in to it, or could not be reached. Check the address, or add it with a header (an API key) instead.",
    );
  }
  const authorizationEndpoint = String(server.authorization_endpoint ?? "");
  const tokenEndpoint = String(server.token_endpoint ?? "");
  const registration = typeof server.registration_endpoint === "string" ? server.registration_endpoint : null;
  for (const url of [authorizationEndpoint, tokenEndpoint, registration]) {
    if (url && blockedUrl(url)) throw new Error("This server's sign-in is at an address Myrel cannot use.");
  }
  if (!authorizationEndpoint || !tokenEndpoint) throw new Error("This server's sign-in settings are incomplete.");
  const scopes = stringList(metadata?.scopes_supported) ?? stringList(server.scopes_supported) ?? [];
  // Servers that hand out refresh tokens only for offline_access list it on the authorization
  // server, not the resource: without it the sign-in ends with the first access token.
  if (stringList(server.scopes_supported)?.includes("offline_access") && !scopes.includes("offline_access")) scopes.push("offline_access");
  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    registration,
    readsClientMetadata: server.client_id_metadata_document_supported === true,
    scope: scopes.join(" ") || undefined,
  };
}

/**
 * Makes Myrel known to the server's authorization server: registers where that is offered, and
 * otherwise goes by its client metadata document. MCP prefers the document, but it only works when
 * the authorization server can reach this Myrel, which a self-hosted one may not allow.
 */
async function identify(resource: string, origin: string, fetcher: typeof fetch, found?: Discovery): Promise<OAuthState> {
  const server = found ?? (await discover(resource, fetcher));
  const client = clientMetadata(origin);
  const publicClient = server.readsClientMetadata && !blockedUrl(client.client_id);
  const known: { clientId: string; clientSecret?: string } = { clientId: client.client_id };
  if (!server.registration && !publicClient) {
    throw new Error(
      server.readsClientMetadata
        ? "To sign in, this server has to read Myrel's details from a public https:// address, and this Myrel does not have one."
        : "This server only signs in apps it already knows, and Myrel is not one of them. If it offers an API key, add it with a header instead.",
    );
  }
  const { clientId, clientSecret } = server.registration
    ? await register(server.registration, client, server.scope, fetcher).catch((err) => {
        if (publicClient) return known;
        throw err;
      })
    : known;
  return {
    clientId,
    ...(clientSecret && { clientSecret }),
    issuer: server.issuer,
    authorizationEndpoint: server.authorizationEndpoint,
    tokenEndpoint: server.tokenEndpoint,
    resource,
    scope: server.scope,
    redirectUri: client.redirect_uris[0]!,
  };
}

/** Registers Myrel on the server's authorization server (RFC 7591). */
async function register(
  endpoint: string,
  { client_id: _, ...client }: ReturnType<typeof clientMetadata>,
  scope: string | undefined,
  fetcher: typeof fetch,
): Promise<{ clientId: string; clientSecret?: string }> {
  const res = await fetcher(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ...client, client_uri: "https://myrel.fibteq.io", ...(scope && { scope }) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const given = (await res.json().catch(() => ({}))) as { client_id?: unknown; client_secret?: unknown; error_description?: unknown };
  if (!res.ok || typeof given.client_id !== "string") {
    throw new Error(`Registering for sign-in failed: ${typeof given.error_description === "string" ? given.error_description : `HTTP ${res.status}`}`);
  }
  return { clientId: given.client_id, ...(typeof given.client_secret === "string" && { clientSecret: given.client_secret }) };
}

/** The resource metadata address from an unauthenticated call's WWW-Authenticate header. */
async function resourceMetadataFromChallenge(resource: string, fetcher: typeof fetch): Promise<string | null> {
  try {
    const res = await fetcher(resource, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    return /resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate") ?? "")?.[1] ?? null;
  } catch {
    return null;
  }
}

async function authorizationServer(issuer: string, fetcher: typeof fetch): Promise<Record<string, unknown> | null> {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/$/, "");
  const candidates = path
    ? [
        `${url.origin}/.well-known/oauth-authorization-server${path}`,
        `${url.origin}/.well-known/openid-configuration${path}`,
        `${url.origin}${path}/.well-known/openid-configuration`,
      ]
    : [`${url.origin}/.well-known/oauth-authorization-server`, `${url.origin}/.well-known/openid-configuration`];
  for (const candidate of candidates) {
    const doc = await getJson(candidate, fetcher);
    if (doc?.authorization_endpoint) return doc;
  }
  return null;
}

async function getJson(url: string | null, fetcher: typeof fetch): Promise<Record<string, unknown> | null> {
  if (!url || blockedUrl(url)) return null;
  try {
    const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const doc = (await res.json()) as unknown;
    return doc && typeof doc === "object" ? (doc as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function firstString(v: unknown): string | null {
  return Array.isArray(v) && typeof v[0] === "string" ? v[0] : null;
}

function hasScope(scope: string | undefined, name: string): boolean {
  return scope?.split(" ").includes(name) ?? false;
}

function stringList(v: unknown): string[] | null {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : null;
}

function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function challenge(verifier: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500);
}
