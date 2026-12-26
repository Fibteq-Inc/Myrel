import { createDb, schema } from "@myrel/db";
import type { CliSession, CliSessionList, Message, ServerToRunner } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { agentProject, api, FOLDER, signUp, until } from "./fake-agent";

const SESSION: CliSession = { id: "00000000-0000-4000-8000-000000000001", title: "Fix the login page", at: "2026-12-24T10:00:00.000Z", branch: "login" };

/** A project on a computer that has one session of its owner in the project's folder. */
async function setup(features = ["folders", "cancel", "agent", "cli-sessions"]) {
  const token = await signUp();
  const { user } = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
  const p = await agentProject(token, async (turn) => void (await turn.call("reply", { text: "The login page is half done." })), { features });
  const asked: Extract<ServerToRunner, { type: "sessions.list" }>[] = [];
  p.ws.addEventListener("message", (e) => {
    const frame = JSON.parse(e.data as string) as ServerToRunner;
    if (frame.type !== "sessions.list") return;
    asked.push(frame);
    p.send({ type: "sessions", requestId: frame.requestId, sessions: [SESSION] });
  });
  const path = `/api/projects/${p.project.id}/cli-sessions`;
  const list = (as = token, runner = p.runnerId) => api(`${path}?runner=${runner}`, { token: as });
  const start = (body: object = {}, as = token) =>
    api(path, { method: "POST", token: as, body: JSON.stringify({ runnerId: p.runnerId, sessionId: SESSION.id, language: "tr", ...body }) });
  return { ...p, token, me: user.id, asked, list, start, agent: await getAgentByName(env.PROJECT_AGENT, p.project.id) };
}

describe("the person's own Claude Code sessions", () => {
  it("shows them to the computer's owner only", async () => {
    const s = await setup();
    const res = await s.list();
    expect(((await res.json()) as CliSessionList).sessions).toEqual([SESSION]);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(s.asked[0]!.folder).toBe(FOLDER);
    const stranger = await signUp("Başka");
    expect((await s.list(stranger)).status).toBe(404);
    // Nor to another member, whatever their role.
    const other = (await (await api("/api/auth/get-session", { token: stranger })).json()) as { user: { id: string } };
    await createDb(env.DB).insert(schema.projectMembers).values({ projectId: s.project.id, userId: other.user.id, role: "admin", createdAt: new Date() });
    expect((await s.list(stranger)).status).toBe(404);
    expect((await s.start({}, stranger)).status).toBe(404);
    expect(s.asked).toHaveLength(1);
  });

  it("continues one as a thread on that computer, without telling what it was about", async () => {
    const s = await setup();
    const res = await s.start({ note: "Testleri de yaz" });
    expect(res.status).toBe(200);
    const { threadId } = (await res.json()) as { threadId: string };
    const thread = (await s.agent.getThread(threadId))!;
    expect(thread).toMatchObject({ title: "Claude Code oturumu", cli: { id: "claude", by: "person", account: "default" }, runner: { id: s.runnerId, by: "person" } });
    await until(() => s.turns.length >= 1, "the turn", 400);
    expect(s.turns[0]!.start.session).toEqual({ id: SESSION.id });
    expect(s.turns[0]!.prompt).toContain("Your session here is a copy of theirs");
    await until(async () => (await s.agent.getThread(threadId))?.status !== "working", "the turn to end", 400);
    const { messages } = (await s.agent.getMessagesAfter(0, 500)) as { messages: Message[] };
    expect(messages.find((m) => m.id === thread.rootMessageId)).toMatchObject({ authorId: s.me, body: "Bilgisayarımdaki bir Claude Code oturumunu burada sürdür.\n\nTestleri de yaz" });
    // What the person typed in the terminal is nowhere in the project.
    expect(JSON.stringify([thread, messages])).not.toContain(SESSION.title);
  });

  it("starts nothing for a session the computer no longer has, or a runner too old for it", async () => {
    const s = await setup();
    expect((await s.start({ sessionId: "00000000-0000-4000-8000-000000000002" })).status).toBe(404);
    expect((await s.start({ sessionId: "../../etc/passwd" })).status).toBe(400);
    const old = await setup(["folders", "cancel", "agent"]);
    const res = await old.list();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toContain("Update myrel-runner");
    expect((await old.start()).status).toBe(409);
    expect([...(await s.agent.listThreads()), ...(await old.agent.listThreads())]).toEqual([]);
  });
});
