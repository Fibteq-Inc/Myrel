import { createDb, schema } from "@myrel/db";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "../crypto";
import { type GithubEnv, githubUser, userInstallationRepoIds, userInstallations } from "./app";
import { githubGrantStale, saveGithubAccount, syncUserInstallations } from "./store";

const { githubUserTokens } = schema;

/**
 * Keeping a person's GitHub sign-in current without asking them again. GitHub App sign-ins hand out
 * an 8-hour access token and a 6-month refresh token. Myrel keeps only the refresh token, sealed,
 * and only to read again which installations and repositories the person reaches once their last
 * reading is too old (GITHUB_GRANT_TTL_MS); the access token it gets is used for that and dropped.
 * Decided by İsmail on 2026-12-04 ("Refresh token sakla").
 */

export type GrantEnv = GithubEnv & { DB: D1Database; BETTER_AUTH_SECRET: string; KEY_ENCRYPTION_SECRET?: string };

/** What GitHub's token endpoint answers (with HTTP 200 for errors too). */
export type GithubTokenAnswer = {
  access_token?: string;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
};

/** How long one renewal may hold the lease. */
const LEASE_MS = 30_000;

const boundTo = (userId: string) => `github-user:${userId}`;

/** Keeps the refresh token of a GitHub sign-in, sealed. GitHub sends none when the app's user tokens do not expire. */
export async function saveGithubRefresh(env: GrantEnv, userId: string, answer: GithubTokenAnswer, now = Date.now()): Promise<void> {
  const db = createDb(env.DB);
  if (!answer.refresh_token) {
    await db.delete(githubUserTokens).where(eq(githubUserTokens.userId, userId));
    return;
  }
  const values = {
    secret: await encryptSecret(env, answer.refresh_token, boundTo(userId)),
    expiresAt: typeof answer.refresh_token_expires_in === "number" ? new Date(now + answer.refresh_token_expires_in * 1000) : null,
    renewingUntil: null,
    updatedAt: new Date(now),
  };
  await db.insert(githubUserTokens).values({ userId, ...values }).onConflictDoUpdate({ target: githubUserTokens.userId, set: values });
}

/**
 * Whether what GitHub reported at the person's last sign-in can be gone by: it is recent, or Myrel
 * just read it again with their refresh token. False when they have to sign in to GitHub again
 * (no refresh token, it expired, or GitHub refused it).
 */
export async function freshGithubGrant(env: GrantEnv, userId: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!(await githubGrantStale(env.DB, userId))) return true;
  const db = createDb(env.DB);
  const giveUp = Date.now() + LEASE_MS + 5_000;
  for (;;) {
    const [row] = await db.select().from(githubUserTokens).where(eq(githubUserTokens.userId, userId));
    if (!row || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) return false;
    // GitHub honours a refresh token once: only one caller renews, the others wait for its result.
    const now = Date.now();
    const [held] = await db
      .update(githubUserTokens)
      .set({ renewingUntil: new Date(now + LEASE_MS) })
      .where(
        and(
          eq(githubUserTokens.userId, userId),
          eq(githubUserTokens.secret, row.secret),
          or(isNull(githubUserTokens.renewingUntil), lt(githubUserTokens.renewingUntil, new Date(now))),
        ),
      )
      .returning({ userId: githubUserTokens.userId });
    if (held) return renewGrant(env, userId, row.secret, fetcher);
    if (Date.now() > giveUp) return false;
    await new Promise((r) => setTimeout(r, 500));
    if (!(await githubGrantStale(env.DB, userId))) return true;
  }
}

async function renewGrant(env: GrantEnv, userId: string, sealed: string, fetcher: typeof fetch): Promise<boolean> {
  const db = createDb(env.DB);
  const release = () => db.update(githubUserTokens).set({ renewingUntil: null }).where(eq(githubUserTokens.userId, userId));
  let refreshToken: string;
  try {
    refreshToken = await decryptSecret(env, sealed, boundTo(userId));
  } catch {
    await db.delete(githubUserTokens).where(eq(githubUserTokens.userId, userId));
    return false;
  }
  let answer: GithubTokenAnswer;
  try {
    const res = await fetcher("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": "myrel" },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    answer = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as GithubTokenAnswer;
    // GitHub not answering is not a refusal: the next call tries again.
    if (res.status >= 500) {
      await release();
      return false;
    }
  } catch {
    await release();
    return false;
  }
  if (!answer.access_token) {
    // bad_refresh_token and the like: this sign-in is over, the person signs in again.
    await db.delete(githubUserTokens).where(and(eq(githubUserTokens.userId, userId), eq(githubUserTokens.secret, sealed)));
    return false;
  }
  await saveGithubRefresh(env, userId, answer);
  try {
    await readGrant(env, userId, answer.access_token);
    return true;
  } catch (err) {
    console.warn("reading GitHub installations with a renewed sign-in failed", err);
    return false;
  }
}

/** Reads, with a person's GitHub access token, which installations and repositories they reach, and who they are. */
export async function readGrant(env: GrantEnv, userId: string, token: string): Promise<void> {
  const installs = await userInstallations(token);
  // An installation can cover repositories this person may not see: keep the ones they can.
  const repos = new Map(await Promise.all(installs.map(async (i) => [i.id, await userInstallationRepoIds(token, i.id)] as const)));
  await syncUserInstallations(env.DB, userId, installs, repos);
  // Only credits and assigns pull requests, so it never fails the reading.
  await githubUser(token)
    .then((account) => saveGithubAccount(env.DB, userId, account))
    .catch((err) => console.warn("reading the GitHub account failed", err));
}
