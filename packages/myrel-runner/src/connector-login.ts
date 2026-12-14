import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { type ConnectorLoginStart, type ConnectorSignIn, SIGN_IN_CODE, splitCommand } from "@myrel/protocol";
import { childEnv } from "./config";

/** A sign-in may wait this long for the person before its command is stopped. */
const LOGIN_TTL_MS = 10 * 60 * 1000;
const URL_TIMEOUT_MS = 30_000;
/** After the link, how long a prompt for the code may take to show. */
const PROMPT_GRACE_MS = 1500;
const FINISH_TIMEOUT_MS = 60_000;
const STATUS_TIMEOUT_MS = 30_000;

export type PendingConnectorLogin = ConnectorLoginStart & {
  signIn: ConnectorSignIn;
  child: ChildProcessWithoutNullStreams;
  /** The command's exit code once it ended. */
  done: Promise<number>;
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
};

/** The first sign-in with a link that is still waiting, or the CLI that turned out to be signed in already. */
export type LoginStarted = { pending: PendingConnectorLogin } | { signedIn: boolean | null };

const ANSI = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const URL_PATTERN = /https:\/\/[^\s"'<>`]+/;

function words(line: string): string[] {
  const argv = splitCommand(line);
  if (!argv?.length) throw new Error("This sign-in command is empty or leaves a quote open.");
  return argv;
}

function start(argv: string[], stdio: "pipe" | "ignore" = "pipe") {
  // The person set these commands on the connector and started this sign-in from Myrel themselves,
  // and the server only sends them to that person's own computer: running them is the feature, like
  // the connector's own command and a goal's check command. No shell except on Windows, where a
  // sign-in code can carry no shell characters (SignInCode).
  return spawn(argv[0]!, argv.slice(1), {
    stdio: stdio === "pipe" ? ["pipe", "pipe", "pipe"] : ["ignore", "ignore", "pipe"],
    env: childEnv(),
    cwd: homedir(),
    // npm puts .cmd shims on PATH on Windows, which only a shell starts.
    shell: process.platform === "win32",
    windowsHide: true,
  });
}

/** What a command that would not start or did not work said last, without links (they can carry codes). */
function lastLine(output: string): string {
  const line = output.replace(ANSI, "").split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
  return line.replace(/https?:\/\/\S+/g, "…").slice(0, 200);
}

function notFound(argv: string[]): Error {
  return new Error(`\`${argv[0]}\` was not found on this computer. Install it, or check the sign-in command.`);
}

/**
 * The short code a sign-in asks to compare on its page: Firebase's session ID, or a device code
 * such as ABCD-1234. Looked for outside links only.
 */
export function findUserCode(output: string): string | undefined {
  const text = output.replace(/https?:\/\/\S+/g, " ");
  const session = text.match(/session id:?\s+([A-Za-z0-9]{4,12})\b/i);
  if (session) return session[1];
  return text.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/)?.[1];
}

/** Whether the command asks for the page's code back on its input. */
function asksForCode(output: string): boolean {
  return /(enter|paste|type)\b[^\n]{0,60}\bcode/i.test(output.replace(/https?:\/\/\S+/g, " "));
}

/**
 * Starts a connector's sign-in command and waits for the link it prints. Only the link and a short
 * code to compare leave the computer; whatever the CLI signs in with stays where it keeps it.
 */
export async function startConnectorLogin(signIn: ConnectorSignIn, signal?: AbortSignal): Promise<LoginStarted> {
  if (signal?.aborted) throw new Error("The sign-in was cancelled.");
  const argv = words(signIn.login);
  const child = start(argv) as ChildProcessWithoutNullStreams;
  child.stdin.on("error", () => {});

  let resolveDone!: (code: number) => void;
  const done = new Promise<number>((resolve) => (resolveDone = resolve));
  let output = "";
  let url = "";
  let failed: Error | null = null;
  let exitCode: number | null = null;
  const timer = setTimeout(() => child.kill(), LOGIN_TTL_MS);
  timer.unref?.();

  let wake!: () => void;
  const changed = () => wake?.();
  child.stdout.on("data", (chunk) => {
    output = `${output}${String(chunk)}`.replace(ANSI, "").slice(-16_000);
    changed();
  });
  child.stderr.on("data", (chunk) => {
    output = `${output}${String(chunk)}`.replace(ANSI, "").slice(-16_000);
    changed();
  });
  child.once("error", (err: NodeJS.ErrnoException) => {
    failed = err.code === "ENOENT" ? notFound(argv) : new Error(`The sign-in command could not start: ${err.message}`);
    exitCode = 1;
    resolveDone(1);
    changed();
  });
  child.once("close", (code) => {
    exitCode ??= code ?? 1;
    resolveDone(exitCode);
    changed();
  });
  const onAbort = () => {
    failed = new Error("The sign-in was cancelled.");
    child.kill();
    changed();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const stop = (err: Error) => {
    clearTimeout(timer);
    child.kill();
    throw err;
  };
  try {
    const deadline = Date.now() + URL_TIMEOUT_MS;
    let urlAt = 0;
    for (;;) {
      if (failed) return stop(failed);
      if (!url) {
        const match = output.match(URL_PATTERN);
        if (match) {
          try {
            const parsed = new URL(match[0].replace(/[.,;:)\]]+$/, ""));
            // A link split across two writes is completed by the next one; wait for a line end.
            const end = output.indexOf(match[0]) + match[0].length;
            if (parsed.protocol === "https:" && (end < output.length || exitCode !== null)) {
              url = parsed.toString();
              urlAt = Date.now();
            }
          } catch {
            // Not a whole link yet.
          }
        }
      }
      if (url && (exitCode !== null || asksForCode(output) || Date.now() - urlAt >= PROMPT_GRACE_MS)) break;
      if (!url && exitCode !== null) {
        clearTimeout(timer);
        if (exitCode !== 0) throw new Error(`The sign-in command ended without a link (exit ${exitCode}). ${lastLine(output)}`.trim());
        // Nothing to open: the CLI was signed in already.
        return { signedIn: signIn.status ? await checkConnectorLogin(signIn) : true };
      }
      const left = (url ? urlAt + PROMPT_GRACE_MS : deadline) - Date.now();
      if (!url && left <= 0) return stop(new Error("The sign-in command did not show a link. Run it in a terminal on the computer instead."));
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.max(10, Math.min(left, 500)));
        wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
    }
    if (exitCode !== null && exitCode !== 0) return stop(new Error(`The sign-in command failed (exit ${exitCode}). ${lastLine(output)}`.trim()));
    if (exitCode !== null && !signIn.finish) {
      return stop(new Error("The sign-in command showed a link and ended. Give it a finish command that takes the code."));
    }
    const userCode = findUserCode(output);
    const pending: PendingConnectorLogin = {
      loginId: randomUUID(),
      url,
      ...(userCode && { userCode }),
      needsCode: Boolean(signIn.finish) || asksForCode(output),
      signIn,
      child,
      done,
      settled: exitCode !== null,
      timer,
    };
    void done.then(() => (pending.settled = true));
    return { pending };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Runs a command to its end and gives its exit code, with what it said last on failure. */
async function runToEnd(argv: string[], timeoutMs: number): Promise<{ code: number; last: string }> {
  const child = start(argv, "ignore");
  let err = "";
  child.stderr?.on("data", (chunk) => (err = `${err}${String(chunk)}`.slice(-4000)));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(e.code === "ENOENT" ? notFound(argv) : e);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, last: lastLine(err) });
    });
  });
}

/**
 * Finishes a waiting sign-in: the code goes to the finish command, or to the login command's
 * input, once and nowhere else. Then the status command (if any) says whether it worked.
 */
export async function finishConnectorLogin(pending: PendingConnectorLogin, code?: string): Promise<boolean | null> {
  clearTimeout(pending.timer);
  try {
    let exit: number;
    let last = "";
    if (pending.signIn.finish) {
      if (!code) throw new Error("Paste the code the sign-in page gave you.");
      const argv = words(pending.signIn.finish).map((w) => w.split(SIGN_IN_CODE).join(code));
      ({ code: exit, last } = await runToEnd(argv, FINISH_TIMEOUT_MS));
    } else {
      if (pending.settled) throw new Error("This sign-in has ended. Start it again.");
      if (code) pending.child.stdin.end(`${code}\n`);
      const timeout = setTimeout(() => pending.child.kill(), FINISH_TIMEOUT_MS);
      exit = await pending.done;
      clearTimeout(timeout);
    }
    const signedIn = pending.signIn.status ? await checkConnectorLogin(pending.signIn) : exit === 0;
    if (!signedIn && exit !== 0) throw new Error(`The sign-in did not finish (exit ${exit}). ${last} Start it again.`.replace(/\s+/g, " ").trim());
    return signedIn;
  } finally {
    pending.child.kill();
  }
}

/** Stops a waiting sign-in. */
export function cancelConnectorLogin(pending: PendingConnectorLogin): void {
  clearTimeout(pending.timer);
  pending.child.kill();
}

/** Whether the connector's CLI is signed in: its status command exits 0. Null without one. */
export async function checkConnectorLogin(signIn: ConnectorSignIn): Promise<boolean | null> {
  if (!signIn.status) return null;
  // Its output is never read: a status command may print the account or even a token.
  const { code } = await runToEnd(words(signIn.status), STATUS_TIMEOUT_MS);
  return code === 0;
}

/** How long a signed-in answer is trusted before a turn checks again; a signed-out one is checked every turn. */
const SIGNED_IN_FRESH_MS = 10 * 60 * 1000;
const signedInAt = new Map<string, number>();

/**
 * Notes for a turn's log about its commands whose CLI is not signed in on this computer (their
 * sign-in status command fails), with where to sign in. Runs beside the turn; never holds it up.
 */
export async function signInNotes(connectors: { transport: string; signInStatus?: string; title?: string; name: string }[]): Promise<string[]> {
  const checks = connectors.flatMap((c) => (c.transport === "stdio" && c.signInStatus ? [{ status: c.signInStatus, title: c.title || c.name }] : []));
  const notes = await Promise.all(
    checks.map(async ({ status, title }) => {
      const at = signedInAt.get(status);
      if (at && Date.now() - at < SIGNED_IN_FRESH_MS) return null;
      const signedIn = await checkConnectorLogin({ login: status, status }).catch(() => null);
      if (signedIn) signedInAt.set(status, Date.now());
      else signedInAt.delete(status);
      return signedIn === false
        ? `${title}: its CLI is not signed in on this computer, so its tools may not start. Sign in from the connector's settings in Myrel (Connectors), then ask again.`
        : null;
    }),
  );
  return notes.filter((n): n is string => n !== null);
}
