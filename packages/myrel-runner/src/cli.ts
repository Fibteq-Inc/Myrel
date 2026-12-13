#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CLI_NAMES } from "@myrel/protocol";
import { addAccount, claudeAuthStatus, claudeLogin, claudeOwnDir, findAccount, removeAccount, renameAccount } from "./accounts";
import { readBridgeRun, runBridge } from "./bridge";
import { detectClis, type MissingCli } from "./clis";
import { runGitCredential } from "./github";
import { type Access, configPath, loadConfig, saveConfig, shareFolder, unshareFolder } from "./config";
import { checkPairing, pair, RESTART_EXIT_CODE, RUNNER_VERSION, startRunner } from "./runner";
import { fixSandbox, sandboxProblem, sandboxProfile, sandboxState } from "./sandbox";
import { settingsOf } from "./self-update";
import { installService, type ServiceInfo, serviceStatus, uninstallService } from "./service";
import { runShim } from "./ssh-shim";
import { readRunning } from "./restart";
import { isNewer, latestVersion, runVersion } from "./update";
import { listWorktrees, pruneWorktrees, removeWorktree, worktreeState } from "./worktrees";

const HELP = `myrel-runner ${RUNNER_VERSION}
Connects this computer to Myrel, so projects can work in folders you share
using your own Claude Code, Codex, Antigravity CLI, OpenCode, Hermes Agent, Cursor CLI, Muse Code, Kimi Code, Qwen Code, MiniMax Code or DeepSeek Harness. Your CLI logins never leave
this computer.

Usage:
  myrel-runner pair <code> --server <url> [--name <name>]
                                 Pair with your account (code from Myrel > Devices)
  myrel-runner share [folder]   Share a folder (default: the current one)
  myrel-runner unshare <folder> Stop sharing a folder
  myrel-runner status           Show the server, shared folders and installed CLIs
  myrel-runner service install  Run in the background now and at every login
  myrel-runner service uninstall
                                 Stop the background runner and remove it from login
  myrel-runner service status   Show whether the background runner is installed and running
  myrel-runner start [--access read|edit|auto|full] [--json]
                                 Connect and run tasks in this terminal until stopped (Ctrl+C)
  myrel-runner worktrees [on|off|prune|remove <path> [--force]]
                                 List, turn on or off, or clean up the threads' git worktrees
  myrel-runner update [--now]   Update to the newest version and restart the background runner,
                                 after its running tasks finish (at most 10 minutes; --now: right away).
                                 Once on 0.14 or later, Myrel > Devices can do it with a button
  myrel-runner settings [access <level> | auto-update on|off | remote on|off]
                                 Show or change the settings (Myrel > Devices can change them too,
                                 unless remote is off)
  myrel-runner claude [list | add <name> [--dir <folder>] | login <name> | rename <name|default> <new name> | remove <name>]
                                 Other Claude Code accounts (e.g. a work one next to your own), each signed
                                 in with Claude Code's own login in a folder of its own; threads choose one
  myrel-runner sandbox [fix]    Linux: check, or fix once with sudo, the AppArmor restriction on Ubuntu that
                                 stops Muse Code's and Codex's sandbox ("bwrap: ... Operation not permitted")
  myrel-runner logout           Forget the pairing on this computer

--access sets what the CLI may do without asking: read (look only),
edit (change files; the default), auto (Claude Code's auto mode: it runs the
steps it judges safe and asks you in Myrel about the rest; like edit for other
CLIs) or full (also run any command). It is saved, so the background runner
uses it too.

In a git repository, each thread works in its own git worktree on its own
branch (myrel/thr-…), so threads working at the same time never touch each
other's files. Worktrees live in ~/.myrel-runner/worktrees; ones whose branch
is merged and that were not used for a day are removed automatically. Off
here, threads share the folder in every project; a project can also have its
threads work in its folder itself (its Folders tab in Myrel), one at a time.
--json prints one JSON status object per line instead of messages.

Environment: MYREL_SERVER and MYREL_RUNNER_TOKEN override the saved pairing;
MYREL_RUNNER_HOME moves the config folder (default ~/.myrel-runner).
`;

async function main(argv: string[]) {
  // Started by an agent run's ssh, scp or sftp (see ssh-shim.ts), with ssh's own flags. Not for people.
  if (argv[0] === "ssh-shim") {
    process.exitCode = await runShim(argv[1], argv.slice(2));
    return;
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: "string" },
      name: { type: "string" },
      access: { type: "string" },
      json: { type: "boolean" },
      force: { type: "boolean" },
      now: { type: "boolean" },
      dir: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [command, arg] = positionals;
  if (values.version) return console.log(RUNNER_VERSION);
  if (values.help || !command) return console.log(HELP);

  switch (command) {
    // Started by Antigravity CLI from its global config, as its MCP server (see bridge.ts). Not for people.
    case "mcp-bridge":
      return runBridge({
        input: process.stdin,
        write: (line) => process.stdout.write(`${line}\n`),
        run: await readBridgeRun(),
        version: RUNNER_VERSION,
      });
    // Started by git as the credential helper of a run's GitHub token (see github.ts). Not for people.
    case "git-credential":
      return runGitCredential(arg, positionals[2], process.stdin, (text) => process.stdout.write(text));
    case "pair": {
      const server = values.server ?? (await loadConfig()).server;
      if (!arg || !server) throw new Error("Usage: myrel-runner pair <code> --server <url>");
      const config = await pair({ server, code: arg, name: values.name });
      console.log(`Paired with ${config.server}.`);
      console.log("Next: `myrel-runner service install` to keep it running in the background, then add folders in Myrel > Devices.");
      return;
    }
    case "share": {
      const config = await loadConfig();
      const added = shareFolder(config, arg ?? process.cwd());
      await saveConfig(config);
      console.log(added ? `Shared ${config.folders.at(-1)!.path}` : "That folder is already shared.");
      return;
    }
    case "unshare": {
      if (!arg) throw new Error("Usage: myrel-runner unshare <folder>");
      const config = await loadConfig();
      const removed = unshareFolder(config, arg);
      await saveConfig(config);
      console.log(removed ? "Stopped sharing it." : "That folder was not shared.");
      return;
    }
    case "status": {
      const config = await loadConfig();
      const missing: MissingCli[] = [];
      const [clis, pairing] = await Promise.all([detectClis(missing), checkPairing(config)]);
      if (values.json) {
        const { token, ...rest } = config;
        return console.log(JSON.stringify({ ...rest, paired: Boolean(token && config.server), pairing, clis }));
      }
      const pairingText = { ok: "", invalid: " (not paired any more: run myrel-runner pair)", unknown: " (could not reach it)" };
      console.log(`Server:  ${config.server ? `${config.server}${pairingText[pairing]}` : "(not paired)"}`);
      console.log(`Config:  ${configPath()}`);
      console.log(`Access:  ${config.access}${config.autoUpdate ? " · auto-update on" : ""}`);
      console.log(`Folders: ${config.folders.map((f) => `\n  ${f.path}`).join("") || "none"}`);
      console.log(`CLIs:    ${clis.map((c) => `\n  ${CLI_NAMES[c.id]} ${c.version ?? ""}`).join("") || "none found"}`);
      if (config.claudeAccounts?.length) {
        console.log(`Claude Code accounts: \n  ${config.claudeDefaultName ?? "its own login"}${config.claudeAccounts.map((a) => `\n  ${a.name}`).join("")}`);
      }
      console.log(`Not found: ${missing.map((m) => `\n  ${CLI_NAMES[m.id]}: ${m.reason}`).join("") || "none"}`);
      const problem = sandboxProblem(await sandboxState());
      if (problem) console.log(`Sandbox: ${problem}`);
      return;
    }
    case "sandbox": {
      if (arg === "fix") return fixSandbox();
      if (arg) throw new Error("Usage: myrel-runner sandbox [fix]");
      const state = await sandboxState();
      if (values.json) return console.log(JSON.stringify(state));
      if (!state.applies) return console.log("This computer does not restrict user namespaces with AppArmor; the CLIs' sandboxes need nothing.");
      console.log(`Restriction: ${state.restricted ? "on" : "off"} (kernel.apparmor_restrict_unprivileged_userns)`);
      console.log(`Profile:     ${state.file}`);
      console.log(`Bubblewrap:  ${state.binaries.map((b) => `\n  ${CLI_NAMES[b.cli]}: ${b.path}${state.blocked.includes(b) ? " (not covered)" : " (covered)"}`).join("") || "none of Muse Code or Codex's own"}`);
      const problem = sandboxProblem(state);
      if (problem) console.log(`\n${problem}`);
      if (state.blocked.length) console.log(`\n\`myrel-runner sandbox fix\` installs this profile with sudo:\n\n${sandboxProfile(state.binaries)}`);
      return;
    }
    case "start": {
      if (values.access) await saveAccess(values.access);
      const runner = await startRunner(
        values.json
          ? { log: () => {}, onStatus: (status) => console.log(JSON.stringify(status)) }
          : {},
      );
      for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => runner.stop());
      // A clean exit: the background service restarts the runner only after a crash, or to update it.
      process.exit((await runner.done) === "restart" ? RESTART_EXIT_CODE : 0);
    }
    case "service": {
      if (arg === "install") {
        const config = await loadConfig();
        if (!config.server || !config.token) throw new Error("Pair this computer first: myrel-runner pair <code> --server <url>");
        if ((await checkPairing(config)) === "invalid") {
          throw new Error(
            `${config.server} does not know this computer any more. Get a new code in Myrel > Devices and run \`myrel-runner pair <code> --server ${config.server}\` first.`,
          );
        }
        if (values.access) await saveAccess(values.access);
        printService(await installService(fileURLToPath(import.meta.url)), values.json);
        return;
      }
      if (arg === "uninstall") return printService(await uninstallService(), values.json);
      if (arg === "status" || !arg) return printService(await serviceStatus(), values.json);
      throw new Error("Usage: myrel-runner service install|uninstall|status");
    }
    case "update": {
      // Set when an older version handed the update over to this one.
      const handedOver = process.env.MYREL_RUNNER_UPDATING;
      const latest = handedOver ? null : await latestVersion();
      if (!handedOver && !latest) console.log("Could not reach npm to look for a newer version.");
      if (latest && isNewer(latest, RUNNER_VERSION)) {
        console.log(`Updating myrel-runner ${RUNNER_VERSION} to ${latest}…`);
        process.exitCode = await runVersion(latest, argv);
        return;
      }
      if (!handedOver && latest) console.log(`myrel-runner ${RUNNER_VERSION} is the newest version.`);
      if (!(await serviceStatus().catch(() => null))?.installed) {
        console.log("The background runner is not installed, so there is nothing to restart. Install it with `myrel-runner service install`.");
        return;
      }
      if (values.access) await saveAccess(values.access);
      if (!values.now) await waitForTasks();
      // Replaces the background runner's copy with this version and restarts it.
      const info = await installService(fileURLToPath(import.meta.url));
      console.log(`Restarted the background runner on ${RUNNER_VERSION}.`);
      printService(info, values.json);
      return;
    }
    case "worktrees": {
      if (arg === "on" || arg === "off") {
        const config = await loadConfig();
        config.worktrees = arg === "on";
        await saveConfig(config);
        console.log(
          arg === "on"
            ? "Each thread now works in its own git worktree."
            : "Threads now work in the shared folder itself. Two threads at once can change the same files.",
        );
        return;
      }
      if (arg === "prune") {
        const removed = await pruneWorktrees();
        console.log(removed.length ? removed.map((w) => `Removed ${w.path} (${w.branch})`).join("\n") : "Nothing to clean up.");
        return;
      }
      const all = await listWorktrees();
      if (arg === "remove") {
        const target = positionals[2];
        const w = all.find((x) => x.path === target || x.branch === target);
        if (!w) throw new Error("Usage: myrel-runner worktrees remove <path or branch> [--force] (see myrel-runner worktrees)");
        await removeWorktree(w, { force: values.force });
        console.log(`Removed ${w.path}. The branch ${w.branch} is kept unless it was merged.`);
        return;
      }
      if (arg) throw new Error("Usage: myrel-runner worktrees [on|off|prune|remove <path>]");
      const states = await Promise.all(all.map((w) => worktreeState(w).catch(() => null)));
      if (values.json) return console.log(JSON.stringify(all.map((w, i) => ({ ...w, ...states[i] }))));
      const on = (await loadConfig()).worktrees !== false;
      console.log(`Worktrees: ${on ? "on" : "off (threads share the folder)"}`);
      for (const [i, w] of all.entries()) {
        const s = states[i];
        const flags = [s?.missing && "missing", s?.dirty && "uncommitted changes", s?.merged && "merged"].filter(Boolean).join(", ");
        console.log(`\n${w.branch}${flags ? ` (${flags})` : ""}\n  ${w.path}\n  from ${w.repo}, last used ${new Date(w.lastUsed).toLocaleString()}`);
      }
      if (!all.length) console.log("No worktrees yet.");
      return;
    }
    case "settings": {
      const config = await loadConfig();
      const value = positionals[2];
      if (arg === "access" && value) {
        await saveAccess(value);
      } else if ((arg === "auto-update" || arg === "remote" || arg === "stats") && (value === "on" || value === "off")) {
        config[arg === "remote" ? "remoteSettings" : arg === "stats" ? "stats" : "autoUpdate"] = value === "on";
        await saveConfig(config);
      } else if (arg) {
        throw new Error("Usage: myrel-runner settings [access read|edit|auto|full | auto-update on|off | remote on|off | stats on|off]");
      }
      const saved = await loadConfig();
      const settings = settingsOf(saved);
      const stats = saved.stats !== false;
      if (values.json) return console.log(JSON.stringify({ ...settings, stats }));
      console.log(`Access:      ${settings.access}`);
      console.log(`Worktrees:   ${settings.worktrees ? "on" : "off"}`);
      console.log(`Auto-update: ${settings.autoUpdate ? "on (background runner only)" : "off"}`);
      console.log(`From Myrel:  ${settings.remote ? "can be changed in Myrel > Devices" : "off: only here"}`);
      console.log(`Usage:       ${stats ? "CPU, memory and disk are shown in Myrel > Devices" : "off: not sent to Myrel"}`);
      return;
    }
    case "claude":
      return claudeAccounts(positionals.slice(1), values);
    case "logout": {
      const config = await loadConfig();
      delete config.token;
      delete config.runnerId;
      await saveConfig(config);
      console.log("Forgot this computer's pairing. Remove it in Myrel > Devices too.");
      return;
    }
    default:
      throw new Error(`Unknown command "${command}". Run myrel-runner --help.`);
  }
}

const CLAUDE_USAGE =
  'Usage: myrel-runner claude [list | add <name> [--dir <folder>] | login <name> | rename <name|default> <new name> | remove <name>]';

/** `myrel-runner claude …`: the other Claude Code logins threads can run with (see accounts.ts). */
async function claudeAccounts([action = "list", ref, name]: string[], values: { dir?: string; json?: boolean }) {
  const config = await loadConfig();
  switch (action) {
    case "list": {
      const own = { id: null, name: config.claudeDefaultName ?? null, dir: claudeOwnDir() };
      const all = [own, ...(config.claudeAccounts ?? [])];
      const states = await Promise.all(all.map((a) => claudeAuthStatus(a.id ? a.dir : undefined)));
      if (values.json) return console.log(JSON.stringify(all.map((a, i) => ({ ...a, auth: states[i] }))));
      for (const [i, a] of all.entries()) {
        const s = states[i];
        const auth = !s ? "could not ask Claude Code" : s.loggedIn ? `signed in${s.subscriptionType ? ` (${s.subscriptionType})` : ""}` : "not signed in";
        console.log(`${a.name ?? "Claude Code's own login"}${a.id ? ` [${a.id}]` : " (default)"}: ${auth}\n  ${a.dir}`);
      }
      if (!config.claudeAccounts?.length) console.log('\nAdd another account with: myrel-runner claude add "Work"');
      return;
    }
    case "add": {
      if (!ref) throw new Error(CLAUDE_USAGE);
      const account = await addAccount(config, ref, values.dir);
      if (!(await claudeAuthStatus(account.dir))?.loggedIn) {
        console.log(`Signing in to Claude Code for "${account.name}". Use the account you want threads to run with.`);
        await claudeLogin(account.dir);
        if (!(await claudeAuthStatus(account.dir))?.loggedIn) {
          throw new Error(`Not added: Claude Code did not finish signing in. Run \`myrel-runner claude add "${account.name}"\` again.`);
        }
      }
      await saveConfig(config);
      console.log(`Added "${account.name}" (${account.dir}). Threads in Myrel can now choose Claude Code · ${account.name}.`);
      if (!config.claudeDefaultName) console.log('Name your own login too, e.g.: myrel-runner claude rename default "Personal"');
      return;
    }
    case "login": {
      const account = ref ? findAccount(config, ref) : undefined;
      if (!account) throw new Error(ref ? `No Claude Code account "${ref}". See myrel-runner claude list.` : CLAUDE_USAGE);
      process.exitCode = await claudeLogin(account.dir);
      return;
    }
    case "rename": {
      if (!ref || !name) throw new Error(CLAUDE_USAGE);
      if (!renameAccount(config, ref, name)) throw new Error(`No Claude Code account "${ref}". See myrel-runner claude list.`);
      await saveConfig(config);
      console.log(`Renamed it to "${name.trim()}".`);
      return;
    }
    case "remove": {
      const account = ref ? removeAccount(config, ref) : undefined;
      if (!account) throw new Error(ref ? `No Claude Code account "${ref}". See myrel-runner claude list.` : CLAUDE_USAGE);
      await saveConfig(config);
      console.log(`Removed "${account.name}": threads that chose it run with Claude Code's own login from their next turn.`);
      console.log(`Its login is still in ${account.dir}; delete that folder to remove it from this computer too.`);
      return;
    }
    default:
      throw new Error(CLAUDE_USAGE);
  }
}

/** How long `update` waits for the background runner's tasks before restarting it anyway. */
const UPDATE_WAIT_MS = 10 * 60 * 1000;

/**
 * Waits until the background runner has no task running, or UPDATE_WAIT_MS. A task stopped by the
 * restart is continued by Myrel afterwards, but one that finishes first loses nothing.
 */
async function waitForTasks() {
  const until = Date.now() + UPDATE_WAIT_MS;
  let said = 0;
  for (let running = readRunning(); running.length; running = readRunning()) {
    if (Date.now() >= until) {
      console.log(`Restarting now; Myrel continues the ${running.length} task(s) still running after the restart.`);
      return;
    }
    if (running.length !== said) {
      said = running.length;
      console.log(`${said} task(s) running; restarting once they finish (at most 10 minutes; --now to restart right away)…`);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

async function saveAccess(access: string) {
  if (!["read", "edit", "auto", "full"].includes(access)) throw new Error("--access must be read, edit, auto or full");
  const config = await loadConfig();
  config.access = access as Access;
  await saveConfig(config);
}

function printService(info: ServiceInfo, json?: boolean) {
  if (json) return console.log(JSON.stringify(info));
  if (!info.installed) return console.log("The background runner is not installed. Install it with `myrel-runner service install`.");
  const state = info.running === null ? "installed" : info.running ? "running" : "installed, not running";
  console.log(`Background runner: ${state}. It starts at every login.`);
  console.log(`Service: ${info.file}`);
  console.log(`Logs:    ${info.log}`);
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
