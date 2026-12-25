import type { NotificationConfig, NotificationSettings, Project } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { b64urlDecode, b64urlEncode } from "../src/notifications/webpush";
import { emails, outbound, pushStatus, resetFakeModel } from "./fake-llm";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function setup() {
  const signUp = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({
      email: `u${crypto.randomUUID()}@example.com`,
      password: "correct-horse-battery",
      name: "T",
    }),
  });
  const token = signUp.headers.get("set-auth-token")!;
  const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Myrel" }) });
  const { project } = (await res.json()) as { project: Project };
  const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
  const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "do it" });
  const thread = await agent.createThread(root.id, "Release notes");
  return { token, project, agent, thread };
}

/** A browser's side of Web Push: its key pair and auth secret, and how it decrypts a message. */
async function fakeBrowser() {
  const keys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const p256dh = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) => {
    const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
  };
  const enc = (s: string) => new TextEncoder().encode(s);
  return {
    keys: { p256dh: b64urlEncode(p256dh), auth: b64urlEncode(auth) },
    async decrypt(body: Uint8Array): Promise<string> {
      const salt = body.slice(0, 16);
      const idLen = body[20]!;
      const serverKey = body.slice(21, 21 + idLen);
      const peer = await crypto.subtle.importKey("raw", serverKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const ecdh = { name: "ECDH", public: peer } as unknown as SubtleCryptoDeriveKeyAlgorithm;
      const secret = new Uint8Array(await crypto.subtle.deriveBits(ecdh, keys.privateKey, 256));
      const info = new Uint8Array([...enc("WebPush: info\0"), ...p256dh, ...serverKey]);
      const ikm = await hkdf(auth, secret, info, 32);
      const cek = await hkdf(salt, ikm, enc("Content-Encoding: aes128gcm\0"), 16);
      const nonce = await hkdf(salt, ikm, enc("Content-Encoding: nonce\0"), 12);
      const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
      const plain = new Uint8Array(
        await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + idLen)),
      );
      expect(plain.at(-1)).toBe(2); // last-record delimiter
      return new TextDecoder().decode(plain.slice(0, -1));
    },
  };
}

afterEach(resetFakeModel);

describe("notifications", () => {
  it("reports which channels this server can deliver", async () => {
    const { token } = await setup();
    const config = (await (await api("/api/notifications/config", { token })).json()) as NotificationConfig;
    expect(config).toEqual({ webPushKey: env.VAPID_PUBLIC_KEY, email: true });
    expect((await api("/api/notifications/config")).status).toBe(401);
  });

  it("sends an encrypted, VAPID-signed Web Push and drops subscriptions the push service says are gone", async () => {
    const { token, agent, thread, project } = await setup();
    const browser = await fakeBrowser();
    const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
    const reg = await api("/api/notifications/subscriptions", {
      method: "POST",
      token,
      body: JSON.stringify({ kind: "webpush", endpoint, keys: browser.keys }),
    });
    expect(reg.status).toBe(201);

    await agent.notifyThread(thread.id, "done", "The **notes** are ready.");
    const push = outbound.find((o) => o.url === endpoint)!;
    expect(push.headers.get("content-encoding")).toBe("aes128gcm");
    expect(push.headers.get("urgency")).toBe("high");
    expect(JSON.parse(await browser.decrypt(push.body))).toEqual({
      title: "Finished · Release notes",
      body: "The notes are ready.",
      url: `/projects/${project.id}/threads/${thread.id}`,
      tag: thread.id,
      project: "Myrel",
    });

    // The VAPID JWT is signed by the server's key, for the push service's origin.
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(push.headers.get("authorization")!)!;
    expect(k).toBe(env.VAPID_PUBLIC_KEY);
    const [header, claims, sig] = jwt!.split(".");
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(claims!)))).toMatchObject({
      aud: "https://fcm.googleapis.com",
      sub: "mailto:test@example.com",
    });
    const pub = await crypto.subtle.importKey("raw", b64urlDecode(k!), { name: "ECDSA", namedCurve: "P-256" }, false, [
      "verify",
    ]);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pub,
      b64urlDecode(sig!),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(ok).toBe(true);

    // A 410 from the push service removes the subscription, so the next notification skips it.
    pushStatus.set(endpoint, 410);
    await agent.notifyThread(thread.id, "ready", "again");
    outbound.length = 0;
    await agent.notifyThread(thread.id, "ready", "and again");
    expect(outbound.some((o) => o.url === endpoint)).toBe(false);
  });

  it("takes push endpoints only from browser push services, and moves one to another account only with its keys", async () => {
    const first = await setup();
    const second = await setup();
    const browser = await fakeBrowser();
    const register = (token: string, endpoint: string, keys = browser.keys) =>
      api("/api/notifications/subscriptions", { method: "POST", token, body: JSON.stringify({ kind: "webpush", endpoint, keys }) });
    expect((await register(first.token, "https://attacker.example/hook")).status).toBe(400);
    expect((await register(first.token, "http://fcm.googleapis.com/fcm/send/x")).status).toBe(400);

    const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
    expect((await register(first.token, endpoint)).status).toBe(201);
    // Someone who only knows the endpoint cannot take it over.
    expect((await register(second.token, endpoint, { p256dh: "other", auth: "other" })).status).toBe(409);
    // The same browser signing in to another account can.
    expect((await register(second.token, endpoint)).status).toBe(201);
  });

  it("delivers to Expo for the mobile app and respects each member's settings", async () => {
    const { token, agent, thread } = await setup();
    const register = (t: string) =>
      api("/api/notifications/subscriptions", {
        method: "POST",
        token,
        body: JSON.stringify({ kind: "expo", token: t }),
      });
    await register("ExponentPushToken[ok-device]");
    await register("ExponentPushToken[Gone-device]");

    await agent.notifyThread(thread.id, "blocked", "Need the API key.");
    const expo = outbound.find((o) => o.url.startsWith("https://exp.host/"))!;
    const sent = JSON.parse(new TextDecoder().decode(expo.body)) as {
      to: string;
      title: string;
      data: { threadId: string };
    }[];
    expect(sent.map((m) => m.to).sort()).toEqual(["ExponentPushToken[Gone-device]", "ExponentPushToken[ok-device]"]);
    expect(sent[0]).toMatchObject({ title: "Blocked · Release notes", data: { threadId: thread.id } });
    expect(emails).toHaveLength(1);

    // Defaults are on; turning both off leaves only the in-app list.
    expect(await (await api("/api/notifications/settings", { token })).json()).toEqual({ email: true, push: true });
    const put = await api("/api/notifications/settings", {
      method: "PUT",
      token,
      body: JSON.stringify({ email: false, push: false }),
    });
    expect((await put.json()) as NotificationSettings).toEqual({ email: false, push: false });
    outbound.length = 0;
    emails.length = 0;
    await agent.notifyThread(thread.id, "decision", "Ship it?");
    expect(outbound).toEqual([]);
    expect(emails).toEqual([]);

    // DeviceNotRegistered tokens were dropped; the good one remains.
    await api("/api/notifications/settings", { method: "PUT", token, body: JSON.stringify({ push: true }) });
    await agent.notifyThread(thread.id, "ready", "Done.");
    const again = JSON.parse(
      new TextDecoder().decode(outbound.find((o) => o.url.startsWith("https://exp.host/"))!.body),
    ) as {
      to: string;
    }[];
    expect(again.map((m) => m.to)).toEqual(["ExponentPushToken[ok-device]"]);

    const list = (await (await api("/api/notifications", { token })).json()) as { notifications: { kind: string }[] };
    expect(list.notifications.map((n) => n.kind).sort()).toEqual(["blocked", "decision", "ready"]);
  });

  it("records a thread closed by hand as finished, without telling anyone, so it stops reading as replied", async () => {
    const { token, project, agent, thread } = await setup();
    const list = async () =>
      (await (await api("/api/notifications", { token })).json()) as {
        notifications: { kind: string; threadId: string; readAt: string | null }[];
        unread: number;
      };
    const ws = (await api(`/api/projects/${project.id}/ws?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket" } })).webSocket!;
    ws.accept();
    await api("/api/notifications/subscriptions", { method: "POST", token, body: JSON.stringify({ kind: "expo", token: "ExponentPushToken[device]" }) });
    await agent.notifyThread(thread.id, "ready", "Here it is.");
    outbound.length = 0;
    emails.length = 0;

    const resolve = async () => {
      const before = (await list()).notifications.length;
      ws.send(JSON.stringify({ type: "thread.resolve", threadId: thread.id, resolved: true }));
      for (let i = 0; i < 160 && (await list()).notifications.length === before; i++) await new Promise((r) => setTimeout(r, 25));
    };
    await resolve();
    const after = await list();
    expect(after.notifications[0]).toMatchObject({ kind: "done", threadId: thread.id });
    expect(after.notifications[0]!.readAt).not.toBeNull();
    expect(after.unread).toBe(1);
    expect(outbound.filter((o) => o.url.startsWith("https://exp.host/"))).toEqual([]);
    expect(emails).toEqual([]);

    // Resolving it again changes nothing, so it adds no second record.
    ws.send(JSON.stringify({ type: "thread.resolve", threadId: thread.id, resolved: true }));
    await new Promise((r) => setTimeout(r, 100));
    expect((await list()).notifications).toHaveLength(2);
    ws.close();
  });

  it("records a closed thread that had news, not one the coordinator stopped mid-work", async () => {
    const { token, agent, thread } = await setup();
    const kinds = async () =>
      ((await (await api("/api/notifications", { token })).json()) as { notifications: { kind: string; threadId: string }[] }).notifications;

    await agent.updateThread(thread.id, { status: "review_ready" });
    await agent.notifyThread(thread.id, "ready", "Here it is.");
    await agent.closeThread(thread.id, { reason: "cancelled", by: "person" });
    expect((await kinds()).map((n) => n.kind)).toEqual(["done", "ready"]);

    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "another" });
    const working = await agent.createThread(root.id, "Still at it");
    await agent.updateThread(working.id, { status: "working" });
    await agent.closeThread(working.id, { reason: "misrouted", by: "coordinator" });
    expect((await kinds()).filter((n) => n.threadId === working.id)).toEqual([]);
  });

  it("tells each member only what they picked for the project, and keeps the rest as read", async () => {
    const { token, project, agent } = await setup();
    const join = async (name: string) => {
      const signUp = await api("/api/auth/sign-up/email", {
        method: "POST",
        body: JSON.stringify({ email: `${name}${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name }),
      });
      const t = signUp.headers.get("set-auth-token")!;
      const { user } = (await (await api("/api/auth/get-session", { token: t })).json()) as { user: { id: string } };
      await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)").bind(project.id, user.id, Date.now()).run();
      return { token: t, id: user.id };
    };
    const mine = await join("mine");
    const off = await join("off");
    const pick = (t: string, notify: string) => api(`/api/projects/${project.id}/notify`, { method: "PUT", token: t, body: JSON.stringify({ notify }) });
    const unread = async (t: string) => ((await (await api("/api/notifications", { token: t })).json()) as { unread: number }).unread;
    const listed = async (t: string) => ((await (await api("/api/notifications", { token: t })).json()) as { notifications: unknown[] }).notifications.length;

    expect(((await (await api(`/api/projects/${project.id}`, { token: mine.token })).json()) as { project: Project }).project.notify).toBe("all");
    expect(((await (await pick(mine.token, "mine")).json()) as { project: Project }).project.notify).toBe("mine");
    expect((await pick(off.token, "off")).status).toBe(200);
    expect((await pick(off.token, "sometimes")).status).toBe(400);

    const open = async (author: string) => {
      const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: author, body: "do it" });
      return agent.createThread(root.id, "Work");
    };
    emails.length = 0;
    const others = await open("x");
    await agent.notifyThread(others.id, "done", "Done.");
    expect([await unread(token), await unread(mine.token), await unread(off.token)]).toEqual([1, 0, 0]);
    expect([await listed(mine.token), await listed(off.token)]).toEqual([1, 1]);
    expect(emails).toHaveLength(1);

    // Started by them, written in by them, or a turn of it worked for them.
    await agent.notifyThread((await open(mine.id)).id, "ready", "Here.");
    await agent.sendMessage({ threadId: others.id, authorKind: "user", authorId: mine.id, body: "me too" });
    await agent.notifyThread(others.id, "ready", "Here.");
    const forwarded = await open("x");
    await agent.threadWorksFor(forwarded.id, mine.id);
    await agent.notifyThread(forwarded.id, "ready", "Here.");
    expect(await unread(mine.token)).toBe(3);
    // Nobody's thread (Myrel started it): not lost on someone who only hears of their own.
    const post = await agent.sendMessage({ threadId: null, authorKind: "system", authorId: "myrel", body: "Upkeep" });
    await agent.notifyThread((await agent.createThread(post.id, "Upkeep")).id, "decision", "Delete it?");
    expect([await unread(mine.token), await unread(off.token)]).toEqual([4, 0]);
  });
});
