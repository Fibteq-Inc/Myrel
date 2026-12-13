import { passkey } from "@better-auth/passkey";
import { createDb, schema } from "@myrel/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { parseSetCookieHeader } from "better-auth/cookies";
import { twoFactor } from "better-auth/plugins/two-factor";
import { eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { createAuth } from "./auth";
import type { AppEnv } from "./middleware";
import { verificationRequired } from "./verification";

/**
 * Two-factor sign-in (İsmail's choices of 2026-12-13): a code from an authenticator app (TOTP) or a
 * one-time recovery code after the password, a "remember this device for 30 days" box, and passkeys
 * as a sign-in of their own. Each person turns these on for themselves; nobody can reset them.
 *
 * Better Auth's plugins do the work. What Myrel adds around them:
 * - recovery codes are kept only as keyed hashes (the plugin would keep them encrypted);
 * - a verified address before turning either on, because a first verification starts the account
 *   clean (auth.ts firstVerification) and so also drops what a stranger set up before it;
 * - other sessions end once 2FA is on;
 * - passkeys must verify the person (PIN, fingerprint, face), since they skip the password and the code;
 * - desktop and mobile apps keep no cookies, so the cookies the plugin keeps between the password
 *   and the code (and for a remembered device) travel in headers for them (see cookielessBridge).
 */
export function twoFactorPlugins(env: Env, origin?: string): BetterAuthPlugin[] {
  const appName = env.INSTANCE_NAME || "Myrel";
  return [
    twoFactor({
      issuer: appName,
      trustDeviceMaxAge: TRUST_DEVICE_SEC,
      backupCodeOptions: {
        amount: 10,
        storeBackupCodes: {
          encrypt: async (codes) => JSON.stringify(await hashCodes(env, JSON.parse(codes) as string[])),
          // Stored hashes come back as they are; a code being checked is hashed first (myrelGuards).
          decrypt: async (stored) => stored,
        },
      },
    }),
    passkey({
      rpID: passkeyRpId(env, origin),
      rpName: appName,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      authentication: {
        afterVerification: async ({ verification }) => {
          if (!verification.authenticationInfo.userVerified) {
            throw new APIError("UNAUTHORIZED", { message: "The passkey did not verify you.", code: "PASSKEY_NOT_VERIFIED" });
          }
        },
      },
    }),
    myrelGuards(env),
    cookielessBridge(),
  ];
}

/** How long "remember this device" skips the code. */
export const TRUST_DEVICE_SEC = 30 * 24 * 60 * 60;

/** Headers that carry the plugin's cookies for clients without cookies (desktop, mobile). */
export const TWO_FACTOR_HEADERS = {
  /** Sent by a client that keeps no cookies, so the answer carries them in the headers below. */
  cookieless: "x-myrel-cookieless",
  challenge: "x-myrel-two-factor",
  trustDevice: "x-myrel-trust-device",
  setChallenge: "set-myrel-two-factor",
  setTrustDevice: "set-myrel-trust-device",
} as const;

/**
 * The passkey's relying party: the host people sign in on. BETTER_AUTH_URL when set, else the host
 * the request came to (the web app is served by the API's own origin).
 */
function passkeyRpId(env: Env, origin?: string): string {
  const base = env.BETTER_AUTH_URL || origin;
  try {
    return base ? new URL(base).hostname : "localhost";
  } catch {
    return "localhost";
  }
}

// ---- Recovery codes ----

const HASH_PREFIX = "h1:";
const encoder = new TextEncoder();

async function codeKey(env: Pick<Env, "BETTER_AUTH_SECRET"> & { KEY_ENCRYPTION_SECRET?: string }): Promise<CryptoKey> {
  const source = env.KEY_ENCRYPTION_SECRET || env.BETTER_AUTH_SECRET;
  if (!source) throw new Error("No KEY_ENCRYPTION_SECRET or BETTER_AUTH_SECRET to hash recovery codes with.");
  const material = await crypto.subtle.importKey("raw", encoder.encode(source), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("myrel"), info: encoder.encode("myrel-recovery-codes-v1") },
    material,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
}

/** A recovery code as it is stored: an HMAC under a key derived from the server's secret. */
export async function hashRecoveryCode(env: Env, code: string): Promise<string> {
  const mac = await crypto.subtle.sign("HMAC", await codeKey(env), encoder.encode(code.trim()));
  const b64 = btoa(String.fromCharCode(...new Uint8Array(mac)));
  return HASH_PREFIX + b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** New codes are hashed; what is left after one is used is already hashed and stays as it is. */
async function hashCodes(env: Env, codes: string[]): Promise<string[]> {
  return Promise.all(codes.map((c) => (c.startsWith(HASH_PREFIX) ? c : hashRecoveryCode(env, c))));
}

// ---- Guards around the plugins ----

/** Auth routes that set up a second factor, under /api/auth. */
const SETUP_PATHS = ["/two-factor/enable", "/passkey/generate-register-options", "/passkey/verify-registration"];

/**
 * Setting up 2FA or a passkey waits for a verified address. A route middleware rather than a Better
 * Auth hook: hooks see the request before bearer turns the token into a session.
 */
export const needsVerifiedAddress = createMiddleware<AppEnv>(async (c, next) => {
  if (verificationRequired(c.env) && SETUP_PATHS.some((p) => c.req.path.endsWith(`/auth${p}`))) {
    const session = await createAuth(c.env)
      .api.getSession({ headers: c.req.raw.headers })
      .catch(() => null);
    if (session && !session.user.emailVerified) {
      return c.json({ code: "EMAIL_NOT_VERIFIED", message: "Verify your email address first." }, 403);
    }
  }
  await next();
});

function myrelGuards(env: Env): BetterAuthPlugin {
  return {
    id: "myrel-two-factor-guards",
    hooks: {
      before: [
        {
          // The stored codes are hashes, so the code being checked is compared as one. Whatever is
          // sent is hashed, so a stored hash sent as a code matches nothing.
          matcher: (ctx) => ctx.path === "/two-factor/verify-backup-code",
          handler: createAuthMiddleware(async (ctx) => {
            const code = (ctx.body as { code?: unknown } | undefined)?.code;
            if (typeof code !== "string") return;
            return { context: { body: { ...ctx.body, code: await hashRecoveryCode(env, code) } } };
          }),
        },
      ],
      after: [
        {
          // The first code after turning 2FA on: sessions on other devices were opened without it.
          matcher: (ctx) => ctx.path === "/two-factor/verify-totp",
          handler: createAuthMiddleware(async (ctx) => {
            const before = ctx.context.session;
            const fresh = ctx.context.newSession;
            if (!before?.session || !fresh || ctx.context.returned instanceof Error) return;
            for (const s of await ctx.context.internalAdapter.listSessions(fresh.user.id)) {
              if (s.token !== fresh.session.token) await ctx.context.internalAdapter.deleteSession(s.token);
            }
          }),
        },
        {
          // The password step of a sign-in that waits for its code has no session: the bearer plugin
          // already put the token of the session the two-factor plugin then deleted in a header.
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned as { twoFactorRedirect?: boolean } | undefined;
            if (returned?.twoFactorRedirect) ctx.context.responseHeaders?.delete("set-auth-token");
          }),
        },
        {
          // A verification link signs in by itself; an account with 2FA signs in with its code.
          matcher: (ctx) => ctx.path === "/verify-email",
          handler: createAuthMiddleware(async (ctx) => {
            const fresh = ctx.context.newSession;
            if (!fresh || !(fresh.user as { twoFactorEnabled?: boolean }).twoFactorEnabled) return;
            await ctx.context.internalAdapter.deleteSession(fresh.session.token);
            ctx.context.setNewSession(null);
          }),
        },
      ],
    },
  };
}

/**
 * Drops everything that signs in besides the password. A first verification calls it: whoever set
 * those up before the address was proven to be theirs is not its owner.
 */
export async function dropSecondFactors(env: Env, userId: string): Promise<void> {
  const db = createDb(env.DB);
  await db.batch([
    db.delete(schema.twoFactor).where(eq(schema.twoFactor.userId, userId)),
    db.delete(schema.passkey).where(eq(schema.passkey.userId, userId)),
    db.update(schema.user).set({ twoFactorEnabled: false }).where(eq(schema.user.id, userId)),
  ]);
}

// ---- Clients without cookies ----

const BRIDGED = { two_factor: TWO_FACTOR_HEADERS.challenge, trust_device: TWO_FACTOR_HEADERS.trustDevice } as const;
const BRIDGED_OUT = { two_factor: TWO_FACTOR_HEADERS.setChallenge, trust_device: TWO_FACTOR_HEADERS.setTrustDevice } as const;

/**
 * The two-factor plugin keeps the pending sign-in (between the password and the code) and a
 * remembered device in signed cookies. Apps that keep a bearer token instead send
 * `x-myrel-cookieless: 1`; their answers repeat those cookies' values in `set-myrel-*` headers (empty
 * when the cookie is cleared), and they send them back in `x-myrel-*` headers, which become the
 * cookies again here. The values are the signed cookie values, so they are checked as cookies are.
 */
function cookielessBridge(): BetterAuthPlugin {
  return {
    id: "myrel-cookieless-two-factor",
    hooks: {
      before: [
        {
          matcher: (ctx) => Object.values(BRIDGED).some((h) => ctx.headers?.has(h)),
          handler: createAuthMiddleware(async (ctx) => {
            const headers = new Headers(ctx.headers);
            const cookies = (headers.get("cookie") ?? "").split(/;\s*/).filter(Boolean);
            for (const [name, header] of Object.entries(BRIDGED)) {
              const value = headers.get(header);
              if (!value) continue;
              const cookie = ctx.context.createAuthCookie(name).name;
              // Header values are the decoded cookie values; a cookie carries them encoded.
              if (!cookies.some((c) => c.startsWith(`${cookie}=`))) cookies.push(`${cookie}=${encodeURIComponent(value)}`);
            }
            headers.set("cookie", cookies.join("; "));
            return { context: { headers } };
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.headers?.get(TWO_FACTOR_HEADERS.cookieless) === "1",
          handler: createAuthMiddleware(async (ctx) => {
            const setCookie = ctx.context.responseHeaders?.get("set-cookie");
            if (!setCookie) return;
            const parsed = parseSetCookieHeader(setCookie);
            for (const [name, header] of Object.entries(BRIDGED_OUT)) {
              const cookie = parsed.get(ctx.context.createAuthCookie(name).name);
              if (!cookie) continue;
              ctx.setHeader(header, cookie["max-age"] === 0 ? "" : cookie.value);
            }
          }),
        },
      ],
    },
  };
}
