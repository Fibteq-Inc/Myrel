import { formatThreadSuggestions, type Message, parseThreadSuggestions } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { type CoordinatorHost, coordinatorTools } from "../src/agents/coordinator";
import { renderMessage } from "../src/agents/render";
import { agentProject, api, signUp, until } from "./fake-agent";

const THREADS = [
  { title: "Slow signup", brief: "Find out why the signup page is slow on mobile and fix it." },
  { title: "Old packages", brief: "Update the packages with known problems and open a pull request." },
  { title: "Missing docs", brief: "Write the page about exports." },
];

/** A project whose agent answers every turn with a short reply, and a card of suggestions in its chat. */
async function setup(threadCard = false) {
  const token = await signUp();
  const { user } = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
  const { project, turns } = await agentProject(token, async (turn) => {
    await turn.call("reply", { text: "Done." });
  });
  const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
  let threadId: string | null = null;
  if (threadCard) {
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: user.id, body: "Write a report" });
    threadId = (await agent.createThread(root.id, "Report")).id;
  }
  const { id } = await agent.sendMessage({
    threadId,
    authorKind: "agent",
    authorId: "coordinator",
    body: formatThreadSuggestions({ intro: "Three things could be next.", threads: THREADS }),
  });
  const messages = async () => (await agent.getMessagesAfter(0, 500)).messages as Message[];
  const card = async () => parseThreadSuggestions((await messages()).find((m) => m.id === id)!.body)!;
  const post = (path: string, body: unknown = {}, as = token) =>
    api(`/api/projects/${project.id}/thread-suggestions/${path}`, { method: "POST", token: as, body: JSON.stringify(body) });
  /** Every started thread's turn is over, so nothing runs past the test. */
  const settled = (ids: string[]) =>
    until(async () => (await Promise.all(ids.map((t) => agent.getThread(t)))).every((t) => t?.status !== "working"), "the turns to end", 400);
  return { token, me: user.id, project, agent, turns, threadId, id, messages, card, post, settled };
}

describe("suggested threads", () => {
  it("starts one as the person's own ask, once, and then the rest", async () => {
    const s = await setup();
    const first = await s.post(`${s.id}/start`, { threads: [1] });
    expect(first.status).toBe(200);
    const [threadId] = ((await first.json()) as { threadIds: string[] }).threadIds;
    const thread = (await s.agent.getThread(threadId!))!;
    expect(thread.title).toBe("Old packages");
    const root = (await s.messages()).find((m) => m.id === thread.rootMessageId)!;
    expect(root).toMatchObject({ authorKind: "user", authorId: s.me, threadId: null, body: `${THREADS[1]!.title}\n\n${THREADS[1]!.brief}` });
    expect((await s.card()).threads.map((t) => t.threadId)).toEqual([undefined, threadId, undefined]);

    // A second tap on it, with the rest, starts only the rest.
    const all = await s.post(`${s.id}/start`, { threads: [0, 1, 2] });
    const { threadIds } = (await all.json()) as { threadIds: string[] };
    expect(threadIds[1]).toBe(threadId);
    expect(await s.agent.listThreads()).toHaveLength(3);
    expect((await s.card()).threads.map((t) => t.threadId)).toEqual(threadIds);
    // Each agent gets the brief the card showed.
    await until(() => s.turns.length >= 3, "the three turns", 400);
    expect(s.turns.find((t) => t.threadId === threadId)!.prompt).toContain(THREADS[1]!.brief);
    await s.settled(threadIds);
  });

  it("two taps at once start one thread", async () => {
    const s = await setup();
    const taps = await Promise.all([s.post(`${s.id}/start`, { threads: [0] }), s.post(`${s.id}/start`, { threads: [0] })]);
    const ids = await Promise.all(taps.map(async (r) => ((await r.json()) as { threadIds: string[] }).threadIds[0]!));
    expect(ids[0]).toBe(ids[1]);
    expect(await s.agent.listThreads()).toHaveLength(1);
    await s.settled(ids);
  });

  it("starts nothing for outsiders, other messages, numbers not on the card or a card set aside", async () => {
    const s = await setup();
    const stranger = await signUp("Başka");
    expect((await s.post(`${s.id}/start`, { threads: [0] }, stranger)).status).toBe(404);
    expect((await s.post(`${s.id}/dismiss`, {}, stranger)).status).toBe(404);
    expect((await s.post(`${s.id}/start`, { threads: [5] })).status).toBe(404);
    expect((await s.post(`${s.id}/start`, { threads: [] })).status).toBe(400);
    // A person's own message that looks like a card is not one.
    const forged = await s.agent.sendMessage({ threadId: null, authorKind: "user", authorId: s.me, body: formatThreadSuggestions({ intro: "x", threads: THREADS }) });
    expect((await s.post(`${forged.id}/start`, { threads: [0] })).status).toBe(404);
    expect((await s.post(`${s.id}/dismiss`)).status).toBe(204);
    expect((await s.card()).state).toBe("dismissed");
    expect((await s.post(`${s.id}/start`, { threads: [0] })).status).toBe(404);
    expect(await s.agent.listThreads()).toEqual([]);
  });

  it("marks a thread whose brief comes from a thread that read outside text", async () => {
    const s = await setup(true);
    await s.agent.markThread(s.threadId!, "connector:linear");
    const res = await s.post(`${s.id}/start`, { threads: [0] });
    const { threadIds } = (await res.json()) as { threadIds: string[] };
    const agent = await getAgentByName(env.THREAD_AGENT, threadIds[0]!);
    const seen = await runInDurableObject(agent as unknown as DurableObjectStub, (_, state) => state.storage.sql.exec("SELECT value FROM meta WHERE key = 'external_seen'").toArray());
    expect(JSON.parse(seen[0]!.value as string)).toEqual(["connector:linear"]);
    await s.settled(threadIds);
  });

  it("a thread's agent offers them in its thread", async () => {
    const token = await signUp();
    const { user } = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
    const { project } = await agentProject(token, async (turn, index) => {
      if (index === 0) await turn.call("suggest_threads", { intro: "Open items of the report.", threads: THREADS.slice(0, 2) });
      await turn.call("reply", { text: "The report is ready." });
    });
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: user.id, body: "Write a report" });
    const thread = await agent.createThread(root.id, "Report");
    await (await getAgentByName(env.THREAD_AGENT, thread.id)).start({ projectId: project.id, threadId: thread.id, brief: "Write a report." });
    const card = await until(
      async () => ((await agent.getMessagesAfter(0, 500)).messages as Message[]).find((m) => m.threadId === thread.id && parseThreadSuggestions(m.body)),
      "the card",
    );
    expect(parseThreadSuggestions(card.body)).toMatchObject({ intro: "Open items of the report.", state: "open", threads: THREADS.slice(0, 2) });
    await until(async () => (await agent.getThread(thread.id))?.status !== "working", "the turn to end");
    expect(await agent.listThreads()).toHaveLength(1);
  });
});

describe("suggested threads and the coordinator", () => {
  it("posts them as one card and passes on which one a person asked for in words", async () => {
    const posted: string[] = [];
    const started: unknown[] = [];
    const host = {
      post: (body: string) => {
        posted.push(body);
        return { id: "cmsg_card" };
      },
      getMessage: (id: string) => ({ id, threadId: null, authorKind: "user", authorId: "u1", body: "start the second", createdAt: "", seq: 1 }),
      threadForRoot: () => null,
      findDuplicate: () => null,
      similarEarlier: () => [],
      checkGoalThread: () => {},
      offeredClis: () => [],
      startThread: async (input: { suggestion?: unknown }) => {
        started.push(input.suggestion);
        return { id: "thr_NEW" };
      },
    } as unknown as CoordinatorHost;
    const run = (name: string, input: unknown) => coordinatorTools(host, {} as never).find((t) => t.name === name)!.run(input as never);
    expect(await run("suggest_threads", { intro: "Next?", threads: THREADS })).toContain("cmsg_card");
    expect(parseThreadSuggestions(posted[0]!)!.threads).toHaveLength(3);
    await run("start_thread", { message_id: "cmsg_N", title: "Old packages", instructions: "Update them.", project_ack: "On it.", suggestion: { message_id: "cmsg_card", number: 2 } });
    expect(started).toEqual([{ messageId: "cmsg_card", index: 1 }]);
  });

  it("reads a card with what started and what did not", () => {
    const body = formatThreadSuggestions({ intro: "Next?", threads: [{ ...THREADS[0]!, threadId: "thr_A" }, THREADS[1]!] });
    const text = renderMessage({ id: "cmsg_1", threadId: null, authorKind: "agent", authorId: "coordinator", body, createdAt: "", seq: 1 } as Message, {});
    expect(text).toContain("1. Slow signup (started as thr_A)");
    expect(text).toContain("2. Old packages (not started)");
    expect(text).not.toContain("```");
  });
});
