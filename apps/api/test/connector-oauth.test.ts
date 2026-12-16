import { env as testEnv } from "cloudflare:test";
import { createDb, schema } from "@myrel/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { proxyMcp } from "../src/connectors/gateway";
import { accessToken, finishAuthorization, type OAuthState, readOAuth, RENEW_AHEAD_MS, renewExpiringConnectors, startAuthorization } from "../src/connectors/oauth";
import { refusedCredentials } from "../src/connectors/store";
import { encryptSecret } from "../src/crypto";

const env = testEnv as unknown as Env;
const db = createDb(env.DB);

/** An OAuth connector whose access token has just expired (or expires at `expiresAt`). */
async function expiredConnector(expiresAt = Date.now() - 1000) {
  const id = `con_${crypto.randomUUID()}`;
  const state: OAuthState = {
    clientId: "client-1",
    authorizationEndpoint: "https://as.example.com/authorize",
    tokenEndpoint: "https://as.example.com/token",
    resource: "https://as.example.com/mcp",
    redirectUri: "https://myrel.test/api/connectors/oauth/callback",
    accessToken: "old",
    refreshToken: "r1",
    expiresAt,
  };
  const now = new Date();
  await db.insert(schema.connectors).values({
    id,
    name: "Example",
    slug: `ex-${id.slice(-8)}`,
    transport: "http",
    url: state.resource,
    auth: "oauth",
    status: "ok",
    secret: await encryptSecret(env, JSON.stringify(state), id),
    tokenExpiresAt: new Date(expiresAt),
    createdAt: now,
    updatedAt: now,
  });
  return { id, state, row: () => db.select().from(schema.connectors).where(eq(schema.connectors.id, id)).then((r) => r[0]!) };
}

/** A token endpoint that honours each refresh token once and hands out the next. */
function rotatingServer(delayMs = 0) {
  let valid = "r1";
  let calls = 0;
  const fetcher = (async (_url: string, init: RequestInit) => {
    const n = ++calls;
    const ok = new URLSearchParams(String(init.body)).get("refresh_token") === valid;
    if (ok) valid = `r${n + 1}`;
    await new Promise((r) => setTimeout(r, ok ? delayMs : 0));
    return ok
      ? Response.json({ access_token: `token-${n}`, refresh_token: valid, expires_in: 3600 })
      : Response.json({ error: "invalid_grant" }, { status: 400 });
  }) as unknown as typeof fetch;
  return { fetcher, calls: () => calls };
}

describe("OAuth connector renewal", () => {
  it("renews once for calls that come at the same time", async () => {
    const c = await expiredConnector();
    const server = rotatingServer(100);
    const row = await c.row();
    expect(await Promise.all([accessToken(env, row, server.fetcher), accessToken(env, row, server.fetcher)])).toEqual(["token-1", "token-1"]);
    expect(server.calls()).toBe(1);
    const after = await c.row();
    expect(after.status).toBe("ok");
    expect((await readOAuth(env, after))?.refreshToken).toBe("r2");
  });

  it("takes the token another thread renewed while its own renewal was refused", async () => {
    const c = await expiredConnector();
    const stale = await c.row();
    // Another thread renewed it first; its answer is saved a moment after ours is refused.
    const fetcher = (async () => {
      setTimeout(async () => {
        const state = { ...c.state, accessToken: "theirs", refreshToken: "r2", expiresAt: Date.now() + 3_600_000 };
        await db.update(schema.connectors).set({ secret: await encryptSecret(env, JSON.stringify(state), c.id) }).where(eq(schema.connectors.id, c.id));
      }, 200);
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }) as unknown as typeof fetch;
    expect(await accessToken(env, stale, fetcher)).toBe("theirs");
    expect((await c.row()).status).toBe("ok");
  });

  it("keeps the sign-in when the server cannot be reached", async () => {
    const c = await expiredConnector();
    const fetcher = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    expect(await accessToken(env, await c.row(), fetcher)).toBeNull();
    expect((await c.row()).status).toBe("ok");
    const offline = (async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    expect(await accessToken(env, await c.row(), offline)).toBeNull();
    expect((await c.row()).status).toBe("ok");
  });

  it("keeps the sign-in when the token endpoint answers a 4xx page that is not an OAuth error", async () => {
    const c = await expiredConnector();
    // A firewall or proxy in front of the token endpoint, not the authorization server.
    const fetcher = (async () => new Response("<html>Forbidden</html>", { status: 403, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    expect(await accessToken(env, await c.row(), fetcher)).toBeNull();
    expect((await c.row()).status).toBe("ok");
  });

  it("asks to sign in again when the server refuses the refresh token", async () => {
    const c = await expiredConnector();
    const fetcher = (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch;
    expect(await accessToken(env, await c.row(), fetcher)).toBeNull();
    expect(await c.row()).toMatchObject({ status: "needs_auth", lastError: expect.stringContaining("invalid_grant") });
  });

  it("asks for offline_access when the authorization server offers it", async () => {
    const id = `con_${crypto.randomUUID()}`;
    const now = new Date();
    const row = {
      id, ownerId: null, projectId: null, name: "Example", slug: `ex-${id.slice(-8)}`, transport: "http" as const,
      url: "https://as.example.com/mcp", auth: "oauth" as const, command: null, args: [], runsOn: "both" as const,
      secret: null, secretNames: [], enabled: true, status: "needs_auth" as const, lastError: null, tools: [],
      createdBy: null, tokenExpiresAt: null, renewingUntil: null, toolPins: null, heldTools: [], toolWarnings: [], toolModes: {}, signIn: null, createdAt: now, updatedAt: now,
    };
    await db.insert(schema.connectors).values(row);
    const fetcher = (async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
        return Response.json({ authorization_servers: ["https://as.example.com"], scopes_supported: ["read"] });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return Response.json({
          authorization_endpoint: "https://as.example.com/authorize",
          token_endpoint: "https://as.example.com/token",
          registration_endpoint: "https://as.example.com/register",
          scopes_supported: ["read", "offline_access"],
        });
      }
      if (url.pathname === "/register") return Response.json({ client_id: "client-1" }, { status: 201 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    const link = new URL(await startAuthorization(env, row, "https://myrel.test", "usr_1", fetcher));
    expect(link.searchParams.get("scope")).toBe("read offline_access");
  });

  it("registers again when an old registration never asked for offline_access", async () => {
    const c = await expiredConnector(Date.now() + 600_000);
    const { refreshToken: _, ...old } = c.state;
    await saveState(c.id, { ...old, scope: "read" });
    const server = authorizationServer(["read", "offline_access"]);
    const link = new URL(await startAuthorization(env, await c.row(), "https://myrel.test", "usr_1", server.fetcher));
    expect(server.registrations()).toBe(1);
    expect(link.searchParams.get("client_id")).toBe("client-2");
    expect(link.searchParams.get("scope")).toBe("read offline_access");
    // The token it has keeps working until the person finishes signing in.
    expect(await readOAuth(env, await c.row())).toMatchObject({ clientId: "client-2", accessToken: "old" });
  });

  it("keeps a registration that has a refresh token, or whose server offers no offline_access", async () => {
    const renewing = await expiredConnector();
    await saveState(renewing.id, { ...renewing.state, scope: "read" });
    const offers = authorizationServer(["read", "offline_access"]);
    await startAuthorization(env, await renewing.row(), "https://myrel.test", "usr_1", offers.fetcher);
    expect(offers.discoveries()).toBe(0);

    const plain = await expiredConnector();
    const { refreshToken: _, ...old } = plain.state;
    await saveState(plain.id, { ...old, scope: "read" });
    const offersNone = authorizationServer(["read"]);
    const link = new URL(await startAuthorization(env, await plain.row(), "https://myrel.test", "usr_1", offersNone.fetcher));
    expect(offersNone.registrations()).toBe(0);
    expect(link.searchParams.get("client_id")).toBe("client-1");
  });

  it("says the server gave no refresh token when a sign-in without one runs out", async () => {
    const c = await expiredConnector();
    const { refreshToken: _, ...old } = c.state;
    await saveState(c.id, old);
    expect(await accessToken(env, await c.row(), rotatingServer().fetcher)).toBeNull();
    expect(await c.row()).toMatchObject({ status: "needs_auth", lastError: expect.stringContaining("no refresh token") });
  });
});

async function saveState(id: string, state: OAuthState) {
  await db.update(schema.connectors).set({ secret: await encryptSecret(env, JSON.stringify(state), id) }).where(eq(schema.connectors.id, id));
}

/** An authorization server at as.example.com offering `scopes`; it registers clients client-2, client-3, ... */
function authorizationServer(scopes: string[]) {
  let discoveries = 0;
  let registrations = 0;
  const fetcher = (async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      discoveries++;
      return Response.json({ authorization_servers: ["https://as.example.com"], scopes_supported: ["read"] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        authorization_endpoint: "https://as.example.com/authorize",
        token_endpoint: "https://as.example.com/token",
        registration_endpoint: "https://as.example.com/register",
        scopes_supported: scopes,
      });
    }
    if (url.pathname === "/register") return Response.json({ client_id: `client-${++registrations + 1}` }, { status: 201 });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, discoveries: () => discoveries, registrations: () => registrations };
}

/**
 * Signs in as ElevenLabs does: the authorization server is on another host, reads the client's
 * metadata document, and wraps its errors in `detail`. `metadata` changes what it says about itself.
 */
function documentServer(metadata: Record<string, unknown> = {}) {
  const tokenCalls: URLSearchParams[] = [];
  let registrations = 0;
  const fetcher = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.href === "https://docs.example.com/.well-known/oauth-protected-resource/v1/mcp") {
      return Response.json({ authorization_servers: ["https://as.docs.example.com"], scopes_supported: ["read", "write"] });
    }
    if (url.href === "https://as.docs.example.com/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: "https://as.docs.example.com",
        authorization_endpoint: "https://docs.example.com/app/authorize",
        token_endpoint: "https://as.docs.example.com/token",
        client_id_metadata_document_supported: true,
        ...metadata,
      });
    }
    if (url.pathname === "/register") {
      registrations++;
      return Response.json({ error: "access_denied" }, { status: 403 });
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(String(init?.body));
      tokenCalls.push(form);
      return form.get("code") === "good-code"
        ? Response.json({ access_token: "t1", refresh_token: "r1", expires_in: 3600 })
        : Response.json({ detail: { error: "invalid_grant", error_description: "Invalid refresh token" } }, { status: 400 });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, tokenCalls, registrations: () => registrations };
}

/** A connector to documentServer nobody signed in to yet. */
async function newConnector() {
  const id = `con_${crypto.randomUUID()}`;
  const now = new Date();
  await db.insert(schema.connectors).values({
    id, name: "Docs", slug: `docs-${id.slice(-8)}`, transport: "http", url: "https://docs.example.com/v1/mcp", auth: "oauth", status: "needs_auth", createdAt: now, updatedAt: now,
  });
  return { id, row: () => db.select().from(schema.connectors).where(eq(schema.connectors.id, id)).then((r) => r[0]!) };
}

describe("signing in with Myrel's client metadata document", () => {
  const CLIENT = "https://myrel.test/api/connectors/oauth/client.json";

  it("goes by the document where the server registers no clients", async () => {
    const c = await newConnector();
    const server = documentServer();
    const link = new URL(await startAuthorization(env, await c.row(), "https://myrel.test", "usr_1", server.fetcher));
    expect(link.origin + link.pathname).toBe("https://docs.example.com/app/authorize");
    expect(link.searchParams.get("client_id")).toBe(CLIENT);
    expect(link.searchParams.get("redirect_uri")).toBe("https://myrel.test/api/connectors/oauth/callback");
    expect(link.searchParams.get("scope")).toBe("read write");

    const state = link.searchParams.get("state")!;
    expect(await finishAuthorization(env, { code: "good-code", state, iss: "https://as.docs.example.com" }, server.fetcher)).toMatchObject({ ok: true });
    expect(server.tokenCalls[0]!.get("client_id")).toBe(CLIENT);
    expect(server.tokenCalls[0]!.has("client_secret")).toBe(false);
    expect(await readOAuth(env, await c.row())).toMatchObject({ accessToken: "t1", refreshToken: "r1" });

    // The server's refusal, wrapped in `detail`, ends the sign-in as a plain one does.
    expect(await accessToken(env, await c.row(), server.fetcher, { rejected: "t1" })).toBeNull();
    expect(await c.row()).toMatchObject({ status: "needs_auth", lastError: expect.stringContaining("Invalid refresh token") });
  });

  it("falls back to the document when the server turns the registration down", async () => {
    const c = await newConnector();
    const server = documentServer({ registration_endpoint: "https://as.docs.example.com/register" });
    const link = new URL(await startAuthorization(env, await c.row(), "https://myrel.test", "usr_1", server.fetcher));
    expect(server.registrations()).toBe(1);
    expect(link.searchParams.get("client_id")).toBe(CLIENT);
  });

  it("says why when neither way is open", async () => {
    const c = await newConnector();
    const local = startAuthorization(env, await c.row(), "http://localhost:8787", "usr_1", documentServer().fetcher);
    await expect(local).rejects.toThrow(/public https/);
    const closed = documentServer({ client_id_metadata_document_supported: undefined });
    await expect(startAuthorization(env, await c.row(), "https://myrel.test", "usr_1", closed.fetcher)).rejects.toThrow(/already knows/);
  });

  it("sends no code to a server other than the one that gave it", async () => {
    const c = await newConnector();
    const server = documentServer();
    const link = new URL(await startAuthorization(env, await c.row(), "https://myrel.test", "usr_1", server.fetcher));
    const state = link.searchParams.get("state")!;
    expect(await finishAuthorization(env, { code: "good-code", state, iss: "https://other.example.com" }, server.fetcher)).toMatchObject({ ok: false });
    expect(server.tokenCalls).toHaveLength(0);
    expect(await c.row()).toMatchObject({ status: "needs_auth", lastError: expect.stringContaining("another server") });
  });
});

describe("OAuth connector renewal across threads", () => {
  it("waits for the renewal another caller holds instead of sending the same refresh token", async () => {
    const c = await expiredConnector();
    // Another thread holds the lease; it saves its new token a moment later and lets go.
    await db.update(schema.connectors).set({ renewingUntil: new Date(Date.now() + 10_000) }).where(eq(schema.connectors.id, c.id));
    setTimeout(async () => {
      const state = { ...c.state, accessToken: "theirs", refreshToken: "r2", expiresAt: Date.now() + 3_600_000 };
      await db
        .update(schema.connectors)
        .set({ secret: await encryptSecret(env, JSON.stringify(state), c.id), renewingUntil: null })
        .where(eq(schema.connectors.id, c.id));
    }, 300);
    const server = rotatingServer();
    expect(await accessToken(env, await c.row(), server.fetcher)).toBe("theirs");
    expect(server.calls()).toBe(0);
  });

  it("takes over a lease whose holder went away, and lets go of it", async () => {
    const c = await expiredConnector();
    await db.update(schema.connectors).set({ renewingUntil: new Date(Date.now() - 1) }).where(eq(schema.connectors.id, c.id));
    const server = rotatingServer();
    expect(await accessToken(env, await c.row(), server.fetcher)).toBe("token-1");
    const after = await c.row();
    expect(after.renewingUntil).toBeNull();
    expect(after.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 3_000_000);
  });

  it("renews a token the server refused although it had not expired", async () => {
    const c = await expiredConnector(Date.now() + 3_600_000);
    const server = rotatingServer();
    expect(await accessToken(env, await c.row(), server.fetcher)).toBe("old");
    expect(await accessToken(env, await c.row(), server.fetcher, { rejected: "old" })).toBe("token-1");
    // Someone already renewed it: the newer token, no second renewal.
    expect(await accessToken(env, await c.row(), server.fetcher, { rejected: "old" })).toBe("token-1");
    expect(server.calls()).toBe(1);
  });

  it("keeps the sign-in when the token endpoint asks to wait", async () => {
    const c = await expiredConnector();
    const fetcher = (async () => Response.json({ error: "slow_down" }, { status: 429 })) as unknown as typeof fetch;
    expect(await accessToken(env, await c.row(), fetcher)).toBeNull();
    expect(await c.row()).toMatchObject({ status: "ok", renewingUntil: null });
  });
});

describe("hourly connector renewal", () => {
  it("renews tokens that expire before the next run and leaves the others", async () => {
    const soon = await expiredConnector(Date.now() + 10 * 60_000);
    const later = await expiredConnector(Date.now() + RENEW_AHEAD_MS + 3_600_000);
    // Saved before the expiry was copied out of the secret: the cron copies it.
    await db.update(schema.connectors).set({ tokenExpiresAt: null }).where(eq(schema.connectors.id, later.id));
    const fetcher = (async () => Response.json({ access_token: "fresh", refresh_token: "r9", expires_in: 3600 })) as unknown as typeof fetch;
    await renewExpiringConnectors(env, fetcher);
    expect((await readOAuth(env, await soon.row()))?.accessToken).toBe("fresh");
    expect((await readOAuth(env, await later.row()))?.accessToken).toBe("old");
    expect((await later.row()).tokenExpiresAt).not.toBeNull();
  });
});

describe("a connector that refuses its credentials", () => {
  function upstream(good: string) {
    const sent: string[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      sent.push(auth);
      return auth === `Bearer ${good}`
        ? Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } })
        : new Response("unauthorized", { status: 401, headers: { "www-authenticate": "Bearer" } });
    }) as unknown as typeof fetch;
    return { fetcher, sent };
  }
  const call = () =>
    new Request("https://myrel.test/api/agent-mcp/thr_x/c/ex", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  it("renews the token and sends the call once more", async () => {
    const c = await expiredConnector(Date.now() + 3_600_000);
    const server = rotatingServer();
    const up = upstream("token-1");
    const res = await proxyMcp(call(), { url: c.state.resource, headers: { Authorization: "Bearer old" } }, up.fetcher, undefined, (sent, again) =>
      refusedCredentials(env, c.id, sent, again, server.fetcher).then((a) => ("signedOut" in a ? { error: "signed out" } : a)),
    );
    expect(res.status).toBe(200);
    expect(up.sent).toEqual(["Bearer old", "Bearer token-1"]);
  });

  it("keeps the sign-in when the renewed token is refused too, and never passes the 401 on", async () => {
    const c = await expiredConnector(Date.now() + 3_600_000);
    const server = rotatingServer();
    // A server that answers 401 for a trouble of its own (Fibteq Flow's relay, its key lookup).
    const up = upstream("nothing works");
    const res = await proxyMcp(call(), { url: c.state.resource, headers: { Authorization: "Bearer old" } }, up.fetcher, undefined, (sent, again) =>
      refusedCredentials(env, c.id, sent, again, server.fetcher).then((a) => ("signedOut" in a ? { error: "signed out" } : a)),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { message: expect.stringContaining("The sign-in itself still works") } });
    expect(up.sent).toEqual(["Bearer old", "Bearer token-1"]);
    // Renewed once, and the sign-in stays: the next call goes out with the renewed token.
    expect(server.calls()).toBe(1);
    const after = await c.row();
    expect(after).toMatchObject({ status: "ok" });
    expect(await accessToken(env, after, server.fetcher)).toBe("token-1");
  });

  it("asks to sign in again when the token endpoint refuses the renewal a 401 asked for", async () => {
    const c = await expiredConnector(Date.now() + 3_600_000);
    const refusing = (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch;
    const answer = await refusedCredentials(env, c.id, { Authorization: "Bearer old" }, false, refusing);
    expect(answer).toMatchObject({ signedOut: { id: c.id, status: "needs_auth" } });
  });

  it("does not renew for a 401 that does not challenge the token, and sends the call once more", async () => {
    const c = await expiredConnector(Date.now() + 3_600_000);
    const server = rotatingServer();
    const sent: string[] = [];
    // Fibteq Flow's relay: a 401 of its own, without WWW-Authenticate, once.
    const fetcher = (async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get("authorization") ?? "");
      return sent.length === 1
        ? Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 })
        : Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
    }) as unknown as typeof fetch;
    const res = await proxyMcp(call(), { url: c.state.resource, headers: { Authorization: "Bearer old" } }, fetcher, undefined, (h, again) =>
      refusedCredentials(env, c.id, h, again, server.fetcher).then((a) => ("signedOut" in a ? { error: "signed out" } : a)),
    );
    expect(res.status).toBe(200);
    expect(sent).toEqual(["Bearer old", "Bearer old"]);
    expect(server.calls()).toBe(0);
  });

  it("gives the agent an error, not a renewal, when such 401s go on", async () => {
    const c = await expiredConnector(Date.now() + 3_600_000);
    const server = rotatingServer();
    const fetcher = (async () => Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 })) as unknown as typeof fetch;
    const res = await proxyMcp(call(), { url: c.state.resource, headers: { Authorization: "Bearer old" }, title: "Fibteq Flow" }, fetcher, undefined, (h, again) =>
      refusedCredentials(env, c.id, h, again, server.fetcher).then((a) => ("signedOut" in a ? { error: "signed out" } : a)),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { message: expect.stringContaining("without saying its sign-in is at fault") } });
    expect(server.calls()).toBe(0);
    expect((await c.row()).status).toBe("ok");
  });

  it("marks a connector with a stored key whose key is refused", async () => {
    const c = await expiredConnector();
    await db.update(schema.connectors).set({ auth: "headers" }).where(eq(schema.connectors.id, c.id));
    const answer = await refusedCredentials(env, c.id, { Authorization: "Bearer key" }, false);
    expect(answer).toMatchObject({ error: expect.stringContaining("refused the credentials") });
    expect(await c.row()).toMatchObject({ status: "error" });
  });
});
