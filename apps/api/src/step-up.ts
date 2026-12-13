import { createDb, schema } from "@myrel/db";
import { STEP_UP_SEC, StepUpInput, type StepUpRequired } from "@myrel/protocol";
import { and, eq, gt } from "drizzle-orm";
import type { Context } from "hono";
import { createAuth } from "./auth";
import type { AppEnv } from "./middleware";

/**
 * Proving it is still the person before a step that lets the computer run code (İsmail, 2026-12-13,
 * after the security review): raising a runner to full access and writing a Claude login's
 * settings.json. A signed-in session alone is not enough for these; the person enters their
 * authenticator code (or a recovery code) when two-step sign-in is on, else their password, and
 * that counts for this session for STEP_UP_SEC.
 */

/** Wrong codes in a row before codes are refused for a while, as the two-factor plugin counts them. */
const MAX_FAILURES = 10;
const LOCK_MS = 15 * 60 * 1000;

function grantKey(sessionId: string) {
  return `step-up:${sessionId}`;
}

/** Null when the session proved itself recently; else the 403 answer that asks the client to. */
export async function stepUpAnswer(c: Context<AppEnv>): Promise<Response | null> {
  const user = c.get("user");
  const db = createDb(c.env.DB);
  const [grant] = await db
    .select({ value: schema.verification.value })
    .from(schema.verification)
    .where(and(eq(schema.verification.identifier, grantKey(c.get("session").id)), gt(schema.verification.expiresAt, new Date())));
  if (grant?.value === user.id) return null;
  const [row] = await db.select({ on: schema.user.twoFactorEnabled }).from(schema.user).where(eq(schema.user.id, user.id));
  const body: StepUpRequired = { error: "step_up_required", method: row?.on ? "code" : "password" };
  return c.json(body, 403);
}

type Call<B> = (input: { body: B; headers: Headers }) => Promise<unknown>;
type TwoFactorApi = {
  verifyTOTP: Call<{ code: string }>;
  verifyBackupCode: Call<{ code: string; disableSession: boolean }>;
  verifyPassword: Call<{ password: string }>;
};

/** POST /api/account/step-up */
export async function stepUp(c: Context<AppEnv>): Promise<Response> {
  const input = StepUpInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
  const user = c.get("user");
  const db = createDb(c.env.DB);
  // twoFactorPlugins is typed as plain plugins, so its endpoints are named here.
  const api = createAuth(c.env).api as unknown as TwoFactorApi;
  const headers = c.req.raw.headers;
  const [me] = await db.select({ on: schema.user.twoFactorEnabled }).from(schema.user).where(eq(schema.user.id, user.id));

  if (me?.on) {
    if (!input.data.code) return c.json({ error: "invalid_input", code: "CODE_REQUIRED", message: "Enter the code from your authenticator app." }, 400);
    const [tf] = await db.select().from(schema.twoFactor).where(eq(schema.twoFactor.userId, user.id));
    if (!tf) return c.json({ error: "invalid_input", code: "CODE_REQUIRED" }, 400);
    if (tf.lockedUntil && tf.lockedUntil.getTime() > Date.now()) {
      return c.json({ error: "locked", code: "ACCOUNT_TEMPORARILY_LOCKED", message: "Too many wrong codes. Try again later." }, 429);
    }
    const code = input.data.code.trim();
    const ok = input.data.recovery
      ? await api.verifyBackupCode({ body: { code, disableSession: true }, headers }).then(
          () => true,
          () => false,
        )
      : await api.verifyTOTP({ body: { code }, headers }).then(
          () => true,
          () => false,
        );
    if (!ok) {
      const failures = tf.failedVerificationCount + 1;
      await db
        .update(schema.twoFactor)
        .set({ failedVerificationCount: failures, ...(failures >= MAX_FAILURES && { lockedUntil: new Date(Date.now() + LOCK_MS) }) })
        .where(eq(schema.twoFactor.id, tf.id));
      return c.json({ error: "invalid_code", code: "INVALID_CODE", message: "That code is not right." }, 401);
    }
    await db.update(schema.twoFactor).set({ failedVerificationCount: 0, lockedUntil: null }).where(eq(schema.twoFactor.id, tf.id));
  } else {
    if (!input.data.password) return c.json({ error: "invalid_input", code: "PASSWORD_REQUIRED", message: "Enter your password." }, 400);
    const ok = await api.verifyPassword({ body: { password: input.data.password }, headers }).then(
      () => true,
      () => false,
    );
    if (!ok) return c.json({ error: "invalid_password", code: "INVALID_PASSWORD", message: "That password is not right." }, 401);
  }

  const identifier = grantKey(c.get("session").id);
  await db.delete(schema.verification).where(eq(schema.verification.identifier, identifier));
  await db.insert(schema.verification).values({
    id: crypto.randomUUID(),
    identifier,
    value: user.id,
    expiresAt: new Date(Date.now() + STEP_UP_SEC * 1000),
  });
  return c.json({ ok: true });
}
