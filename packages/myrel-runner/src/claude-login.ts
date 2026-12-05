import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { CliAccount } from "@myrel/protocol";
import { addAccount, claudeAuthStatus, type ClaudeAccount } from "./accounts";
import { childEnv, loadConfig, type RunnerConfig, saveConfig } from "./config";

/** A browser sign-in may wait this long for the person before its Claude Code process is stopped. */
const LOGIN_TTL_MS = 10 * 60 * 1000;
const URL_TIMEOUT_MS = 20_000;
const CODE_TIMEOUT_MS = 45_000;

export type PendingClaudeLogin = {
  loginId: string;
  account: ClaudeAccount;
  authorizeUrl: string;
  child: ChildProcessWithoutNullStreams;
  done: Promise<number>;
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
};

/**
 * Starts Claude Code's own sign-in for a new account without saving the account yet. Only the OAuth
 * URL leaves the computer. Claude Code writes the resulting login to the account's own config folder.
 */
export async function startClaudeLogin(config: RunnerConfig, name: string, signal?: AbortSignal): Promise<PendingClaudeLogin> {
  if (signal?.aborted) throw new Error("The Claude Code sign-in was cancelled.");
  // Work on a copy until the login really finished: a half-signed-in account never reaches hello or a task.
  const draft: RunnerConfig = { ...config, claudeAccounts: [...(config.claudeAccounts ?? [])] };
  const account = await addAccount(draft, name);
  const child = spawn("claude", ["auth", "login"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: childEnv({ CLAUDE_CONFIG_DIR: account.dir }),
    shell: process.platform === "win32",
    windowsHide: true,
  });
  child.stdin.on("error", () => {});

  let resolveDone!: (code: number) => void;
  const done = new Promise<number>((resolve) => (resolveDone = resolve));
  const pending: PendingClaudeLogin = {
    loginId: randomUUID(),
    account,
    authorizeUrl: "",
    child,
    done,
    settled: false,
    timer: setTimeout(() => child.kill(), LOGIN_TTL_MS),
  };
  pending.timer.unref?.();

  let urlFound!: (url: string) => void;
  let urlFailed!: (err: Error) => void;
  const url = new Promise<string>((resolve, reject) => {
    urlFound = resolve;
    urlFailed = reject;
  });
  const urlTimer = setTimeout(() => {
    urlFailed(new Error("Claude Code did not show its sign-in link. Run `myrel-runner claude add` on the computer instead."));
    child.kill();
  }, URL_TIMEOUT_MS);
  let output = "";
  const read = (chunk: unknown) => {
    if (pending.authorizeUrl) return;
    // A terminal write can split the URL; keep only enough recent output to find it, never log it.
    output = `${output}${String(chunk)}`.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "").slice(-16_000);
    const match = output.match(/https:\/\/claude\.ai\/oauth\/authorize\?[^\s]+/);
    if (!match) return;
    try {
      const parsed = new URL(match[0]);
      if (parsed.protocol !== "https:" || parsed.hostname !== "claude.ai" || parsed.pathname !== "/oauth/authorize") return;
      pending.authorizeUrl = parsed.toString();
      clearTimeout(urlTimer);
      urlFound(pending.authorizeUrl);
    } catch {
      // Not a complete URL yet; the rest may arrive in the next chunk.
    }
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  child.once("error", () => {
    pending.settled = true;
    clearTimeout(pending.timer);
    clearTimeout(urlTimer);
    urlFailed(new Error("Claude Code could not start its sign-in. Check that `claude` is on this computer's PATH."));
    resolveDone(1);
  });
  child.once("close", (code) => {
    pending.settled = true;
    clearTimeout(pending.timer);
    clearTimeout(urlTimer);
    urlFailed(new Error("Claude Code ended the sign-in before showing its link. Run `myrel-runner claude add` on the computer instead."));
    resolveDone(code ?? 1);
  });

  const onAbort = () => {
    clearTimeout(pending.timer);
    clearTimeout(urlTimer);
    urlFailed(new Error("The Claude Code sign-in was cancelled."));
    child.kill();
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await url;
    return pending;
  } catch (err) {
    clearTimeout(pending.timer);
    child.kill();
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Gives the browser flow's code to Claude Code, verifies the login, then saves the account. */
export async function completeClaudeLogin(config: RunnerConfig, pending: PendingClaudeLogin, code: string): Promise<CliAccount> {
  if (pending.settled) {
    clearTimeout(pending.timer);
    throw new Error("This Claude Code sign-in has ended. Start it again.");
  }
  clearTimeout(pending.timer);
  const timeout = setTimeout(() => pending.child.kill(), CODE_TIMEOUT_MS);
  try {
    pending.child.stdin.end(`${code}\n`);
    const exit = await pending.done;
    if (exit !== 0) throw new Error("Claude Code did not accept that sign-in code. Start the sign-in again.");
    const status = await claudeAuthStatus(pending.account.dir);
    if (!status?.loggedIn) throw new Error("Claude Code did not finish signing in. Start the sign-in again.");
    // The person may have shared a folder or changed runner settings while Claude was waiting.
    // Merge into the latest saved config rather than writing the older snapshot over those changes.
    const latest = await loadConfig();
    const account = await addAccount(latest, pending.account.name, pending.account.dir);
    await saveConfig(latest);
    Object.assign(config, latest);
    return { id: account.id, name: account.name };
  } finally {
    clearTimeout(timeout);
    pending.child.kill();
  }
}

/** Stops an unfinished sign-in. Its new folder stays, as with the terminal command; no account is saved. */
export function cancelClaudeLogin(pending: PendingClaudeLogin): void {
  clearTimeout(pending.timer);
  pending.child.kill();
}
