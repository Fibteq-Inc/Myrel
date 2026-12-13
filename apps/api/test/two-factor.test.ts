import { ServerInfo } from "@myrel/protocol";
import { dropSecondFactors } from "../src/two-factor";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const BASE = "http://myrel.test";
const PASSWORD = "correct-horse-battery";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

function post(path: string, body: unknown, init: { token?: string; headers?: Record<string, string> } = {}) {
  return api(`/api/auth${path}`, { method: "POST", body: JSON.stringify(body), ...init });
}

async function signUp(email = `u${crypto.randomUUID()}@example.com`) {
  const res = await post("/sign-up/email", { email, password: PASSWORD, name: "Test" });
  expect(res.status).toBe(200);
  return { email, token: res.headers.get("set-auth-token")! };
}

/** A desktop or mobile app: no cookies, a bearer token, the 2FA cookies in headers. */
const APP = { "x-myrel-cookieless": "1" };

function signIn(email: string, headers: Record<string, string> = APP) {
  return post("/sign-in/email", { email, password: PASSWORD }, { headers });
}

function base32Decode(s: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}

/** The code an authenticator app shows for the otpauth:// URI right now (RFC 6238, SHA-1, 6 digits, 30 s). */
async function totp(uri: string): Promise<string> {
  const secret = base32Decode(new URL(uri).searchParams.get("secret")!);
  const counter = Math.floor(Date.now() / 30_000);
  const msg = new DataView(new ArrayBuffer(8));
  msg.setUint32(4, counter);
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg.buffer));
  const o = mac[19]! & 0xf;
  const n = ((mac[o]! & 0x7f) << 24) | (mac[o + 1]! << 16) | (mac[o + 2]! << 8) | mac[o + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}

/** Signs up and turns 2FA on, as Settings does: password, then the first code from the app. */
async function withTwoFactor() {
  const { email, token } = await signUp();
  const enabled = await post("/two-factor/enable", { password: PASSWORD }, { token });
  expect(enabled.status).toBe(200);
  const { totpURI, backupCodes } = (await enabled.json()) as { totpURI: string; backupCodes: string[] };
  const verified = await post("/two-factor/verify-totp", { code: await totp(totpURI) }, { token });
  expect(verified.status).toBe(200);
  const session = verified.headers.get("set-auth-token")!;
  expect(session).toBeTruthy();
  return { email, token: session, totpURI, backupCodes };
}

/** The password step of a sign-in with 2FA: no session yet, the pending sign-in in a header. */
async function passwordStep(email: string) {
  const res = await signIn(email);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
  expect(res.headers.get("set-auth-token")).toBeNull();
  const challenge = res.headers.get("set-myrel-two-factor");
  expect(challenge).toBeTruthy();
  return challenge!;
}

describe("two-factor sign-in", () => {
  it("is advertised by the server", async () => {
    const info = ServerInfo.parse(await (await api("/api/info")).json());
    expect(info.auth).toMatchObject({ twoFactor: true, passkey: true });
  });

  it("asks for the app's code after the password, and only then signs in", async () => {
    const { email, totpURI } = await withTwoFactor();
    const challenge = await passwordStep(email);

    const wrong = await post("/two-factor/verify-totp", { code: "000000" }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    expect(wrong.status).toBe(401);
    const noChallenge = await post("/two-factor/verify-totp", { code: await totp(totpURI) }, { headers: APP });
    expect(noChallenge.status).toBe(401);

    const ok = await post("/two-factor/verify-totp", { code: await totp(totpURI) }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    expect(ok.status).toBe(200);
    const session = ok.headers.get("set-auth-token")!;
    expect((await api("/api/account", { token: session })).status).toBe(200);
    // The pending sign-in is used up.
    const again = await post("/two-factor/verify-totp", { code: await totp(totpURI) }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    expect(again.status).toBe(401);
  });

  it("ends the sessions other devices opened before 2FA was turned on", async () => {
    const { email, token } = await signUp();
    const other = (await signIn(email)).headers.get("set-auth-token")!;
    expect((await api("/api/account", { token: other })).status).toBe(200);

    const enabled = await post("/two-factor/enable", { password: PASSWORD }, { token });
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    // Turning it on is not done until the first code: the other device still works meanwhile.
    expect((await api("/api/account", { token: other })).status).toBe(200);
    const verified = await post("/two-factor/verify-totp", { code: await totp(totpURI) }, { token });
    const mine = verified.headers.get("set-auth-token")!;

    expect((await api("/api/account", { token: other })).status).toBe(401);
    expect((await api("/api/account", { token: mine })).status).toBe(200);
  });

  it("keeps recovery codes only as hashes, and each works once", async () => {
    const { email, backupCodes } = await withTwoFactor();
    expect(backupCodes).toHaveLength(10);
    const row = await env.DB.prepare(
      "SELECT backup_codes AS codes, secret FROM two_factor WHERE user_id = (SELECT id FROM user WHERE email = ?)",
    )
      .bind(email)
      .first<{ codes: string; secret: string }>();
    const stored = JSON.parse(row!.codes) as string[];
    expect(stored).toHaveLength(10);
    for (const code of backupCodes) expect(row!.codes).not.toContain(code);
    expect(stored.every((h) => h.startsWith("h1:"))).toBe(true);
    // The app secret is sealed too.
    expect(row!.secret).not.toMatch(/^[A-Z2-7]+=*$/);

    // A stored hash sent as a code is hashed again and matches nothing.
    let challenge = await passwordStep(email);
    const hash = await post("/two-factor/verify-backup-code", { code: stored[0] }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    expect(hash.status).toBe(401);

    const used = await post("/two-factor/verify-backup-code", { code: backupCodes[0] }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    expect(used.status).toBe(200);
    expect(used.headers.get("set-auth-token")).toBeTruthy();

    challenge = await passwordStep(email);
    const reused = await post("/two-factor/verify-backup-code", { code: backupCodes[0] }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    expect(reused.status).toBe(401);
    const next = await post("/two-factor/verify-backup-code", { code: ` ${backupCodes[1]} ` }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    expect(next.status).toBe(200);
  });

  it("remembers a device for 30 days when asked, through headers for apps", async () => {
    const { email, totpURI } = await withTwoFactor();
    const challenge = await passwordStep(email);
    const ok = await post(
      "/two-factor/verify-totp",
      { code: await totp(totpURI), trustDevice: true },
      { headers: { ...APP, "x-myrel-two-factor": challenge } },
    );
    expect(ok.status).toBe(200);
    const trust = ok.headers.get("set-myrel-trust-device")!;
    expect(trust).toBeTruthy();

    const remembered = await signIn(email, { ...APP, "x-myrel-trust-device": trust });
    expect(remembered.status).toBe(200);
    expect(remembered.headers.get("set-auth-token")).toBeTruthy();
    // The remembered device's value is renewed at each sign-in, and the old one stops working.
    const renewed = remembered.headers.get("set-myrel-trust-device");
    expect(renewed).toBeTruthy();
    expect(renewed).not.toBe(trust);
    const stale = await signIn(email, { ...APP, "x-myrel-trust-device": trust });
    expect((await stale.json()) as object).toMatchObject({ twoFactorRedirect: true });

    // Another account cannot use it.
    const other = await withTwoFactor();
    const foreign = await signIn(other.email, { ...APP, "x-myrel-trust-device": renewed! });
    expect((await foreign.json()) as object).toMatchObject({ twoFactorRedirect: true });
  });

  it("turns off only with the password", async () => {
    const { email, token } = await withTwoFactor();
    expect((await post("/two-factor/disable", { password: "wrong-password-here" }, { token })).status).toBe(400);
    const off = await post("/two-factor/disable", { password: PASSWORD }, { token });
    expect(off.status).toBe(200);
    const res = await signIn(email);
    expect(res.headers.get("set-auth-token")).toBeTruthy();
  });

  it("needs a verified address to turn on 2FA or add a passkey", async () => {
    const { email, token } = await signUp();
    await env.DB.prepare("UPDATE user SET email_verified = 0 WHERE email = ?").bind(email).run();
    const refused = await post("/two-factor/enable", { password: PASSWORD }, { token });
    expect(refused.status).toBe(403);
    expect((await api("/api/auth/passkey/generate-register-options", { token })).status).toBe(403);
  });

  it("is dropped, with passkeys, when an address is verified for the first time", async () => {
    const { email } = await withTwoFactor();
    const { id } = (await env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<{ id: string }>())!;
    await env.DB.prepare(
      "INSERT INTO passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up) VALUES (?, 'k', ?, ?, 0, 'singleDevice', 0)",
    )
      .bind(crypto.randomUUID(), id, crypto.randomUUID())
      .run();
    await dropSecondFactors(env as Env, id);
    const left = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM two_factor WHERE user_id = ?1) AS tf, (SELECT count(*) FROM passkey WHERE user_id = ?1) AS pk, (SELECT two_factor_enabled FROM user WHERE id = ?1) AS on_",
    )
      .bind(id)
      .first<{ tf: number; pk: number; on_: number }>();
    expect(left).toEqual({ tf: 0, pk: 0, on_: 0 });
    expect((await signIn(email)).headers.get("set-auth-token")).toBeTruthy();
  });

  it("offers passkey sign-in options to anyone, with the person's verification required", async () => {
    const { token } = await signUp();
    const reg = await api("/api/auth/passkey/generate-register-options", { token, headers: { origin: BASE } });
    expect(reg.status).toBe(200);
    const options = (await reg.json()) as { rp: { id: string }; authenticatorSelection: { userVerification: string } };
    expect(options.rp.id).toBe("myrel.test");
    expect(options.authenticatorSelection.userVerification).toBe("required");
  });
});

describe("step-up before risky computer settings", () => {
  async function computerOf(email: string) {
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO runners (id, user_id, name, token_hash) VALUES (?, (SELECT id FROM user WHERE email = ?), 'Laptop', ?)",
    )
      .bind(id, email, crypto.randomUUID())
      .run();
    return id;
  }

  const full = (id: string, token: string) =>
    api(`/api/runners/${id}`, { method: "PATCH", token, body: JSON.stringify({ settings: { access: "full" } }) });
  const claude = (id: string, token: string) =>
    api(`/api/runners/${id}/claude/settings`, { method: "PUT", token, body: JSON.stringify({ editorId: crypto.randomUUID(), content: "{}" }) });
  const stepUp = (token: string, body: unknown) =>
    api("/api/account/step-up", { method: "POST", token, body: JSON.stringify(body) });

  it("asks for the password without 2FA, and lets the step through once it is given", async () => {
    const { email, token } = await signUp();
    const id = await computerOf(email);
    const asked = await full(id, token);
    expect(asked.status).toBe(403);
    expect(await asked.json()).toEqual({ error: "step_up_required", method: "password" });
    // Other settings need nothing more.
    const edit = await api(`/api/runners/${id}`, { method: "PATCH", token, body: JSON.stringify({ settings: { access: "edit" } }) });
    expect(edit.status).not.toBe(403);

    expect((await stepUp(token, { password: "not-the-password" })).status).toBe(401);
    expect((await stepUp(token, { password: PASSWORD })).status).toBe(200);
    // Past the check: the computer is offline, so the runner itself cannot be reached.
    expect((await full(id, token)).status).toBe(409);
    expect((await claude(id, token)).status).not.toBe(403);
  });

  it("asks for the authenticator code with 2FA, and counts only for the session that gave it", async () => {
    const { email, token, totpURI, backupCodes } = await withTwoFactor();
    const id = await computerOf(email);
    expect(await (await claude(id, token)).json()).toEqual({ error: "step_up_required", method: "code" });
    expect((await stepUp(token, { password: PASSWORD })).status).toBe(400);
    expect((await stepUp(token, { code: "000000" })).status).toBe(401);
    expect((await stepUp(token, { code: await totp(totpURI) })).status).toBe(200);
    expect((await claude(id, token)).status).not.toBe(403);

    // Another session of the same person has not proved itself.
    const challenge = await passwordStep(email);
    const other = await post("/two-factor/verify-totp", { code: await totp(totpURI) }, { headers: { ...APP, "x-myrel-two-factor": challenge } });
    const second = other.headers.get("set-auth-token")!;
    expect((await full(id, second)).status).toBe(403);
    // A recovery code works too, once.
    expect((await stepUp(second, { code: backupCodes[3], recovery: true })).status).toBe(200);
    expect((await full(id, second)).status).toBe(409);
  });

  it("stops taking codes after ten wrong ones", async () => {
    const { token, totpURI } = await withTwoFactor();
    for (let i = 0; i < 10; i++) expect((await stepUp(token, { code: "000000" })).status).toBe(401);
    expect((await stepUp(token, { code: await totp(totpURI) })).status).toBe(429);
  });
});

