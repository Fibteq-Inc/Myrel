// Records docs/images/demo.gif, the README's demo, from a local Myrel filled with made-up data, or
// with MYREL_MOBILE docs/images/demo-mobile.gif, the same story in the mobile app.
// On the home page, someone asks the home coordinator what needs them, then asks for work; the
// home coordinator proposes sending it to a project, they tap Send, the project's coordinator opens
// a thread, its agent (a fake computer playing a coding CLI) works, asks a question that is answered
// from the home page, and finishes. No product or company names appear in it.
//
// Same setup as scripts/screenshots.mjs (see apps/docs/README.md): point apps/api/.dev.vars at the
// fake model, run the local stack, then
//   pnpm --filter @myrel/docs demo-gif
// MYREL_WEB moves the web address (default http://localhost:5173); DEMO_OUT the output file.
//
// The mobile one records the app's web build at a phone's size: run it with `npx expo start --web`
// (it needs react-native-web, which the app does not ship, and stand-ins for push and the keychain,
// which the web has not), serve it and the API from one address, and give that as MYREL_MOBILE
// (the steps are in apps/docs/README.md).

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import sharp from "sharp";

const WEB = process.env.MYREL_WEB ?? "http://localhost:5173";
const FAKE_MODEL_PORT = Number(process.env.FAKE_MODEL_PORT ?? 9911);
const MOBILE = process.env.MYREL_MOBILE;
const OUT_NAME = MOBILE ? "demo-mobile.gif" : "demo.gif";
const [WIDTH, HEIGHT] = MOBILE ? [390, 844] : [1360, 820];
const OUT = process.env.DEMO_OUT ?? fileURLToPath(new URL(`../../../docs/images/${OUT_NAME}`, import.meta.url));
const protocolSource = await readFile(new URL("../../../packages/protocol/src/runner.ts", import.meta.url), "utf8");
const PROTOCOL = Number(/RUNNER_PROTOCOL_VERSION = (\d+)/.exec(protocolSource)[1]);
const RUNNER_VERSION = JSON.parse(await readFile(new URL("../../../packages/myrel-runner/package.json", import.meta.url), "utf8")).version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WEBSITE = "Acme website";
const BILLING = "Billing service";
const ASK_STATUS = "What needs me today?";
const ASK_WORK = "The signup page on our website is slow on phones. Can someone fix it?";
const FORWARD = "The signup page feels slow on mobile. Find out why and fix it.";
const RELEASE = "Draft the release notes for v2.3 from the merged pull requests.";
const TITLE = "Slow signup page";
const PICK = "Lazy-load it";

/** Set once the signup thread is done. */
let finished = false;

/** How the thread agents play each ask, turn by turn. */
const PLAYS = [
  {
    ask: RELEASE,
    title: "Release notes v2.3",
    ack: "Drafting the v2.3 release notes.",
    projectAck: "On it: a thread for the v2.3 release notes.",
    turns: [
      async (call) => {
        await call("reply", { text: "I'll collect the pull requests merged since v2.2 and group them into notes." });
        await call("update_plan", {
          title: "Release notes v2.3",
          steps: ["Collect merged pull requests", "Group changes by area", "Write the notes"].map((text) => ({ text, state: "done" })),
        });
        await call("reply", {
          text: "The draft is in **notes/v2.3.md**: 4 features, 7 fixes and one breaking change (`/v1/export` is gone). Shall I post it to the release?",
          needs: "review",
        });
      },
    ],
  },
  {
    ask: FORWARD,
    title: TITLE,
    ack: "Looking into the slow signup page.",
    projectAck: "On it: I opened a thread for the slow signup page.",
    turns: [
      async (call) => {
        const plan = (states) =>
          call("update_plan", {
            title: TITLE,
            steps: ["Profile the page on a slow phone", "Find what blocks the first render", "Pick a fix with you", "Make the change and measure again"].map(
              (text, i) => ({ text, state: states[i] }),
            ),
          });
        await sleep(600);
        await call("reply", { text: "I'll profile the signup page on a slow phone connection, find what blocks it and fix it." });
        await plan(["active", "todo", "todo", "todo"]);
        await sleep(1500);
        await plan(["done", "active", "todo", "todo"]);
        await sleep(1500);
        await plan(["done", "done", "active", "todo"]);
        await call("reply", {
          text: "Most of the delay is a **1.2 MB country picker** loaded before the form renders. Lazy-loading it cuts the first render on a slow phone from 4.1 s to 1.6 s.",
        });
        await call("ask_decision", {
          question: "How should I fix the country picker?",
          options: [
            { label: PICK, consequence: "Loads only when the field is focused; smallest change, 2.5 s faster." },
            { label: "Plain select", consequence: "Drops the library; fastest, but loses search and flags." },
            { label: "Leave it", consequence: "Only resize the hero image; about 0.4 s faster." },
          ],
          recommended: 0,
        });
      },
      async (call) => {
        const steps = (last) =>
          [
            ["Profile the page on a slow phone", "done"],
            ["Find what blocks the first render", "done"],
            ["Pick a fix with you", "done"],
            ["Make the change and measure again", last],
          ].map(([text, state]) => ({ text, state }));
        await sleep(600);
        await call("update_plan", { title: TITLE, steps: steps("active") });
        await sleep(2000);
        await call("update_plan", { title: TITLE, steps: steps("done") });
        await call("reply", {
          text: "Done: the country picker now loads when the field is focused. First render on a slow phone went from 4.1 s to **1.6 s**, and the tests pass. The change is on the branch `myrel/signup-speed`.",
        });
        await sleep(300);
        await call("resolve_thread", {});
        finished = true;
      },
    ],
  },
];

const call = (name, args) => ({ id: `call_${Date.now()}_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } });

/** The model behind both coordinators: the home one answers and proposes; a project's opens threads. */
const fakeModel = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { messages = [] } = JSON.parse(body || "{}");
    const text = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
    const prompt = messages.map(text).join("\n");
    const latest = prompt.slice(prompt.lastIndexOf("· NEW"));
    const done = messages.some((m) => m.role === "tool");
    let calls;
    if (!done && /home coordinator/.test(text(messages[0] ?? {}))) {
      const project = (name) => new RegExp(`${name} \\(projectId (\\w+)`).exec(prompt)?.[1];
      if (latest.includes(ASK_STATUS)) {
        calls = [
          call("reply", {
            text: `One thing waits for you: in **${BILLING}**, the *Release notes v2.3* draft is ready for your review. Nothing else needs you; nothing failed since yesterday.`,
          }),
        ];
      } else if (latest.includes(ASK_WORK)) {
        calls = [
          call("reply", { text: `That is for **${WEBSITE}**. Here is what I would send its coordinator:` }),
          call("propose_forward", { projectId: project(WEBSITE), text: FORWARD }),
        ];
      }
    } else if (!done) {
      const id = /\[(cmsg_[0-9A-Z]{26})\][^\n]*· NEW/.exec(prompt)?.[1];
      const play = PLAYS.find((p) => latest.includes(p.ask));
      if (id && play) {
        calls = [call("start_thread", { message_id: id, title: play.title, instructions: play.ask, ack: play.ack, project_ack: play.projectAck })];
      }
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "", tool_calls: calls } }], usage: { prompt_tokens: 5200, completion_tokens: 180 } }));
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
const context = await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 1, colorScheme: "dark", locale: "en-US", timezoneId: "UTC" });
/** A pointer the viewer can follow (headless pages draw none): an arrow, or a fingertip on the phone. */
const addPointer = (ctx, touch) =>
  ctx.addInitScript((touch) => {
    addEventListener("DOMContentLoaded", () => {
      const el = document.createElement("div");
      el.id = "demo-cursor";
      el.innerHTML = touch
        ? `<div style="width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgba(255,255,255,.35);border:2px solid rgba(255,255,255,.85)"></div>`
        : `<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
      Object.assign(el.style, {
        position: "fixed",
        left: "0",
        top: "0",
        zIndex: "2147483647",
        pointerEvents: "none",
        transform: touch ? "translate(195px, 900px)" : "translate(700px, 420px)",
        transition: "transform 700ms cubic-bezier(.3,.7,.3,1)",
      });
      document.body.append(el);
    });
  }, touch);
/** Shows CLI names as "your CLI": the demo names no product. */
const addNameSwap = (ctx) =>
  ctx.addInitScript(() => {
    const swap = (root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.includes("Muse Code")) n.nodeValue = n.nodeValue.replaceAll("Muse Code", "Your CLI");
    };
    addEventListener("DOMContentLoaded", () => {
      swap(document.body);
      new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => (n.nodeType === 3 ? swap(n.parentNode ?? document.body) : n.nodeType === 1 && swap(n))))).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
  });
await addPointer(context, false);
await addNameSwap(context);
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

// The fake computer: paired like `myrel-runner pair`, then playing the thread agents' CLI. It offers
// the one CLI without a logo, and the pictures name it only as "your CLI" (see hideNames).
const { code } = await api("/api/runners/pairing", { method: "POST" });
const paired = await api("/api/runner/pair", { method: "POST", body: { code, name: "Ada's laptop", hostname: "adas-laptop", platform: "linux" } });
const ws = new WebSocket(`${WEB.replace(/^http/, "ws")}/api/runner/connect`, { headers: { authorization: `Bearer ${paired.token}` } });
const send = (frame) => ws.send(JSON.stringify(frame));
let welcomed = false;
const turns = new Map();
ws.addEventListener("message", async (e) => {
  const frame = JSON.parse(e.data);
  if (frame.type === "welcome") welcomed = true;
  if (frame.type !== "task.start" || !frame.agent) return;
  let rpc = 0;
  const tool = async (name, args) => {
    const res = await fetch(`${WEB}${frame.agent.mcpPath}`, {
      method: "POST",
      headers: { authorization: `Bearer ${frame.agent.token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }),
    });
    const out = await res.json();
    if (out.result?.isError) throw new Error(`${name}: ${out.result.content[0].text}`);
  };
  const known = turns.get(frame.threadId);
  const play = known?.play ?? PLAYS.find((p) => frame.prompt.includes(p.ask));
  const turn = known ? known.turn + 1 : 0;
  turns.set(frame.threadId, { play, turn });
  try {
    await play?.turns[turn]?.(tool);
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
  hostname: "adas-laptop",
  platform: "linux",
  folders: [
    { path: "/home/ada/code/acme-web", name: "acme-web" },
    { path: "/home/ada/code/billing", name: "billing" },
  ],
  clis: [{ id: "muse", version: "1.0.0" }],
  features: ["folders", "cancel", "agent", "agent-clis", "settings", "update"],
  settings: { access: "auto", worktrees: true, autoUpdate: true, remote: true },
  updates: "service",
  running: [],
});
await until(() => welcomed, "the runner's welcome");

// Two projects on the computer's folders; the billing one already has a thread waiting for a review.
const projectIds = {};
for (const [name, folder] of [[BILLING, "/home/ada/code/billing"], [WEBSITE, "/home/ada/code/acme-web"]]) {
  const { project } = await api("/api/projects", { method: "POST", body: { name } });
  projectIds[name] = project.id;
  await until(async () => {
    try {
      await api(`/api/projects/${project.id}/workspace`, { method: "PUT", body: { runnerId: paired.runner.id, path: folder, cli: "muse" } });
      return true;
    } catch {
      return false;
    }
  }, `${name}'s folder`);
}
await page.goto(`${WEB}/projects/${projectIds[BILLING]}`);
const projectComposer = page.getByPlaceholder("Give Myrel a task");
await projectComposer.fill(RELEASE);
await projectComposer.press("Enter");
await page.getByText("Release notes v2.3").first().waitFor({ timeout: 30_000 });
await until(() => [...turns.values()].some((t) => t.play?.ask === RELEASE), "the release notes thread");
await sleep(3000);

await page.goto(`${WEB}/`);
await page.waitForLoadState("networkidle");

/** The page recorded: the web app's home, or the mobile app signed in on a phone-sized page. */
let screen = page;
if (MOBILE) {
  const phone = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1, colorScheme: "dark", locale: "en-US", timezoneId: "UTC", hasTouch: true, isMobile: true });
  await addPointer(phone, true);
  await addNameSwap(phone);
  // Bringing a button into view to tap it scrolls the web build's frames, which a phone's never
  // scroll, and its upside-down home list loses its place as messages come in: both are held still.
  await phone.addInitScript(() =>
    setInterval(() => {
      for (const el of document.querySelectorAll("div")) {
        if (!el.scrollTop) continue;
        const style = getComputedStyle(el);
        if (style.overflowY === "hidden" || (location.pathname === "/" && style.transform.includes("-1"))) el.scrollTop = 0;
      }
    }, 30),
  );
  // A phone draws no focus ring around the text being typed.
  await phone.addInitScript(() =>
    addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "textarea:focus, input:focus { outline: none !important; }" }))),
  );
  screen = await phone.newPage();
  await screen.goto(`${MOBILE}/`);
  await screen.getByPlaceholder("Email").fill(email);
  await screen.getByPlaceholder("Password").fill("correct-horse-battery-staple");
  await screen.getByText("Sign in", { exact: true }).last().click();
  // The web build draws the empty chat's intro upside down, so the first question is asked
  // before the recording starts.
  const composer = screen.getByPlaceholder("Ask about your projects, or @ a project…");
  await composer.fill(ASK_STATUS);
  await screen.locator('[aria-label="Send"]').last().click();
  await screen.getByText("is ready for your review").first().waitFor({ timeout: 30_000 });
}
await sleep(1500);

/** Screenshots taken back to back while recording, each with when it was taken. */
const frames = [];
let recording = false;
let fast = false;
let recorder;
const record = () => {
  recording = true;
  recorder = (async () => {
    while (recording) {
      frames.push({ png: await screen.screenshot(), at: Date.now(), fast });
      if (fast) await sleep(600);
    }
  })();
};
/** Waits for the work to move on, played faster in the picture: a frame now and then, shown briefly. */
const fastForward = async (wait) => {
  fast = true;
  try {
    await wait();
  } finally {
    fast = false;
  }
};
const stop = async () => {
  recording = false;
  await recorder;
};
const pointAt = async (locator) => {
  if (!MOBILE) await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  await screen.evaluate(([x, y]) => {
    const el = document.getElementById("demo-cursor");
    if (el) el.style.transform = `translate(${x}px, ${y}px)`;
  }, [box.x + box.width / 2, box.y + box.height / 2]);
  await sleep(900);
};

const composer = screen.getByPlaceholder("Ask about your projects, or @ a project…");
/** Sends what was typed: Enter on the web, the send button in the app, where Enter starts a new line. */
const submit = async () => {
  if (!MOBILE) return composer.press("Enter");
  const button = screen.locator('[aria-label="Send"]').last();
  await pointAt(button);
  await button.click();
};
record();
await sleep(1500);
await pointAt(composer);
await composer.click();
if (!MOBILE) {
  await composer.pressSequentially(ASK_STATUS, { delay: 45 });
  await submit();
  await screen.getByText("is ready for your review").first().waitFor({ timeout: 30_000 });
  await sleep(2500);
}
await composer.pressSequentially(ASK_WORK, { delay: 40 });
await submit();
// The card proposing what to send, and its Send button.
const card = MOBILE ? screen.getByText(FORWARD, { exact: true }).last() : screen.locator("div.rounded-xl", { hasText: `Send to ${WEBSITE}` }).last();
await card.waitFor({ timeout: 30_000 });
const sendButton = MOBILE ? screen.getByText("Send", { exact: true }).last() : card.getByRole("button", { name: "Send", exact: true });
await sleep(2200);
await pointAt(sendButton);
await sendButton.click();
const option = screen.getByRole("button", { name: new RegExp(PICK) }).first();
await fastForward(() => option.waitFor({ timeout: 60_000 }));
await sleep(2500);
await pointAt(option);
await option.click();
// The home page asks for news every few seconds; wait until its status card and the Ongoing list
// show the thread done.
const track = MOBILE ? screen.getByText("Done", { exact: true }) : screen.locator("div.rounded-xl", { hasText: `${WEBSITE} coordinator` }).getByText("Done", { exact: true });
await fastForward(async () => {
  await until(() => finished, "the signup thread to finish", 600);
  await until(async () => (await track.count()) > 0, "the home page to show the thread done", 600);
  await until(async () => !/\d\/4/.test((await screen.locator("body").textContent()) ?? ""), "the Ongoing list to catch up", 600);
});
await sleep(3000);
const open = MOBILE ? screen.getByRole("link", { name: new RegExp(TITLE) }).last() : screen.getByRole("link", { name: TITLE }).last();
await pointAt(open);
await open.click();
await screen.getByText("How should I fix the country picker?").first().waitFor({ timeout: 30_000 });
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
  else merged.push({ hash, png: frames[i].png, ms, fast: frames[i].fast });
}
const delays = merged.map((f, i) => Math.round(Math.min(f.ms, i === merged.length - 1 ? 4000 : f.fast ? 300 : 2500) / 10) * 10 || 10);
await sharp(merged.map((f) => f.png), { join: { animated: true }, limitInputPixels: false })
  .gif({ delay: delays, loop: 0, effort: 10, colours: 128, dither: 0.6, interFrameMaxError: 0, interPaletteMaxError: 48 })
  .toFile(OUT);
const meta = await sharp(OUT, { animated: true, limitInputPixels: false }).metadata();
console.log(`saved ${OUT}: ${meta.pages} frames, ${((await readFile(OUT)).length / 1e6).toFixed(1)} MB, ${(delays.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s`);

ws.close();
await browser.close();
fakeModel.close();
