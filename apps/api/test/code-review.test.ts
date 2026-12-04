import type { Message } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env as testEnv } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { cloudReviewerCli, formatReviewCard, reviewNote, reviewStatus } from "../src/checks/review";
import { ciHoldNote, trackPullRequest } from "../src/github/pulls";
import { agentProject, api, closeRunners, mcp, signUp, type Turn, until } from "./fake-agent";
import { fakeGithub } from "./fake-github";

// The GitHub settings are secrets (src/env.d.ts), which the generated test Env does not list.
const env = testEnv as Env;

afterEach(() => closeRunners());

async function toolNames(turn: Turn): Promise<string[]> {
  const res = (await (await mcp(turn.start, { jsonrpc: "2.0", id: 99, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
  return res.result.tools.map((t) => t.name);
}

async function signWebhook(body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-webhook-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return `sha256=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function hook(event: string, payload: unknown) {
  const body = JSON.stringify({ repository: { id: 7, full_name: "acme/app" }, installation: { id: 42 }, ...(payload as object) });
  const res = await api("/api/github/webhook", { method: "POST", body, headers: { "x-github-event": event, "x-hub-signature-256": await signWebhook(body) } });
  expect(res.status).toBe(200);
}

/** Connects GitHub (installation 42) for the person and acme/app to the project. */
async function connectRepo(token: string, projectId: string) {
  const start = await api(`/api/github/connect?returnTo=${encodeURIComponent("/projects/x")}&mode=install`, { token, redirect: "manual" });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  await api(`/api/github/callback?code=good-code&installation_id=42&setup_action=install&state=${encodeURIComponent(state)}`, { token, redirect: "manual" });
  const res = await api(`/api/projects/${projectId}/repos`, { method: "POST", token, body: JSON.stringify({ installationId: 42, repoId: 7 }) });
  expect(res.status).toBeLessThan(300);
}

const runs = (conclusion: string | null) => ({
  check_runs: [{ name: "test", status: conclusion ? "completed" : "in_progress", conclusion }],
  statuses: [],
});

/** A pull request of acme/app on the fake GitHub, at `sha`. */
function fakePull(sha: string) {
  const number = 1000 + Math.floor(Math.random() * 1e6);
  const url = `https://github.com/acme/app/pull/${number}`;
  const pull = (head: string) => ({
    number,
    html_url: url,
    title: "Fix login",
    state: "open",
    draft: false,
    merged: false,
    head: { sha: head, ref: "myrel/fix-login" },
    base: { ref: "main" },
    mergeable: true,
  });
  fakeGithub.pulls[`acme/app#${number}`] = pull(sha);
  return { number, url, pull, move: (head: string) => (fakeGithub.pulls[`acme/app#${number}`] = pull(head)) };
}

/** A thread of the project, started with its first turn, asked for by the signed-in person. */
async function startThread(token: string, projectId: string, title: string, beforeStart: (threadId: string) => Promise<void>) {
  const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
  const projectAgent = await getAgentByName(env.PROJECT_AGENT, projectId);
  const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: title });
  const thread = await projectAgent.createThread(root.id, title);
  await beforeStart(thread.id);
  await (await getAgentByName(env.THREAD_AGENT, thread.id)).start({ projectId, threadId: thread.id, brief: title });
  return thread;
}

describe("code review rules", () => {
  it("needs changes while a high or medium finding is open, and reviews in the cloud with another harness", () => {
    expect(reviewStatus([])).toBe("passed");
    expect(reviewStatus([{ severity: "low", problem: "a note" }])).toBe("passed");
    expect(reviewStatus([{ severity: "medium", problem: "risky" }])).toBe("changes");
    expect(cloudReviewerCli("opencode", "opencode")).toBe("claude");
    expect(cloudReviewerCli("claude", "opencode")).toBe("opencode");
    expect(cloudReviewerCli(null, "codex")).toBe("codex");
  });

  it("shows findings by severity on the card and says what to do after the last round", () => {
    const card = {
      round: 2,
      status: "changes" as const,
      pr: "acme/app#12",
      url: "https://github.com/acme/app/pull/12",
      sha: "abcdef1234",
      reviewer: "Codex",
      findings: [
        { severity: "low" as const, problem: "Name could be clearer." },
        { severity: "high" as const, file: "src/a.ts", line: 4, problem: "Crashes on an empty list.", fix: "Return early." },
      ],
    };
    const tr = formatReviewCard(card, true);
    expect(tr).toContain("**Kod incelemesi · tur 2/2**");
    expect(tr).toContain("🔴 1 düzeltilecek bulgu.");
    expect(tr.indexOf("**Yüksek** `src/a.ts:4`")).toBeLessThan(tr.indexOf("**Düşük**"));
    expect(formatReviewCard({ ...card, status: "passed", findings: [] }, false)).toContain("✅ Nothing to fix.");
    const note = reviewNote(card);
    expect(note).toContain("Code review round 2 of acme/app#12 at abcdef1 (Codex): changes needed.");
    expect(note).toContain("[high] `src/a.ts:4` Crashes on an empty list. Fix: Return early.");
    expect(note).toContain("last of 2 automatic rounds");
  });

  it("says which pull requests hold the thread and why", () => {
    const note = ciHoldNote([
      { pr: "acme/app#1", url: "u", branch: "a", state: "failure", failed: ["test"] },
      { pr: "acme/app#2", url: "u", branch: "b", state: "pending", failed: [], notStarted: true },
    ]);
    expect(note).toContain("acme/app#1 (branch a): CI is red (test).");
    expect(note).toContain("acme/app#2 (branch b): CI has not started yet");
    expect(note).toContain("Myrel wakes you once CI passes");
  });
});

describe("CI gate", () => {
  it("holds resolve while CI runs or is red, and wakes the thread once it passes", { timeout: 60_000 }, async () => {
    const token = await signUp();
    const turns: Turn[] = [];
    const out: string[] = [];
    let coderThread = "";
    const { project, close } = await agentProject(token, async (turn) => {
      if (turn.threadId !== coderThread) return;
      turns.push(turn);
      out.push((await turn.call("resolve_thread")).text);
    });
    await connectRepo(token, project.id);
    const sha = `gate-${crypto.randomUUID()}`;
    const { number, url } = fakePull(sha);
    fakeGithub.checks[sha] = runs(null);
    const thread = await startThread(token, project.id, "Login", async (threadId) => {
      coderThread = threadId;
      await trackPullRequest(env, project.id, threadId, url);
    });

    await until(() => out[0], "the first turn");
    expect(out[0]).toContain(`acme/app#${number} (branch myrel/fix-login): CI is still running.`);

    // CI fails: the failure wakes the thread, and resolving is still held.
    fakeGithub.checks[sha] = runs("failure");
    await hook("check_run", {
      action: "completed",
      check_run: { id: 77, name: "test", head_sha: sha, conclusion: "failure", check_suite: { head_branch: "myrel/fix-login" } },
    });
    await until(() => out[1], "the turn with the failure");
    expect(turns[1]!.prompt).toContain("failing CI on its latest commit");
    expect(out[1]).toContain("CI is red (test)");

    // CI passes: the thread wakes once and finishes.
    fakeGithub.checks[sha] = runs("success");
    await hook("check_run", { action: "completed", check_run: { head_sha: sha } });
    await until(() => out[2], "the turn after CI passed");
    expect(turns[2]!.prompt).toContain("passed CI on its latest commit");
    expect(out[2]).toBe("Thread resolved.");
    await until(async () => (await (await getAgentByName(env.PROJECT_AGENT, project.id)).getThread(thread.id))?.resolved, "the thread to be resolved");
    close();
  });

  it("holds a commit whose CI has not started yet, then lets it go when none comes", { timeout: 60_000 }, async () => {
    const token = await signUp();
    const out: string[] = [];
    const turns: Turn[] = [];
    let coderThread = "";
    const { project, close } = await agentProject(token, async (turn) => {
      if (turn.threadId !== coderThread) return;
      turns.push(turn);
      out.push((await turn.call("resolve_thread")).text);
    });
    await connectRepo(token, project.id);
    const sha = `fresh-${crypto.randomUUID()}`;
    const { url } = fakePull(sha);
    // Pushed just now, no check run yet, in a repository whose base branch runs CI.
    fakeGithub.commitDates[sha] = new Date().toISOString();
    fakeGithub.checks.main = runs("success");
    const thread = await startThread(token, project.id, "Docs", async (threadId) => {
      coderThread = threadId;
      await trackPullRequest(env, project.id, threadId, url);
    });
    await until(() => out[0], "the first turn");
    expect(out[0]).toContain("CI has not started yet on the latest commit");

    // No check run ever came: the recheck finds nothing holding it and wakes the thread.
    fakeGithub.commitDates[sha] = new Date(Date.now() - 600_000).toISOString();
    // A running turn looks again itself, so the recheck is asked until the first turn has ended.
    const agent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await until(async () => {
      if (!out[1]) await agent.ciRecheck();
      return out[1];
    }, "the turn after the recheck");
    expect(turns[1]!.prompt).toContain("Nothing holds the work on CI any more");
    expect(out[1]).toBe("Thread resolved.");
    close();
  });
});

describe("automatic code review", () => {
  it("reviews each green commit with another CLI, at most two rounds, and hands the findings back", { timeout: 90_000 }, async () => {
    const token = await signUp();
    const coder: Turn[] = [];
    const reviewers: Turn[] = [];
    const out: Record<string, string> = {};
    let coderThread = "";
    const { project, close } = await agentProject(
      token,
      async (turn) => {
        if (turn.threadId === coderThread) {
          coder.push(turn);
          out[`coder${coder.length}`] = (await turn.call("resolve_thread")).text;
          return;
        }
        reviewers.push(turn);
        const n = reviewers.length;
        out[`tools${n}`] = (await toolNames(turn)).join(",");
        const id = /Review id: (chk_\w+)/.exec(turn.prompt)![1]!;
        const findings = n === 1 ? [{ severity: "high", file: "src/login.ts", line: 9, problem: "The session is never saved.", fix: "Await save()." }] : [];
        out[`submit${n}`] = (await turn.call("submit_code_review", { review_id: id, findings, summary: n === 1 ? "One bug." : "Looks right." })).text;
        out[`again${n}`] = (await turn.call("submit_code_review", { review_id: id, findings: [] })).text;
        await turn.call("resolve_thread");
      },
      { features: ["folders", "cancel", "agent", "agent-clis", "skills"], cli: "claude", clis: ["codex"] },
    );
    await connectRepo(token, project.id);
    const set = await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token, body: JSON.stringify({ codeReview: true }) });
    expect(((await set.json()) as { settings: { codeReview: boolean } }).settings.codeReview).toBe(true);
    const sha1 = `r1-${crypto.randomUUID()}`;
    const { number, url, pull, move } = fakePull(sha1);
    fakeGithub.checks[sha1] = runs(null);
    const thread = await startThread(token, project.id, "Login fix", async (threadId) => {
      coderThread = threadId;
      await trackPullRequest(env, project.id, threadId, url);
    });
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    await until(() => out.coder1, "the coder's first turn");
    expect(out.coder1).toContain("CI is still running");

    // CI passes: a reviewer with the other CLI reads the commit, and the coder hears the findings.
    fakeGithub.checks[sha1] = runs("success");
    await hook("check_run", { action: "completed", check_run: { head_sha: sha1 } });
    await until(() => out.again1, "the first reviewer");
    expect(reviewers[0]!.start.cli).toBe("codex");
    expect(reviewers[0]!.prompt).toContain(`acme/app#${number}`);
    expect(reviewers[0]!.prompt).toContain(`git checkout --detach ${sha1}`);
    expect(reviewers[0]!.prompt).toContain("never write on GitHub");
    expect(out.tools1).toContain("submit_code_review");
    expect(out.tools1).not.toContain("request_visual_check");
    expect(out.submit1).toContain("Handed in: changes needed");
    expect(out.again1).toContain("already handed in");
    const reviewerThread = await projectAgent.getThread(reviewers[0]!.threadId);
    expect(reviewerThread).toMatchObject({ parentId: thread.id });
    await until(async () => (await projectAgent.getThread(reviewers[0]!.threadId))?.label === "check:failed", "the reviewer's verdict on its row");

    await until(() => out.coder2, "the coder's turn with the findings");
    expect(coder[1]!.prompt).toContain(`Code review round 1 of acme/app#${number}`);
    expect(coder[1]!.prompt).toContain("The session is never saved.");
    expect(coder[1]!.prompt).toContain("push to the same branch");
    const cards = async () =>
      (await projectAgent.getMessagesAfter(0, 500)).messages.filter((m: Message) => m.threadId === thread.id && m.body.includes("Code review · round"));
    expect((await cards())[0]!.body).toContain("🔴 1 finding to fix.");
    expect((await cards())[0]!.body).toContain("`src/login.ts:9`");

    // The fix is pushed and passes CI: round 2 finds nothing, and the coder finishes.
    const sha2 = `r2-${crypto.randomUUID()}`;
    move(sha2);
    fakeGithub.checks[sha2] = runs("success");
    await hook("pull_request", { action: "synchronize", pull_request: pull(sha2) });
    await hook("check_run", { action: "completed", check_run: { head_sha: sha2 } });
    await until(() => out.again2, "the second reviewer");
    expect(reviewers[1]!.prompt).toContain("round 2 of 2");
    expect(out.submit2).toContain("Handed in: passed");
    await until(() => out.coder3, "the coder's turn after round 2");
    expect(coder[2]!.prompt).toContain("passed.");
    expect(out.coder3).toBe("Thread resolved.");
    expect((await cards()).map((m: Message) => m.body.split("\n")[2])).toEqual(["🔴 1 finding to fix.", "✅ Nothing to fix."]);

    // A third green commit gets no automatic round without a person's word.
    const sha3 = `r3-${crypto.randomUUID()}`;
    move(sha3);
    fakeGithub.checks[sha3] = runs("success");
    await hook("pull_request", { action: "synchronize", pull_request: pull(sha3) });
    await hook("check_run", { action: "completed", check_run: { head_sha: sha3 } });
    expect(reviewers).toHaveLength(2);
    expect(await cards()).toHaveLength(2);
    close();
  });
});
