import type { CliId, CliUpdateState } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { CliUpdater, type CliUpdateRun, lastLine } from "../src/cli-update";
import { ADAPTERS } from "../src/clis";

function setup(opts: { running?: () => number; run?: (bin: string, args: string[]) => Promise<CliUpdateRun>; versions?: string[]; refused?: RegExp; waitMs?: number }) {
  const reports: Array<CliUpdateState | null> = [];
  const runs: string[][] = [];
  const versions = [...(opts.versions ?? ["2.0.0"])];
  let finished!: () => void;
  const ended = new Promise<void>((r) => (finished = r));
  const updater = new CliUpdater({
    command: (cli) => (cli === "muse" ? undefined : { bin: cli, args: ["update"], ...(opts.refused && { refused: opts.refused }) }),
    version: async () => versions.shift() ?? null,
    running: opts.running ?? (() => 0),
    report: (_cli, update) => reports.push(update),
    done: async () => finished(),
    log: () => {},
    run: async (bin, args) => {
      runs.push([bin, ...args]);
      return (opts.run ?? (async () => ({ ok: true, output: "" })))(bin, args);
    },
    pollMs: 5,
    waitMs: opts.waitMs ?? 1000,
  });
  return { updater, reports, runs, ended, last: () => reports.at(-1) };
}

describe("CLI updates", () => {
  it("runs the CLI's own update command and reports the new version", async () => {
    const { updater, runs, ended, last } = setup({ versions: ["2.1.0 (Claude Code)"] });
    expect(updater.request("claude", "2.0.0 (Claude Code)")).toMatchObject({ state: "updating", from: "2.0.0 (Claude Code)" });
    await ended;
    expect(runs).toEqual([["claude", "update"]]);
    expect(last()).toMatchObject({ state: "updated", from: "2.0.0 (Claude Code)", to: "2.1.0 (Claude Code)" });
    expect(updater.state("claude")?.state).toBe("updated");
  });

  it("says what the CLI said when its version did not change", async () => {
    const { updater, ended, last } = setup({ versions: ["2.0.0"], run: async () => ({ ok: true, output: "Checking…\nAlready up to date\n" }) });
    updater.request("codex", "2.0.0");
    await ended;
    expect(last()).toMatchObject({ state: "current", to: "2.0.0", message: "Already up to date" });
  });

  it("fails with the CLI's own words when the command fails or only says how to update", async () => {
    const failing = setup({ run: async () => ({ ok: false, output: "\u001b[31mnpm ERR! EACCES: permission denied\u001b[0m\n" }) });
    failing.updater.request("qwen", "0.29.0");
    await failing.ended;
    expect(failing.last()).toMatchObject({ state: "failed", message: "npm ERR! EACCES: permission denied" });

    const refused = setup({
      refused: /no interactive confirmation/i,
      run: async () => ({ ok: true, output: "Update available: 0.9.0\nNo interactive confirmation is available. Run: npm i -g @minimax-ai/code@latest\n" }),
    });
    refused.updater.request("minimax", "0.8.3");
    await refused.ended;
    expect(refused.last()).toMatchObject({ state: "failed", message: "No interactive confirmation is available. Run: npm i -g @minimax-ai/code@latest" });
  });

  it("waits for the CLI's running tasks, and holds its new tasks while the command runs", async () => {
    let running = 2;
    let release!: () => void;
    const command = new Promise<CliUpdateRun>((r) => (release = () => r({ ok: true, output: "" })));
    const { updater, reports, runs, ended } = setup({ running: () => running, run: () => command, versions: ["1.1.0"] });
    expect(updater.request("opencode", "1.0.0")).toMatchObject({ state: "waiting", running: 2 });
    // Asking again while it waits changes nothing.
    expect(updater.request("opencode", "1.0.0")).toMatchObject({ state: "waiting" });
    running = 1;
    await new Promise((r) => setTimeout(r, 30));
    expect(runs).toEqual([]);
    expect(reports.at(-1)).toMatchObject({ state: "waiting", running: 1 });
    running = 0;
    await new Promise((r) => setTimeout(r, 30));
    expect(reports.at(-1)).toMatchObject({ state: "updating" });
    let started = false;
    const held = updater.ready("opencode").then(() => (started = true));
    // Other CLIs' tasks do not wait.
    await updater.ready("claude");
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toBe(false);
    release();
    await ended;
    await held;
    expect(started).toBe(true);
    expect(reports.at(-1)).toMatchObject({ state: "updated", to: "1.1.0" });
  });

  it("gives up when the CLI's tasks keep running", async () => {
    const { updater, runs, last } = setup({ running: () => 1, waitMs: 40 });
    updater.request("cursor", "2025.1");
    await new Promise((r) => setTimeout(r, 120));
    expect(runs).toEqual([]);
    expect(last()).toMatchObject({ state: "failed", running: 1 });
    expect(last()?.message).toMatch(/still running/);
  });

  it("refuses a CLI with no update command of its own", () => {
    const { updater } = setup({});
    expect(updater.updatable("muse")).toBe(false);
    expect(() => updater.request("muse", "Muse Code 1.4.28")).toThrow(/no update command/);
  });

  it("knows each CLI's own update command; Muse Code and DeepSeek Harness have none", () => {
    const commands = Object.fromEntries(Object.values(ADAPTERS).map((a) => [a.id, a.update ?? null])) as Record<CliId, string[] | null>;
    expect(commands).toEqual({
      claude: ["update"],
      codex: ["update"],
      antigravity: ["update"],
      opencode: ["upgrade"],
      hermes: ["update"],
      cursor: ["update"],
      muse: null,
      kimi: ["upgrade", "--yes"],
      qwen: ["update"],
      minimax: ["update"],
      // Updated with npm (npm install -g @deepseek-ai/dsh@latest).
      dsh: null,
    });
  });

  it("keeps the last meaningful line of the output", () => {
    expect(lastLine("a\r\nprogress 10%\rprogress 100%\n\n  done  \n")).toBe("done");
    expect(lastLine("")).toBe("");
  });
});
