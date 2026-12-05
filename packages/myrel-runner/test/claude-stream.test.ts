import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerToServer } from "@myrel/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeStreamTurn } from "../src/claude-stream";
import { ADAPTERS, hasStreamInput, type ParseState } from "../src/clis";
import { type RunnerConfig, SessionStore } from "../src/config";
import { TaskRunner } from "../src/tasks";

let home: string;
const savedPath = process.env.PATH;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-claude-"));
  process.env.MYREL_RUNNER_HOME = home;
});
afterEach(() => {
  process.env.PATH = savedPath;
  delete process.env.MYREL_CLAUDE_ONESHOT;
});

/** A streaming turn whose stdin lines are collected. */
function turn() {
  const sent: Record<string, unknown>[] = [];
  let ended = false;
  const t = new ClaudeStreamTurn(
    { write: (line) => sent.push(JSON.parse(line) as Record<string, unknown>), end: () => (ended = true) },
    "fix the bug",
  );
  const text = (m: Record<string, unknown>) => ((m.message as { content: { text: string }[] }).content[0]!.text);
  return { t, sent, text, ended: () => ended };
}

const echo = (text: string) => ({ type: "user", isReplay: true, message: { role: "user", content: [{ type: "text", text }] } });
const result = { type: "result", subtype: "success", result: "done" };

describe("Claude Code's streaming input", () => {
  it("writes the prompt as the first user message and ends stdin after the result", () => {
    const a = turn();
    a.t.start();
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]).toMatchObject({ type: "user", parent_tool_use_id: null });
    expect(a.text(a.sent[0]!)).toBe("fix the bug");
    a.t.receive(echo("fix the bug"));
    expect(a.ended()).toBe(false);
    a.t.receive(result);
    expect(a.ended()).toBe(true);
  });

  it("hands new messages to the running turn, and keeps stdin open until each had its turn", async () => {
    const a = turn();
    a.t.start();
    a.t.receive(echo("fix the bug"));
    expect(await a.t.steer("README'yi de güncelle")).toBe(true);
    expect(a.text(a.sent[1]!)).toBe("README'yi de güncelle");
    // A tool's result is not an echo.
    a.t.receive({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
    // The turn ended before Claude Code took the message: it runs it next, in the same process.
    a.t.receive(result);
    expect(a.ended()).toBe(false);
    a.t.receive(echo("README'yi de güncelle"));
    a.t.receive(result);
    expect(a.ended()).toBe(true);
    expect(await a.t.steer("too late")).toBe(false);
    expect(a.sent).toHaveLength(2);
  });

  it("stops the turn with an interrupt request, takes no more messages, and ends at its result", async () => {
    const a = turn();
    a.t.start();
    a.t.receive(echo("fix the bug"));
    await a.t.steer("waiting");
    expect(a.t.interrupt()).toBe(true);
    expect(a.sent[2]).toMatchObject({ type: "control_request", request: { subtype: "interrupt" } });
    expect(await a.t.steer("x")).toBe(false);
    // Claude Code's own note on the stop is not an echo; the result ends it even with a message unread.
    a.t.receive({ type: "user", message: { content: [{ type: "text", text: "[Request interrupted by user]" }] } });
    a.t.receive({ type: "result", subtype: "error_during_execution" });
    expect(a.ended()).toBe(true);
    expect(a.t.interrupt()).toBe(false);
  });

  it("marks the turn over at a result that ends stdin, and not while the model works again", () => {
    const io = { write: () => {}, end: () => {} };
    const state: ParseState = { claudeStream: new ClaudeStreamTurn(io, "fix the bug") };
    state.claudeStream!.start();
    const line = (e: Record<string, unknown>) => ADAPTERS.claude.line(JSON.stringify(e), state);
    line(echo("fix the bug"));
    void state.claudeStream!.steer("README too");
    // A message written meanwhile still gets a turn of its own.
    line(result);
    expect(state.turnOver).toBe(false);
    line(echo("README too"));
    line(result);
    expect(state.turnOver).toBe(true);
    // Claude Code woke the model when a command it left in the background ended.
    line({ type: "assistant", message: { id: "m2", content: [{ type: "text", text: "the server stopped" }] } });
    expect(state.turnOver).toBe(false);
    line(result);
    expect(state.turnOver).toBe(true);
    // A prompt on a stdin that ends at once: over at its result.
    const oneshot: ParseState = {};
    ADAPTERS.claude.line(JSON.stringify(result), oneshot);
    expect(oneshot.turnOver).toBe(true);
  });

  it("adds the streaming flags only when asked", () => {
    const plain = ADAPTERS.claude.args({ access: "edit" });
    expect(plain).not.toContain("--input-format");
    const stream = ADAPTERS.claude.args({ access: "edit", stream: true, resume: "s-1" });
    expect(stream).toEqual(expect.arrayContaining(["--input-format", "stream-json", "--replay-user-messages", "--resume", "s-1"]));
  });
});

describe.skipIf(process.platform === "win32")("TaskRunner with Claude Code's streaming input", () => {
  /**
   * A stand-in `claude` alone on PATH. With streaming input it echoes each message, waits a little
   * as if a tool ran, then answers with every message it got; an interrupt request ends the turn.
   */
  async function fakeClaude(streams = true, linger = false) {
    const bin = join(home, "bin");
    await mkdir(bin, { recursive: true });
    const marks = join(home, "marks.txt");
    const script = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("${streams ? "2.1.310" : "1.0.0"} (Claude Code)"); process.exit(0); }
if (args[0] === "--help") { console.log(${streams} ? "--replay-user-messages  Re-emit user messages" : "--print"); process.exit(0); }
const send = (m) => process.stdout.write(JSON.stringify({ session_id: "sess-1", ...m }) + "\\n");
// Like Claude Code with a command still running in the background: open after stdin ends, until stopped.
const exit = () => { if (${linger}) setInterval(() => send({ type: "keep_alive" }), 50); else process.exit(0); };
process.on("SIGTERM", () => { fs.appendFileSync(${JSON.stringify(marks)}, "sigterm\\n"); process.exit(143); });
fs.appendFileSync(${JSON.stringify(marks)}, "args " + JSON.stringify(args) + "\\n");
if (!args.includes("--input-format")) {
  let input = ""; process.stdin.on("data", (c) => (input += c));
  process.stdin.on("end", () => { send({ type: "result", subtype: "success", result: "oneshot: " + input }); exit(); });
  return;
}
const got = []; let buf = ""; let busy = false; let stopped = false;
const turn = () => {
  busy = true;
  setTimeout(() => {
    if (stopped) return;
    const taken = got.splice(0);
    for (const t of taken) send({ type: "user", isReplay: true, message: { role: "user", content: [{ type: "text", text: t }] } });
    busy = false;
    send({ type: "result", subtype: "success", result: "got: " + taken.join(" | ") });
  }, 400);
};
process.stdin.on("data", (c) => {
  buf += c; const lines = buf.split("\\n"); buf = lines.pop();
  for (const l of lines) {
    const m = JSON.parse(l);
    if (m.type === "control_request") {
      fs.appendFileSync(${JSON.stringify(marks)}, "interrupt\\n");
      stopped = true;
      send({ type: "control_response", response: { subtype: "success", request_id: m.request_id } });
      send({ type: "result", subtype: "error_during_execution" });
      continue;
    }
    got.push(m.message.content[0].text);
    if (!busy) turn();
  }
});
process.stdin.on("end", exit);
`;
    await writeFile(join(bin, "claude"), script);
    await chmod(join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    const read = () => readFile(marks, "utf8").catch(() => "");
    /** Resolves once the run's claude started (finding out what it takes runs claude first, slowly on CI). */
    const started = async () => {
      for (let i = 0; i < 200 && !(await read()).includes("args "); i++) await new Promise((r) => setTimeout(r, 25));
      await new Promise((r) => setTimeout(r, 50));
    };
    return { marks: read, started };
  }

  function runner(folder: string) {
    const frames: RunnerToServer[] = [];
    const config: RunnerConfig = { folders: [{ path: folder, name: "proj" }], access: "edit", worktrees: false };
    const tasks = new TaskRunner({ config: () => config, sessions: new SessionStore(), exitGraceMs: 300 });
    tasks.setSender((f) => frames.push(f));
    const start = () =>
      tasks.start({ type: "task.start", taskId: "task_01JTEST0000000000000000009", threadId: "thr_01JTEST0000000000000000000", folder, cli: "claude", prompt: "fix the bug" });
    const done = () => frames.find((f) => f.type === "task.done") as { ok: boolean; result: string; cancelled?: boolean } | undefined;
    return { tasks, start, done };
  }

  async function folder() {
    const f = join(home, "proj");
    await mkdir(f, { recursive: true });
    return f;
  }

  it("takes a message written while the turn runs into the same run", async () => {
    const fake = await fakeClaude();
    const r = runner(await folder());
    const running = r.start();
    await fake.started();
    expect(await r.tasks.steer("task_01JTEST0000000000000000009", "README'yi de güncelle")).toBe(true);
    await running;
    expect(r.done()).toMatchObject({ ok: true });
    // The prompt's turn took it, or the next one in the same process did.
    expect(r.done()!.result).toContain("README'yi de güncelle");
    expect(await new SessionStore().get("thr_01JTEST0000000000000000000", "claude")).toMatchObject({ id: "sess-1" });
    expect(await r.tasks.steer("task_01JTEST0000000000000000009", "after")).toBe(false);
  });

  it("stops a turn with an interrupt request instead of killing it", async () => {
    const fake = await fakeClaude();
    const r = runner(await folder());
    const running = r.start();
    await fake.started();
    r.tasks.cancel("task_01JTEST0000000000000000009");
    await running;
    expect(r.done()).toMatchObject({ ok: false, cancelled: true });
    expect(await fake.marks()).toContain("interrupt");
  });

  it("ends a Claude Code that stays open after its answer, as finished, with its answer and session", async () => {
    const fake = await fakeClaude(true, true);
    const r = runner(await folder());
    await r.start();
    expect(r.done()).toMatchObject({ ok: true });
    expect(r.done()!.result).toContain("got: fix the bug");
    expect(r.done()!.cancelled).toBeUndefined();
    expect(await fake.marks()).toContain("sigterm");
    expect(await new SessionStore().get("thr_01JTEST0000000000000000000", "claude")).toMatchObject({ id: "sess-1" });
  });

  it("ends a one-shot Claude Code that stays open after its answer, as finished", async () => {
    const fake = await fakeClaude(false, true);
    const r = runner(await folder());
    await r.start();
    expect(r.done()).toMatchObject({ ok: true, result: "oneshot: fix the bug" });
    expect(await fake.marks()).toContain("sigterm");
  });

  it("keeps the prompt on a stdin that ends at once where Claude Code has no streaming input, or when MYREL_CLAUDE_ONESHOT=1", async () => {
    await fakeClaude(false);
    expect(await hasStreamInput("claude")).toBe(false);
    const r = runner(await folder());
    await r.start();
    expect(r.done()!.result).toBe("oneshot: fix the bug");
    await fakeClaude(true);
    process.env.MYREL_CLAUDE_ONESHOT = "1";
    expect(await hasStreamInput("claude")).toBe(false);
  });
});
