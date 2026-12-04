// Records docs/images/demo.gif, the README's demo, from a local Myrel filled with made-up data:
// someone asks in the project chat, the coordinator opens a thread, the thread agent (a fake
// computer playing a coding CLI) works through its plan, asks for a decision, and finishes.
//
// Same setup as scripts/screenshots.mjs (see apps/docs/README.md): point apps/api/.dev.vars at the
// fake model, run the local stack, then
//   pnpm --filter @myrel/docs demo-gif
// MYREL_WEB moves the web address (default http://localhost:5173); DEMO_OUT the output file.

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import sharp from "sharp";

const WEB = process.env.MYREL_WEB ?? "http://localhost:5173";
const FAKE_MODEL_PORT = Number(process.env.FAKE_MODEL_PORT ?? 9911);
const OUT = process.env.DEMO_OUT ?? fileURLToPath(new URL("../../../docs/images/demo.gif", import.meta.url));
const WIDTH = 1360;
const HEIGHT = 800;
const protocolSource = await readFile(new URL("../../../packages/protocol/src/runner.ts", import.meta.url), "utf8");
const PROTOCOL = Number(/RUNNER_PROTOCOL_VERSION = (\d+)/.exec(protocolSource)[1]);
const RUNNER_VERSION = JSON.parse(await readFile(new URL("../../../packages/myrel-runner/package.json", import.meta.url), "utf8")).version;
const FOLDER = "/Users/ada/code/acme-web";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ASK = "The signup page feels slow on mobile. Find out why and fix it";
const TITLE = "Slow signup page";
const PICK = "Lazy-load it";

/** The thread agent's first turn: plan, findings and a question. */
async function firstTurn(call) {
  await sleep(900);
  await call("reply", { text: "I'll profile the signup page on a slow phone connection, find what blocks it and fix it." });
  const plan = (states) =>
    call("update_plan", {
      title: TITLE,
      steps: [
        "Profile the page on a slow 4G phone",
        "Find what blocks the first render",
        "Pick a fix with you",
        "Make the change and measure again",
      ].map((text, i) => ({ text, state: states[i] })),
    });
  await sleep(700);
  await plan(["active", "todo", "todo", "todo"]);
  await sleep(1600);
  await plan(["done", "active", "todo", "todo"]);
  await sleep(1600);
  await plan(["done", "done", "active", "todo"]);
  await call("reply", {
    text: "Most of the delay is the **1.2 MB country picker**, loaded before the form renders. Lazy-loading it cuts the first render on slow 4G from **4.1 s to 1.6 s**.",
  });
  await sleep(900);
  await call("ask_decision", {
    question: "How should I fix the country picker?",
    options: [
      { label: PICK, consequence: "Loads only when the field is focused; smallest change, 2.5 s faster." },
      { label: "Native select", consequence: "Drops the library; fastest, but loses search and flags." },
      { label: "Leave it", consequence: "Only resize the hero image; about 0.4 s faster." },
    ],
    recommended: 0,
  });
}

/** After the pick: the change, a measurement and the result. */
async function secondTurn(call) {
  const steps = (last) =>
    [
      ["Profile the page on a slow 4G phone", "done"],
      ["Find what blocks the first render", "done"],
      ["Pick a fix with you", "done"],
      ["Make the change and measure again", last],
    ].map(([text, state]) => ({ text, state }));
  await sleep(700);
  await call("update_plan", { title: TITLE, steps: steps("active") });
  await sleep(2200);
  await call("update_plan", { title: TITLE, steps: steps("done") });
  await call("reply", {
    text: "Done: the country picker now loads when the field is focused. First render on slow 4G went from 4.1 s to **1.6 s**, and the tests pass. The change is on the branch `myrel/signup-speed`.",
  });
  await sleep(400);
  await call("resolve_thread", {});
}

// The coordinator's model: opens a thread for the ask, then stops.
const fakeModel = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { messages = [] } = JSON.parse(body || "{}");
    const prompt = messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
    const id = /\[(cmsg_[0-9A-Z]{26})\][^\n]*· NEW/.exec(prompt)?.[1];
    const latest = prompt.slice(prompt.lastIndexOf("· NEW"));
    const done = messages.some((m) => m.role === "tool");
    const toolCalls =
      !done && id && latest.includes(ASK)
        ? [{
            id: `call_${Date.now()}`,
            type: "function",
            function: {
              name: "start_thread",
              arguments: JSON.stringify({ message_id: id, title: TITLE, instructions: ASK, ack: "Looking into the slow signup page.", project_ack: "On it: I opened a thread for the slow signup page." }),
            },
          }]
        : undefined;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "", tool_calls: toolCalls } }], usage: { prompt_tokens: 5200, completion_tokens: 180 } }));
  });
});
await new Promise((r) => fakeModel.listen(FAKE_MODEL_PORT, r));

const until = async (fn, what, tries = 300) => {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
};

const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1, colorScheme: "dark", locale: "en-US", timezoneId: "UTC" });
// A pointer the viewer can follow; headless pages draw none.
await context.addInitScript(() => {
  addEventListener("DOMContentLoaded", () => {
    const el = document.createElement("div");
    el.id = "demo-cursor";
    el.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
    Object.assign(el.style, { position: "fixed", left: "0", top: "0", zIndex: "2147483647", pointerEvents: "none", transform: "translate(600px, 400px)", transition: "transform 700ms cubic-bezier(.3,.7,.3,1)" });
    document.body.append(el);
  });
});
const page = await context.newPage();
const api = async (path, init = {}) => {
  const res = await context.request.fetch(`${WEB}${path}`, {
    method: init.method ?? "GET",
    headers: { origin: WEB, ...(init.body ? { "content-type": "application/json" } : {}) },
    data: init.body,
  });
  if (!res.ok()) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status()} ${await res.text()}`);
  return res.json();
};

const email = `ada+${Date.now()}@example.com`;
await api("/api/auth/sign-up/email", { method: "POST", body: { name: "Ada Lovelace", email, password: "correct-horse-battery-staple" } });
execFileSync("pnpm", ["exec", "wrangler", "d1", "execute", "myrel", "--local", "--command", `UPDATE user SET email_verified = 1 WHERE email = '${email}'`], {
  cwd: fileURLToPath(new URL("../../api/", import.meta.url)),
  stdio: "ignore",
});

// The fake computer: paired like `myrel-runner pair`, then playing the thread agent's CLI.
const { code } = await api("/api/runners/pairing", { method: "POST" });
const paired = await api("/api/runner/pair", { method: "POST", body: { code, name: "Ada's MacBook", hostname: "adas-macbook", platform: "darwin" } });
const ws = new WebSocket(`${WEB.replace(/^http/, "ws")}/api/runner/connect`, { headers: { authorization: `Bearer ${paired.token}` } });
const send = (frame) => ws.send(JSON.stringify(frame));
let welcomed = false;
const turns = new Map();
ws.addEventListener("message", async (e) => {
  const frame = JSON.parse(e.data);
  if (frame.type === "welcome") welcomed = true;
  if (frame.type !== "task.start" || !frame.agent) return;
  let rpc = 0;
  const call = async (name, args) => {
    const res = await fetch(`${WEB}${frame.agent.mcpPath}`, {
      method: "POST",
      headers: { authorization: `Bearer ${frame.agent.token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }),
    });
    const out = await res.json();
    if (out.result?.isError) throw new Error(`${name}: ${out.result.content[0].text}`);
  };
  const turn = turns.get(frame.threadId) ?? 0;
  turns.set(frame.threadId, turn + 1);
  try {
    if (turn === 0) await firstTurn(call);
    else if (turn === 1) await secondTurn(call);
    send({ type: "task.done", taskId: frame.taskId, ok: true, result: "" });
  } catch (err) {
    console.error(err);
    send({ type: "task.done", taskId: frame.taskId, ok: false, result: String(err) });
  }
});
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
send({
  type: "hello",
  protocol: PROTOCOL,
  version: RUNNER_VERSION,
  hostname: "adas-macbook",
  platform: "darwin",
  folders: [{ path: FOLDER, name: "acme-web" }],
  clis: [
    { id: "claude", version: "2.1.0" },
    { id: "codex", version: "0.52.0" },
    { id: "opencode", version: "1.4.0" },
  ],
  features: ["folders", "cancel", "agent", "settings", "update"],
  settings: { access: "auto", worktrees: true, autoUpdate: true, remote: true },
  updates: "service",
  running: [],
});
await until(() => welcomed, "the runner's welcome");

// A project working in the fake computer's folder.
await page.goto(`${WEB}/`);
await page.getByPlaceholder("Project name").fill("Acme website");
await page.getByRole("button", { name: "Create" }).click();
await page.waitForURL(/\/projects\/[^/]+$/);
const projectId = new URL(page.url()).pathname.split("/").pop();
await until(async () => {
  try {
    await api(`/api/projects/${projectId}/workspace`, { method: "PUT", body: { runnerId: paired.runner.id, path: FOLDER, cli: "claude" } });
    return true;
  } catch {
    return false;
  }
}, "the project's folder");
await page.reload();
await page.waitForLoadState("networkidle");
await sleep(800);

/** Screenshots taken back to back while recording, each with how long it stayed on screen. */
const frames = [];
let recording = false;
let recorder;
const record = () => {
  recording = true;
  recorder = (async () => {
    while (recording) {
      const at = Date.now();
      const png = await page.screenshot();
      frames.push({ png, at });
    }
  })();
};
const stop = async () => {
  recording = false;
  await recorder;
};
const pointAt = async (locator) => {
  const box = await locator.boundingBox();
  await page.evaluate(([x, y]) => {
    const el = document.getElementById("demo-cursor");
    if (el) el.style.transform = `translate(${x}px, ${y}px)`;
  }, [box.x + box.width / 2, box.y + box.height / 2]);
  await sleep(900);
};

record();
await sleep(1200);
const composer = page.getByPlaceholder("Give Myrel a task");
await pointAt(composer);
await composer.click();
await composer.pressSequentially(ASK, { delay: 45 });
await sleep(500);
await composer.press("Enter");
const card = page.locator("a, button", { hasText: TITLE }).first();
await card.waitFor({ timeout: 30_000 });
await sleep(1800);
await pointAt(card);
await card.click();
const option = page.getByRole("button", { name: new RegExp(PICK) }).first();
await option.waitFor({ timeout: 60_000 });
await sleep(2500);
await pointAt(option);
await option.click();
await page.getByText("myrel/signup-speed").first().waitFor({ timeout: 60_000 });
await sleep(3500);
await stop();
console.log(`recorded ${frames.length} frames`);

// Same-looking frames merge into one that stays longer; long waits are cut short.
const merged = [];
for (let i = 0; i < frames.length; i++) {
  const hash = createHash("sha1").update(frames[i].png).digest("hex");
  const ms = (frames[i + 1]?.at ?? frames[i].at + 3000) - frames[i].at;
  const last = merged.at(-1);
  if (last?.hash === hash) last.ms += ms;
  else merged.push({ hash, png: frames[i].png, ms });
}
const delays = merged.map((f, i) => Math.round(Math.min(f.ms, i === merged.length - 1 ? 4000 : 2500) / 10) * 10 || 10);
await sharp(merged.map((f) => f.png), { join: { animated: true }, limitInputPixels: false })
  .gif({ delay: delays, loop: 0, effort: 10, colours: 128, dither: 0.6, interFrameMaxError: 0 })
  .toFile(OUT);
const meta = await sharp(OUT, { animated: true, limitInputPixels: false }).metadata();
console.log(`saved ${OUT}: ${meta.pages} frames, ${((await readFile(OUT)).length / 1e6).toFixed(1)} MB, ${(delays.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s`);

ws.close();
await browser.close();
fakeModel.close();
