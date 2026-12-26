import { watchFile, unwatchFile } from "node:fs";
import { hostname, platform } from "node:os";
import {
  type CliId,
  type CliLimits,
  PairRunnerResult,
  RUNNER_PROTOCOL_VERSION,
  type RunnerCli,
  type RunnerToServer,
  ServerToRunner,
} from "@myrel/protocol";
import { helloAccounts, limitsKey } from "./accounts";
import { cancelClaudeLogin, completeClaudeLogin, type PendingClaudeLogin, startClaudeLogin } from "./claude-login";
import { cancelConnectorLogin, checkConnectorLogin, finishConnectorLogin, type PendingConnectorLogin, startConnectorLogin } from "./connector-login";
import { listClaudeSessions } from "./claude-sessions";
import { ClaudeSettings } from "./claude-settings";
import { CliUpdater } from "./cli-update";
import { ADAPTERS, cliVersion, detectClis } from "./clis";
import { detectBrowser } from "./browser";
import { sandboxProblem, sandboxState } from "./sandbox";
import { configPath, loadConfig, type RunnerConfig, saveConfig, SessionStore, shareFolder, unshareFolder } from "./config";
import { readProjectFile } from "./files";
import { createDir, listDirs, shareableFolder } from "./folders";
import { loadLimits, readCodexLimits, saveLimits } from "./limits";
import { saveInterrupted, takeInterrupted, writeRunning } from "./restart";
import { forgetKey, listKeys, makeKey, runSsh, scanHostKeys, testSsh } from "./ssh";
import { applySettings, assertRemote, settingsOf, updateMode } from "./self-update";
import { relaunchService, upgradeService } from "./service";
import { StatsSampler } from "./stats";
import { sharedFolder, TaskRunner } from "./tasks";
import { CONFIRM_MS, Updater } from "./updater";
import { findThreadWorktree, pruneWorktrees } from "./worktrees";
import { restoreCheckpoint } from "./checkpoints";
import { cleanGoalChecks, type GoalCheckOutcome, runGoalCheck } from "./goal-check";

export const RUNNER_VERSION = "0.52.0";

/** How often a background runner with auto-update on looks for a newer version. */
const AUTO_UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;

/** Trades a pairing code from the web app for a runner token, and saves it. */
export async function pair(input: { server: string; code: string; name?: string }): Promise<RunnerConfig> {
  let server = input.server;
  while (server.endsWith("/")) server = server.slice(0, -1);
  const res = await fetch(`${server}/api/runner/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: input.code, name: input.name || hostname(), hostname: hostname(), platform: platform() }),
  });
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  if (!res.ok) throw new Error(body?.message ?? `Pairing failed (${res.status})`);
  const paired = PairRunnerResult.parse(body);
  const config = await loadConfig();
  Object.assign(config, { server, runnerId: paired.runner.id, token: paired.token });
  await saveConfig(config);
  return config;
}

/**
 * Shares a folder Myrel asked for and returns its real path, or undefined when it was shared already.
 * Sharing gives projects a folder, so like the settings it is refused when the person turned changes
 * from Myrel off on this computer (stopping to share stays allowed); folders holding keys or sign-ins,
 * other Claude Code logins' folders among them, are refused too (shareableFolder).
 */
export async function shareFromMyrel(config: RunnerConfig, folder: string): Promise<string | undefined> {
  assertRemote(config);
  const path = await shareableFolder(folder, (config.claudeAccounts ?? []).map((a) => a.dir));
  return shareFolder(config, path) ? path : undefined;
}

/**
 * Asks the server whether this computer's pairing is still valid. "unknown"
 * when the server cannot be reached or is too old to say.
 */
export async function checkPairing(config: Pick<RunnerConfig, "server" | "token">): Promise<"ok" | "invalid" | "unknown"> {
  if (!config.server || !config.token) return "invalid";
  try {
    const res = await fetch(`${config.server}/api/runner/me`, {
      headers: { authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return "ok";
    return res.status === 401 ? "invalid" : "unknown";
  } catch {
    return "unknown";
  }
}

const UNPAIRED =
  "This computer is not paired with Myrel any more (it was removed, or paired again elsewhere). Get a new code in Myrel > Devices and run `myrel-runner pair <code> --server <url>`.";

/** How long a task's result is sent again after each reconnect. */
const RESEND_RESULTS_MS = 15 * 60 * 1000;

/** Why the runner stopped. "restart": to run another version; the caller exits with RESTART_EXIT_CODE. */
export type StopReason = "stopped" | "revoked" | "replaced" | "refused" | "restart";

export type RunnerHandle = { stop(): void; done: Promise<StopReason> };

/** A failed exit, so launchd and systemd start the background runner again (now the new copy). */
export const RESTART_EXIT_CODE = 75;

/** Machine-readable state changes, for apps that embed or supervise the runner. */
export type RunnerStatus =
  | { state: "connecting" }
  | { state: "online"; name: string }
  | { state: "offline"; reason: string; retryInMs: number }
  | { state: "stopped"; reason: StopReason }
  | { state: "task"; taskId: string; event: "started" | "done"; ok?: boolean };

export type StartOptions = {
  log?: (line: string) => void;
  onStatus?: (status: RunnerStatus) => void;
  /** Called when the server says this runner no longer exists. */
  onRevoked?: () => void;
};

/** How often the runner looks for CLIs again. */
const REDETECT_EVERY_MS = 5 * 60 * 1000;

/** Whether two lists name the same CLIs at the same versions. */
export function sameClis(a: RunnerCli[], b: RunnerCli[]): boolean {
  return a.length === b.length && a.every((c) => b.some((d) => d.id === c.id && d.version === c.version));
}

/**
 * Keeps an outbound WebSocket to the server open (reconnecting with backoff),
 * announces the shared folders and installed CLIs, and runs tasks. Embeddable:
 * the desktop app can call this instead of spawning the CLI.
 */
export async function startRunner(opts: StartOptions = {}): Promise<RunnerHandle> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const status = opts.onStatus ?? (() => {});
  let config = await loadConfig();
  if (!config.server || !config.token) throw new Error("This computer is not paired yet. Run `myrel-runner pair <code> --server <url>` first.");

  const clis = await detectClis();
  // Whether a visual check's browser can start here, said once at start (installing the libraries needs a restart anyway).
  const browser = await detectBrowser().catch(() => undefined);
  // The last limits each CLI reported; hello carries them with the CLI's version.
  const limits = await loadLimits();
  const setLimits = (cli: CliId, next: CliLimits | undefined, account?: string) => {
    const key = limitsKey(cli, account);
    const prev = limits[key];
    if (!next || (prev && prev.at >= next.at)) return;
    limits[key] = next;
    void saveLimits(limits).catch(() => {});
    if (JSON.stringify({ ...prev, at: "" }) !== JSON.stringify({ ...next, at: "" })) hello();
  };
  // Codex writes its limits whenever the person uses it, in Myrel or not; looked at now and then.
  const readCodex = () => {
    if (clis.some((c) => c.id === "codex")) void readCodexLimits().then((l) => setLimits("codex", l), () => {});
  };
  const sessions = new SessionStore();
  const tasks = new TaskRunner({ config: () => config, sessions, log, onLimits: setLimits, onChange: writeRunning, version: RUNNER_VERSION });
  const claudeSettings = new ClaudeSettings();
  const claudeLoginAbort = new AbortController();
  let pendingClaudeLogin: PendingClaudeLogin | undefined;
  let claudeLoginStarting = false;
  const connectorLoginAbort = new AbortController();
  let pendingConnectorLogin: PendingConnectorLogin | undefined;
  let connectorLoginStarting = false;
  // What the previous runner was doing when it stopped (an update, a restart): the server continues it.
  const interrupted = takeInterrupted();
  if (interrupted.length) log(`${interrupted.length} task(s) stopped when the runner restarted; Myrel continues them.`);
  writeRunning([]);
  let stopReason: StopReason = "stopped";
  let socket: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let finish!: (reason: StopReason) => void;
  const done = new Promise<StopReason>((r) => (finish = r));
  const updates = updateMode();
  if (updates === "service") void upgradeService().catch(() => {});
  const updater = new Updater({
    version: RUNNER_VERSION,
    running: () => tasks.runningIds(),
    report: (update) => send({ type: "update.status", update }),
    log,
    restart: () => {
      // Windows starts the new copy itself; launchd and systemd do once this process exits.
      void relaunchService()
        .catch(() => {})
        .finally(() => {
          stopReason = "restart";
          stop();
        });
    },
  });
  // A CLI updated with its own command when its owner asks in Devices; its new tasks wait meanwhile.
  const cliUpdater = new CliUpdater({
    command: (cli) => {
      const adapter = ADAPTERS[cli];
      if (!adapter.update || !clis.some((c) => c.id === cli)) return undefined;
      return { bin: adapter.bin, args: adapter.update, ...(adapter.updateRefused && { refused: adapter.updateRefused }) };
    },
    version: (cli) => cliVersion(ADAPTERS[cli].bin),
    running: (cli) => tasks.runningWith(cli),
    report: (cli, update) => send({ type: "cli.update.status", cli, update }),
    done: () => redetect(),
    log,
  });
  /** Tasks that wait for their CLI's update before they start: hello lists them as running, so the server keeps them. */
  const held = new Set<string>();
  // A new version that has not connected yet goes back to the previous one if it never does.
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;
  if (await updater.init()) {
    confirmTimer = setTimeout(() => {
      void checkPairing(config).then((pairing) => {
        // Offline or unpaired is not this version's fault: the previous one would not connect either.
        if (pairing === "ok" && updater.confirming) void updater.rollback("it did not connect within 2 minutes");
      });
    }, CONFIRM_MS);
    confirmTimer.unref?.();
  }

  // Results of recent tasks, sent again first thing after reconnecting: a result sent just as the
  // connection dropped (a new version of Myrel being deployed) may never have arrived. The server
  // ignores results of tasks it already finished.
  const results = new Map<string, { frame: RunnerToServer; at: number }>();
  const send = (frame: RunnerToServer) => {
    if (frame.type === "task.done") {
      status({ state: "task", taskId: frame.taskId, event: "done", ok: frame.ok });
      results.set(frame.taskId, { frame, at: Date.now() });
    }
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  };
  const resendResults = () => {
    for (const [taskId, { frame, at }] of results) {
      if (Date.now() - at > RESEND_RESULTS_MS) results.delete(taskId);
      else send(frame);
    }
  };
  // How busy the computer is, for the Devices page: measured with each ping while it is wanted.
  const sampler = new StatsSampler(() => tasks.runningIds().length);
  const statsOn = () => config.stats !== false;
  if (statsOn()) await sampler.sample().catch(() => {});
  const hello = () =>
    send({
      type: "hello",
      protocol: RUNNER_PROTOCOL_VERSION,
      version: RUNNER_VERSION,
      hostname: hostname(),
      platform: platform(),
      folders: config.folders,
      clis: clis.map((c) => ({
        ...c,
        ...(limits[c.id] && { limits: limits[c.id] }),
        ...helloAccounts(config, c.id, limits),
        ...(cliUpdater.updatable(c.id) && { updatable: true }),
        ...(cliUpdater.state(c.id) && { update: cliUpdater.state(c.id) }),
      })),
      features: [
        "folders",
        "cancel",
        "agent",
        "agent-clis",
        "connectors",
        "skills",
        "project-folders",
        "files",
        "settings",
        "models",
        "git-token",
        "git-tokens",
        "steer",
        "steer-claude",
        "ssh",
        "cli-accounts",
        "shared-folder",
        "coordinator",
        "mkdir",
        "claude-manage",
        "goal-check",
        "cli-update",
        "checkpoints",
        "permission-rules",
        "connector-login",
        "cli-sessions",
        ...(updates === "service" ? (["update"] as const) : []),
        ...(statsOn() ? (["stats"] as const) : []),
      ],
      settings: settingsOf(config),
      updates,
      ...(updater.state() && { update: updater.state() }),
      ...(browser && { browser }),
      running: [...tasks.runningIds(), ...held],
      interrupted,
      ...(statsOn() && sampler.latest && { stats: sampler.latest }),
    });
  tasks.setSender(send);

  // `myrel-runner share` in another terminal shows up in the web app without a restart.
  const onConfigChange = async () => {
    config = await loadConfig().catch(() => config);
    hello();
  };
  watchFile(configPath(), { interval: 2000 }, onConfigChange);

  const ping = setInterval(() => {
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (!statsOn()) return send({ type: "ping" });
    void sampler.sample().then(
      (stats) => send({ type: "ping", stats }),
      () => send({ type: "ping" }),
    );
  }, 25_000);
  // Asking each CLI for its models can take a while (some go online), so hello goes first without them.
  const readModels = () =>
    void Promise.all(
      clis.map(async (c) => {
        const models = await ADAPTERS[c.id].models?.().catch(() => undefined);
        const changed = JSON.stringify(models) !== JSON.stringify(c.models);
        if (models) c.models = models;
        return changed && !!models;
      }),
    ).then((changed) => changed.some(Boolean) && hello());
  readModels();
  readCodex();
  // A CLI installed (or put on PATH) while the runner runs shows up without a restart.
  const redetect = () =>
    detectClis().then((next) => {
      if (sameClis(clis, next)) return;
      const before = new Map(clis.map((c) => [c.id, c]));
      clis.splice(0, clis.length, ...next.map((c) => (before.get(c.id)?.version === c.version ? before.get(c.id)! : c)));
      log(`CLIs found: ${clis.map((c) => c.id).join(", ") || "none"}`);
      hello();
      readModels();
      readCodex();
    }, () => {});
  const codexLimits = setInterval(readCodex, 10 * 60 * 1000);
  const modelLists = setInterval(readModels, 6 * 60 * 60 * 1000);
  const cliLooks = setInterval(redetect, REDETECT_EVERY_MS);
  codexLimits.unref?.();
  cliLooks.unref?.();
  // Removes the worktrees of threads whose work is merged (see pruneWorktrees).
  const prune = () =>
    void pruneWorktrees((w) => tasks.inUse(w))
      .then((removed) => removed.forEach((w) => log(`Removed the finished worktree ${w.path} (${w.branch})`)))
      .catch(() => {});
  prune();
  // Worktrees of goal checks the runner stopped in the middle of; none runs yet.
  void cleanGoalChecks();
  const pruning = setInterval(prune, 6 * 60 * 60 * 1000);
  pruning.unref?.();
  // Auto-update (background runner only): a while after starting, then every few hours.
  const autoUpdate = () => {
    if (updates === "service" && config.autoUpdate) void updater.checkNewest().catch(() => {});
  };
  const firstCheck = setTimeout(autoUpdate, 10 * 60 * 1000);
  firstCheck.unref?.();
  const autoUpdating = setInterval(autoUpdate, AUTO_UPDATE_EVERY_MS);
  autoUpdating.unref?.();
  const stop = () => {
    stopped = true;
    clearInterval(ping);
    clearInterval(pruning);
    clearInterval(codexLimits);
    clearInterval(modelLists);
    clearInterval(cliLooks);
    clearInterval(autoUpdating);
    cliUpdater.stop();
    clearTimeout(firstCheck);
    clearTimeout(confirmTimer);
    claudeLoginAbort.abort();
    if (pendingClaudeLogin) cancelClaudeLogin(pendingClaudeLogin);
    connectorLoginAbort.abort();
    if (pendingConnectorLogin) cancelConnectorLogin(pendingConnectorLogin);
    unwatchFile(configPath(), onConfigChange);
    saveInterrupted(tasks.stopAll());
    socket?.close(1000);
    status({ state: "stopped", reason: stopReason });
    finish(stopReason);
  };

  // Folder requests from the web app: browse folders, share or stop sharing one.
  const answer = async (frame: Extract<ServerToRunner, { requestId: string }>) => {
    const { requestId } = frame;
    if (frame.type === "dirs.list") return send({ type: "dirs", requestId, ...(await listDirs(frame.path)) });
    if (frame.type === "dir.create") {
      const listing = await createDir(frame.path, frame.name);
      log(`Made the folder ${listing.path} (from Myrel)`);
      return send({ type: "dirs", requestId, ...listing });
    }
    if (frame.type === "task.steer") return send({ type: "task.steered", requestId, taken: await tasks.steer(frame.taskId, frame.text) });
    if (frame.type === "file.read") return send({ type: "file", requestId, ...(await readProjectFile(config, frame)) });
    if (frame.type === "sessions.list") {
      const folder = await sharedFolder(config, frame.folder);
      if (!folder) throw new Error(`The folder ${frame.folder} is not shared on this computer.`);
      return send({ type: "sessions", requestId, sessions: await listClaudeSessions(folder, sessions) });
    }
    if (frame.type === "ssh.keygen") {
      const key = await makeKey({ projectId: frame.projectId, alias: frame.alias }, frame.comment, frame.existing);
      log(`${frame.existing ? "Using" : "Made"} an SSH key for ${frame.alias} (${key.fingerprint}, from Myrel)`);
      return send({ type: "ssh.key", requestId, ...key });
    }
    if (frame.type === "ssh.keys") return send({ type: "ssh.keylist", requestId, keys: await listKeys() });
    if (frame.type === "ssh.hostkeys") return send({ type: "ssh.hostkeylist", requestId, keys: await scanHostKeys(frame.host, frame.port) });
    if (frame.type === "ssh.test") return send({ type: "ssh.result", requestId, ...(await testSsh(frame.target)) });
    if (frame.type === "ssh.run") {
      log(`SSH ${frame.target.alias}: ${frame.command.split("\n")[0]!.slice(0, 80)}`);
      return send({ type: "ssh.result", requestId, ...(await runSsh(frame.target, frame.command)) });
    }
    if (frame.type === "ssh.forget") {
      await forgetKey({ projectId: frame.projectId, alias: frame.alias });
      log(`Forgot the SSH key for ${frame.alias} (from Myrel)`);
      return send({ type: "ssh.result", requestId, exitCode: 0, stdout: "", stderr: "", truncated: false, ms: 0 });
    }
    if (frame.type === "runner.update") {
      if (updates !== "service") {
        throw new Error(
          updates === "app"
            ? "This runner came with the Myrel desktop app; it updates with the app."
            : "This runner was started in a terminal, so it cannot restart itself. Start it again with `npx myrel-runner@latest start`.",
        );
      }
      log(`Updating to myrel-runner ${frame.version} (from Myrel)${frame.now ? "" : " once the running tasks finish"}`);
      return send({ type: "update.accepted", requestId, update: updater.request(frame.version, frame.now) });
    }
    if (frame.type === "connector.login.cancel") {
      if (pendingConnectorLogin?.loginId === frame.loginId) {
        cancelConnectorLogin(pendingConnectorLogin);
        pendingConnectorLogin = undefined;
      }
      return send({ type: "connector.login.cancelled", requestId, loginId: frame.loginId });
    }
    if (frame.type === "connector.login.start" || frame.type === "connector.login.finish" || frame.type === "connector.login.check") {
      // Runs a command outside any task, like adding a Claude Code login: only while Myrel may manage this computer.
      assertRemote(await loadConfig());
      if (frame.type === "connector.login.check") {
        return send({ type: "connector.login.status", requestId, signedIn: await checkConnectorLogin(frame.signIn) });
      }
      if (frame.type === "connector.login.finish") {
        const pending = pendingConnectorLogin;
        if (!pending || pending.loginId !== frame.loginId) throw new Error("This sign-in is no longer waiting. Start it again.");
        try {
          const signedIn = await finishConnectorLogin(pending, frame.code);
          log(`Signed in with ${frame.code ? "a code" : "the browser"}: ${pending.signIn.login.split(" ")[0]} (from Myrel)`);
          return send({ type: "connector.login.status", requestId, signedIn });
        } finally {
          if (pendingConnectorLogin === pending) pendingConnectorLogin = undefined;
        }
      }
      if (connectorLoginStarting) throw new Error("Another sign-in is starting. Try again in a moment.");
      // A new start replaces a sign-in nobody finished: only one waits at a time.
      if (pendingConnectorLogin) cancelConnectorLogin(pendingConnectorLogin);
      pendingConnectorLogin = undefined;
      connectorLoginStarting = true;
      try {
        const started = await startConnectorLogin(frame.signIn, connectorLoginAbort.signal);
        if ("signedIn" in started) return send({ type: "connector.login.status", requestId, signedIn: started.signedIn });
        if (stopped) {
          cancelConnectorLogin(started.pending);
          throw new Error("The runner stopped before the sign-in started.");
        }
        pendingConnectorLogin = started.pending;
        const { loginId, url, userCode, needsCode } = started.pending;
        log(`Started a sign-in for ${frame.signIn.login.split(" ")[0]} (from Myrel)`);
        return send({ type: "connector.login", requestId, loginId, url, ...(userCode && { userCode }), needsCode });
      } finally {
        connectorLoginStarting = false;
      }
    }
    if (frame.type === "claude.cancel") {
      if (pendingClaudeLogin?.loginId === frame.loginId) {
        cancelClaudeLogin(pendingClaudeLogin);
        pendingClaudeLogin = undefined;
      }
      return send({ type: "claude.cancelled", requestId, loginId: frame.loginId });
    }
    if (frame.type === "claude.add" || frame.type === "claude.login" || frame.type === "claude.settings.read" || frame.type === "claude.settings.write") {
      config = await loadConfig();
      assertRemote(config);
      if (frame.type === "claude.add") {
        if (pendingClaudeLogin?.settled) pendingClaudeLogin = undefined;
        if (pendingClaudeLogin || claudeLoginStarting) throw new Error("Another Claude Code sign-in is already waiting. Finish or cancel it first.");
        claudeLoginStarting = true;
        try {
          const pending = await startClaudeLogin(config, frame.name, claudeLoginAbort.signal);
          if (stopped) {
            cancelClaudeLogin(pending);
            throw new Error("The runner stopped before the sign-in started.");
          }
          pendingClaudeLogin = pending;
          return send({
            type: "claude.login",
            requestId,
            loginId: pending.loginId,
            account: { id: pending.account.id, name: pending.account.name },
            authorizeUrl: pending.authorizeUrl,
          });
        } finally {
          claudeLoginStarting = false;
        }
      }
      if (frame.type === "claude.login") {
        const pending = pendingClaudeLogin;
        if (!pending || pending.loginId !== frame.loginId) throw new Error("This Claude Code sign-in is no longer waiting. Start it again.");
        try {
          const account = await completeClaudeLogin(config, pending, frame.code);
          config = await loadConfig();
          log(`Added the Claude Code account "${account.name}" (from Myrel)`);
          hello();
          return send({ type: "claude.account", requestId, account });
        } finally {
          if (pendingClaudeLogin === pending) pendingClaudeLogin = undefined;
        }
      }
      const file = frame.type === "claude.settings.read"
        ? await claudeSettings.read(config, frame.account)
        : await claudeSettings.write(config, frame);
      return send({ type: "claude.settings", requestId, ...file });
    }
    if (frame.type === "cli.update") {
      assertRemote(await loadConfig());
      const cli = clis.find((c) => c.id === frame.cli);
      if (!cli) throw new Error(`${ADAPTERS[frame.cli].bin} is not installed on this computer.`);
      return send({ type: "cli.update.accepted", requestId, cli: frame.cli, update: cliUpdater.request(frame.cli, cli.version) });
    }
    // A standing goal's check command, approved by this computer's owner on a card in Myrel. It may run
    // for minutes, so its answer comes as its own frame; every way out answers, so Myrel never waits on it.
    // Only read access refuses it: under edit and auto the approval card is the asking (İsmail, 2026-12-07),
    // and the card says it runs unprotected at every check.
    if (frame.type === "goal.check") {
      const { requestId, checkId } = frame;
      const answerCheck = (outcome: GoalCheckOutcome & { reason?: "read-only" }) => send({ type: "goal.check", requestId, checkId, ...outcome });
      const current = await loadConfig();
      if (current.access === "read") {
        return answerCheck({ ran: false, passed: false, code: null, output: "This computer gives Myrel read-only access, so it runs no commands.", base: "", branches: 0, reason: "read-only" });
      }
      const folder = await sharedFolder(current, frame.folder);
      if (!folder) {
        return answerCheck({ ran: false, passed: false, code: null, output: `The folder ${frame.folder} is not shared on this computer.`, base: "", branches: 0 });
      }
      log(`Running a goal's check command in ${folder}: ${frame.command}`);
      const outcome = await runGoalCheck({ checkId, folder, branches: frame.branches, command: frame.command, timeoutSec: frame.timeoutSec }).catch(
        (err: unknown): GoalCheckOutcome => ({ ran: false, passed: false, code: null, output: errorText(err), base: "", branches: 0 }),
      );
      log(outcome.ran ? `${outcome.passed ? "✓" : "✗"} The goal's check ${outcome.passed ? "passed" : `failed (exit ${outcome.code ?? "none"})`}` : `✗ The goal's check could not run: ${outcome.output.slice(0, 200)}`);
      return answerCheck(outcome);
    }
    // The person whose computer this is asked, on a confirmation in Myrel, to put a thread's files back.
    if (frame.type === "checkpoint.restore") {
      const current = await loadConfig();
      if (current.access === "read") throw new Error("This computer gives Myrel read-only access, so Myrel changes no files on it.");
      const folder = await sharedFolder(current, frame.folder);
      if (!folder) throw new Error(`The folder ${frame.folder} is not shared on this computer.`);
      const worktree = await findThreadWorktree(folder, frame.threadId);
      if (!worktree) throw new Error("This thread's worktree is no longer on this computer.");
      if (tasks.inUse(worktree)) throw new Error("The thread is working in it right now. Try again once its turn ends.");
      const restored = await restoreCheckpoint(worktree.path, frame.threadId, frame.commit);
      log(`Put ${restored.files} file(s) in ${worktree.path} back to a checkpoint (from Myrel)`);
      return send({ type: "checkpoint.restored", requestId, files: restored.files, undo: restored.undo });
    }
    config = await loadConfig();
    if (frame.type === "settings.set") {
      applySettings(config, frame.settings);
      await saveConfig(config);
      log(`Settings changed from Myrel: ${Object.entries(frame.settings).map(([k, v]) => `${k} ${v}`).join(", ")}`);
      return send({ type: "settings", requestId, settings: settingsOf(config) });
    }
    if (frame.type === "folder.share") {
      const path = await shareFromMyrel(config, frame.path);
      if (path) log(`Shared ${path} (from Myrel)`);
    } else if (unshareFolder(config, frame.path)) {
      log(`Stopped sharing ${frame.path} (from Myrel)`);
    }
    await saveConfig(config);
    send({ type: "folders", requestId, folders: config.folders });
  };

  const connect = () => {
    if (stopped) return;
    const url = `${config.server!.replace(/^http/, "ws")}/api/runner/connect`;
    status({ state: "connecting" });
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${config.token}` } } as never);
    socket = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      attempt = 0;
      // Before hello: the server fails any task that hello does not list as running.
      resendResults();
      hello();
    };
    ws.onmessage = (e) => {
      const raw: unknown = JSON.parse(String(e.data));
      const parsed = ServerToRunner.safeParse(raw);
      if (!parsed.success) {
        // A task this runner cannot read still gets an answer, rather than waiting for output forever.
        const task = raw as { type?: unknown; taskId?: unknown };
        if (task?.type === "task.start" && typeof task.taskId === "string") {
          const issue = parsed.error.issues[0];
          const what = `${issue?.path.join(".") || "frame"}: ${issue?.message ?? "invalid"}`;
          log(`✗ could not read task ${task.taskId} (${what})`);
          send({ type: "task.done", taskId: task.taskId, ok: false, result: `myrel-runner ${RUNNER_VERSION} could not read this task (${what}). Update myrel-runner.` });
        }
        return;
      }
      const frame = parsed.data;
      if (frame.type === "welcome") {
        log(`● Connected to ${config.server} as "${frame.name}"`);
        status({ state: "online", name: frame.name });
        void updater.confirmed();
      }
      if (frame.type === "task.start") {
        status({ state: "task", taskId: frame.taskId, event: "started" });
        const task = frame;
        held.add(task.taskId);
        void cliUpdater
          .ready(task.cli)
          .then(() => {
            held.delete(task.taskId);
            return tasks.start(task);
          })
          .catch(() => held.delete(task.taskId));
      }
      if (frame.type === "task.cancel") tasks.cancel(frame.taskId);
      if (frame.type === "task.github") tasks.renewGithub(frame.taskId, frame.github);
      if ("requestId" in frame) {
        void answer(frame).catch((err: unknown) =>
          send({ type: "request.failed", requestId: frame.requestId, message: errorText(err) }),
        );
      }
    };
    let down = false;
    const onDown = async (e: { code: number; reason: string }) => {
      if (down || socket !== ws || stopped) return;
      down = true;
      // A refused upgrade looks like any network error; ask whether the token is the reason.
      if (!opened && (await checkPairing(config)) === "invalid") {
        log(UNPAIRED);
        opts.onRevoked?.();
        stopReason = "revoked";
        return stop();
      }
      if (e.code === 4401) {
        log("This computer was removed from Myrel. Pair it again with `myrel-runner pair`.");
        opts.onRevoked?.();
        stopReason = "revoked";
        return stop();
      }
      if (e.code === 4000) {
        log("myrel-runner was started somewhere else with this computer's login, so this one stops.");
        stopReason = "replaced";
        return stop();
      }
      if (e.code === 4400) {
        log(`The server refused this runner: ${e.reason}`);
        if (updater.confirming) {
          await updater.rollback(`the server refused it: ${e.reason}`);
          if (stopped) return;
        }
        stopReason = "refused";
        return stop();
      }
      // Tasks keep running while offline; their results are sent after reconnecting.
      const delay = Math.min(30_000, 1000 * 2 ** attempt++);
      log(`○ Disconnected${e.reason ? ` (${e.reason})` : ""}. Reconnecting in ${Math.round(delay / 1000)}s…`);
      status({ state: "offline", reason: e.reason || `code ${e.code}`, retryInMs: delay });
      setTimeout(connect, delay);
    };
    ws.onclose = (e) => void onDown(e);
    // Some Node versions fire only "error", never "close", when the upgrade is refused (e.g. a 401).
    ws.onerror = () => {
      if (!opened) void onDown({ code: 1006, reason: "" });
    };
  };
  connect();

  log(`Sharing ${config.folders.length} folder(s); CLIs found: ${clis.map((c) => c.id).join(", ") || "none"}`);
  void sandboxState().then((s) => {
    const problem = sandboxProblem(s);
    if (problem) log(problem);
  });
  return { stop, done };
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500);
}
