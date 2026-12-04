import { type ConversationOutline, type ConversationPage, type ConversationSearch, type Message, type Project, ServerEvent } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function setUp() {
  const signUp = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
  });
  const token = signUp.headers.get("set-auth-token")!;
  const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Paging" }) });
  const { project } = (await res.json()) as { project: Project };
  return { token, project, agent: await getAgentByName(env.PROJECT_AGENT, project.id) };
}

describe("conversation paging", () => {
  it("syncs only the project chat's newest messages when asked for recent ones, and says how far it caught up", async () => {
    const { token, project, agent } = await setUp();
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: "start" });
    const thread = await agent.createThread(root.id, "Work");
    for (let i = 0; i < 4; i++) await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: `chat ${i}` });
    const inThread = await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "a", body: "working" });

    const res = await api(`/api/projects/${project.id}/ws?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket" } });
    const ws = res.webSocket!;
    const result = new Promise<Extract<ServerEvent, { type: "sync.result" }>>((resolve) =>
      ws.addEventListener("message", (e) => {
        const event = ServerEvent.parse(JSON.parse(e.data as string));
        if (event.type === "sync.result") resolve(event);
      }),
    );
    ws.accept();
    ws.send(JSON.stringify({ type: "sync", afterSeq: 0, all: true, recent: 3 }));
    const sync = await result;
    expect(sync.messages.map((m) => m.body)).toEqual(["chat 1", "chat 2", "chat 3"]);
    expect(sync.windows).toEqual([{ threadId: null, hasEarlier: true }]);
    expect(sync.hasMore).toBe(false);
    // The thread's message is newer than the chat's newest: the client is caught up past it anyway.
    expect(sync.lastSeq).toBe(inThread.seq);
    expect(sync.threads.map((t) => t.id)).toEqual([thread.id]);
    ws.close();
  });

  it("pages a thread from its newest message back, with the message it opened from on its oldest page", async () => {
    const { token, project, agent } = await setUp();
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: "start" });
    const thread = await agent.createThread(root.id, "Work");
    const sent: Message[] = [];
    for (let i = 0; i < 5; i++) sent.push(await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "a", body: `t${i}` }));

    const newest = await agent.getConversationPage(thread.id, null, 3);
    expect(newest.messages.map((m) => m.body)).toEqual(["t2", "t3", "t4"]);
    expect(newest.hasEarlier).toBe(true);
    expect(newest.root).toBeUndefined();

    const page = (await (
      await api(`/api/projects/${project.id}/messages?conversation=${thread.id}&before=${sent[2]!.seq}&limit=3`, { token })
    ).json()) as ConversationPage;
    expect(page.messages.map((m) => m.body)).toEqual(["t0", "t1"]);
    expect(page.hasEarlier).toBe(false);
    expect(page.root?.id).toBe(root.id);

    const chat = (await (await api(`/api/projects/${project.id}/messages?conversation=chat`, { token })).json()) as ConversationPage;
    expect(chat.messages.map((m) => m.id)).toEqual([root.id]);
    expect((await api(`/api/projects/${project.id}/messages?conversation=nope`, { token })).status).toBe(400);
  });

  it("pages down to an older message in one go for a jump to it", async () => {
    const { token, project, agent } = await setUp();
    const sent: Message[] = [];
    for (let i = 0; i < 16; i++) sent.push(await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: `c${i}` }));
    // The device holds c14 and c15; a jump to c10 brings c10 to c13 in one page, more than the page size
    // asked for, with RANGE_CONTEXT (8) messages before it.
    const page = (await (
      await api(`/api/projects/${project.id}/messages?conversation=chat&before=${sent[14]!.seq}&since=${sent[10]!.seq}&limit=2`, { token })
    ).json()) as ConversationPage;
    expect(page.messages.map((m) => m.body)).toEqual(["c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c11", "c12", "c13"]);
    expect(page.hasEarlier).toBe(true);
    const start = (await (
      await api(`/api/projects/${project.id}/messages?conversation=chat&before=${sent[4]!.seq}&since=${sent[2]!.seq}`, { token })
    ).json()) as ConversationPage;
    expect(start.messages.map((m) => m.body)).toEqual(["c0", "c1", "c2", "c3"]);
    expect(start.hasEarlier).toBe(false);
  });

  it("outlines and searches a whole conversation, loaded or not", async () => {
    const { token, project, agent } = await setUp();
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: "start" });
    const thread = await agent.createThread(root.id, "Work");
    const ask = await agent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: "u", body: "Runner'ı **güncelle**" });
    await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "a", body: "Güncelledim, runner 0.44." });
    await agent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: "u", body: "İyi" });

    const outline = (await (await api(`/api/projects/${project.id}/messages/outline?conversation=${thread.id}`, { token })).json()) as ConversationOutline;
    expect(outline.entries.map((e) => [e.id, e.text, e.reply])).toEqual([
      [ask.id, "Runner'ı güncelle", "Güncelledim, runner 0.44."],
      [expect.any(String), "İyi", undefined],
    ]);
    expect(outline.entries[0]!.length).toBe("Runner'ı **güncelle**".length);

    const found = (await (
      await api(`/api/projects/${project.id}/messages/search?conversation=${thread.id}&q=${encodeURIComponent("RUNNER")}`, { token })
    ).json()) as ConversationSearch;
    expect(found.hits.map((h) => h.count)).toEqual([1, 1]);
    expect(found.truncated).toBe(false);
    const chat = (await (await api(`/api/projects/${project.id}/messages/search?conversation=chat&q=start`, { token })).json()) as ConversationSearch;
    expect(chat.hits.map((h) => h.id)).toEqual([root.id]);
    expect((await api(`/api/projects/${project.id}/messages/search?conversation=chat&q=a`, { token })).status).toBe(400);
    expect((await api(`/api/projects/${project.id}/messages/outline?conversation=nope`, { token })).status).toBe(400);
  });

  it("hands a thread's replies with stats to its usage tab", async () => {
    const { token, project, agent } = await setUp();
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: "start" });
    const thread = await agent.createThread(root.id, "Work");
    await agent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: "u", body: "no stats" });
    const stats = { model: "m", durationMs: 1, calls: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, costMicros: 1, runtime: "cloud" as const };
    const counted = await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "a", body: "done", stats });
    const res = await api(`/api/projects/${project.id}/threads/${thread.id}/usage`, { token });
    const { messages } = (await res.json()) as { messages: Message[] };
    expect(messages.map((m) => m.id)).toEqual([counted.id]);
  });
});
