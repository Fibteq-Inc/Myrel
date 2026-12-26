import { formatDecision, formatPlan, type Message, type SharedThread, type SharePreview, sharedEntries, type Thread } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { agentProject, api, signUp } from "./fake-agent";

const OPTIONS = [
  { label: "Yes", consequence: "" },
  { label: "No", consequence: "" },
];

async function setup() {
  const token = await signUp("Ayşe");
  const { user } = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
  const { project } = await agentProject(token, async () => {});
  const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
  const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: user.id, body: "Write the report" });
  await agent.sendMessage({ threadId: null, authorKind: "user", authorId: user.id, body: "Another ask in the chat" });
  const thread = (await agent.createThread(root.id, "Report")) as Thread;
  const say = (authorKind: "user" | "agent" | "system", body: string) =>
    agent.sendMessage({ threadId: thread.id, authorKind, authorId: authorKind === "user" ? user.id : "agent", body });
  const path = `/api/projects/${project.id}/threads/${thread.id}/share`;
  const share = async (as = token) => {
    const { upTo } = (await (await api(`${path}/preview`, { token: as })).json()) as SharePreview;
    return api(path, { method: "PUT", token: as, body: JSON.stringify({ upTo }) });
  };
  const open = (link: string, as?: string) => api(`/api/shared/${link}`, { token: as });
  const getThread = async () => (await agent.getThread(thread.id)) as Thread;
  return { token, me: user.id, project, agent, thread, say, path, share, open, getThread };
}

/** Adds an account to the project. */
async function join(projectId: string, name: string, role: "admin" | "member") {
  const token = await signUp(name);
  const { user } = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
  await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)").bind(projectId, user.id, role).run();
  return { token, id: user.id };
}

describe("a thread's read-only link", () => {
  it("shows someone outside the project what was said, as of when it was shared", async () => {
    const s = await setup();
    await s.say("agent", "Here is a draft.");
    await s.say("agent", formatPlan("Plan\n✱ secret step"));
    await s.say("system", "The computer srv-1 is offline.");
    const res = await s.share();
    expect(res.status).toBe(200);
    const { token: link } = (await res.json()) as { token: string };
    expect(link).toMatch(/^[0-9a-f]{64}$/);
    await s.say("user", "Written afterwards");

    const stranger = await signUp("Başka");
    const opened = await s.open(link, stranger);
    expect(opened.status).toBe(200);
    expect(opened.headers.get("x-robots-tag")).toContain("noindex");
    const text = await opened.text();
    const shared = JSON.parse(text) as SharedThread;
    expect(shared.title).toBe("Report");
    expect(shared.entries.map((e) => [e.from, e.name, e.body])).toEqual([
      ["person", "Ayşe", "Write the report"],
      ["myrel", null, "Here is a draft."],
    ]);
    // Nothing that names the project, the thread or the account.
    for (const hidden of [s.project.id, s.thread.id, s.me, "secret step", "srv-1", "Another ask"]) expect(text).not.toContain(hidden);

    // Only signed-in people.
    expect((await s.open(link)).status).toBe(401);
    expect((await s.open("0".repeat(64), stranger)).status).toBe(404);

    // Updating brings the rest under the same link.
    expect(((await (await s.share()).json()) as { token: string }).token).toBe(link);
    const later = (await (await s.open(link, stranger)).json()) as SharedThread;
    expect(later.entries.at(-1)?.body).toBe("Written afterwards");
  });

  it("leaves out what came in after the preview", async () => {
    const s = await setup();
    const { upTo } = (await (await api(`${s.path}/preview`, { token: s.token })).json()) as SharePreview;
    await s.say("user", "Not seen in the preview");
    const { token: link } = (await (await api(s.path, { method: "PUT", token: s.token, body: JSON.stringify({ upTo }) })).json()) as { token: string };
    expect(await (await s.open(link, s.token)).text()).not.toContain("Not seen");
  });

  it("ends at once, and sharing again makes another link", async () => {
    const s = await setup();
    const { token: first } = (await (await s.share()).json()) as { token: string };
    expect((await s.getThread()).share).toMatchObject({ by: s.me, byName: "Ayşe" });
    // Members see that it is shared, not the link itself.
    expect(JSON.stringify(await s.getThread())).not.toContain(first);
    expect((await api(s.path, { method: "DELETE", token: s.token })).status).toBe(204);
    expect((await s.getThread()).share).toBeNull();
    expect((await s.open(first, s.token)).status).toBe(404);
    const { token: second } = (await (await s.share()).json()) as { token: string };
    expect(second).not.toBe(first);
    expect((await s.open(first, s.token)).status).toBe(404);
    expect((await s.open(second, s.token)).status).toBe(200);
  });

  it("is for the person the thread works for and the owner and admins", async () => {
    const s = await setup();
    const member = await join(s.project.id, "Üye", "member");
    const admin = await join(s.project.id, "Yönetici", "admin");
    const stranger = await signUp("Başka");
    await s.share();
    for (const [as, status] of [[member.token, 403], [stranger, 404]] as const) {
      expect((await api(s.path, { token: as })).status).toBe(status);
      expect((await api(`${s.path}/preview`, { token: as })).status).toBe(status);
      expect((await api(s.path, { method: "PUT", token: as, body: JSON.stringify({ upTo: 99 }) })).status).toBe(status);
      expect((await api(s.path, { method: "DELETE", token: as })).status).toBe(status);
    }
    expect((await api(s.path, { token: admin.token })).status).toBe(200);
    // Writing in someone's thread does not make it theirs to share; their own thread is.
    await s.agent.threadWorksFor(s.thread.id, member.id);
    expect((await api(s.path, { token: member.token })).status).toBe(403);
    const root = await s.agent.sendMessage({ threadId: null, authorKind: "user", authorId: member.id, body: "Mine" });
    const own = (await s.agent.createThread(root.id, "Mine")) as Thread;
    expect((await api(`/api/projects/${s.project.id}/threads/${own.id}/share/preview`, { token: member.token })).status).toBe(200);
  });

  it("ends with archiving, also after the project is restored, and with deleting", async () => {
    const s = await setup();
    const { token: link } = (await (await s.share()).json()) as { token: string };
    const archive = (archived: boolean) => api(`/api/projects/${s.project.id}/archive`, { method: "PUT", token: s.token, body: JSON.stringify({ archived }) });
    expect((await archive(true)).status).toBe(200);
    expect((await s.open(link, s.token)).status).toBe(404);
    expect((await api(s.path, { method: "PUT", token: s.token, body: JSON.stringify({ upTo: 99 }) })).status).toBe(409);
    expect((await archive(false)).status).toBe(200);
    expect((await s.open(link, s.token)).status).toBe(404);
    const { token: next } = (await (await s.share()).json()) as { token: string };
    expect((await s.open(next, s.token)).status).toBe(200);
    expect((await api(`/api/projects/${s.project.id}`, { method: "DELETE", token: s.token })).status).toBe(204);
    expect((await s.open(next, s.token)).status).toBe(404);
  });
});

describe("sharedEntries", () => {
  const message = (id: string, authorKind: Message["authorKind"], body: string, more: Partial<Message> = {}) =>
    ({ id, projectId: "p", threadId: "t", authorKind, authorId: "u1", body, seq: 1, createdAt: "2026-12-25T10:00:00.000Z", ...more }) as Message;

  it("keeps an agent's question with its answer and drops the cards Myrel acts on", () => {
    const entries = sharedEntries([
      message("m1", "agent", `Two ways.\n\n${formatDecision({ question: "Ship it?", options: OPTIONS, fromAgent: true })}`),
      message("m2", "user", "Yes", { pick: { messageId: "m1", card: 0 } }),
      message("m3", "agent", `Run rm -rf /srv/secret on box-7?\n\n${formatDecision({ question: "Allow it?", options: OPTIONS })}`),
      message("m4", "user", "No", { pick: { messageId: "m3", card: 0 } }),
      message("m5", "agent", "Passed on.", { relay: { kind: "note", threadId: "t", note: "secret note" } as never }),
      message("m6", "agent", "", { artifacts: [{ artifactId: "a", version: 1, title: "Report" }] as never }),
      message("m7", "user", "", { attachments: [{ path: "private/dir/a.pdf", name: "a.pdf", size: 1, contentType: "application/pdf" }] }),
    ]);
    expect(entries.map((e) => [e.body, e.files, e.questions])).toEqual([
      ["Two ways.", [], [{ question: "Ship it?", answer: "Yes" }]],
      ["", ["Report"], []],
      ["", ["a.pdf"], []],
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/secret|private/);
  });
});
