import { createId, formatDecision, type HomeCard, type HomeChat, type HomeSettings, type HomeThreadPeek, type Message, type Project } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { agentProject, api, type Play, signUp, type Turn, until } from "./fake-agent";
import { type FakeRequest, resetFakeModel, setFakeModel } from "./fake-llm";

const call = (name: string, input: unknown) => ({ id: crypto.randomUUID(), name, input });
const isHome = (r: FakeRequest) => r.system.includes("Myrel's home coordinator");
const FEATURES = ["folders", "cancel", "agent", "models", "coordinator"];
const CLAUDE = { id: "claude", version: "2.1.0", models: [{ id: "opus", name: "Opus", efforts: ["low", "high"] }] };

afterEach(resetFakeModel);

async function json<T>(res: Response | Promise<Response>, status = 200): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status, text).toBe(status);
  return JSON.parse(text) as T;
}

async function newProject(token: string, name = "Myrel") {
  return (await json<{ project: Project }>(api("/api/projects", { method: "POST", token, body: JSON.stringify({ name }) }), 201)).project;
}

const home = (token: string) => json<HomeChat>(api("/api/home", { token }));
const post = (token: string, body: string) => json<HomeChat>(api("/api/home/messages", { method: "POST", token, body: JSON.stringify({ body }) }));
const settled = (token: string, what: string) => until(async () => ((await home(token)).turn.state === "working" ? null : home(token)), what);
const projectChat = async (projectId: string) =>
  (await (await getAgentByName(env.PROJECT_AGENT, projectId)).getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);

describe("home coordinator", () => {
  it("answers with the server's model from what it reads in the person's projects", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    let read = "";
    setFakeModel((req) => {
      if (!isHome(req)) return { text: "", toolCalls: [] };
      if (req.turns === 1) {
        expect(req.prompt).toContain(`Bahçe (projectId ${project.id}`);
        expect(req.prompt).toContain("İsmail · NEW: Ne durumda?");
        expect(req.tools).toEqual(expect.arrayContaining(["list_projects", "get_project", "get_thread", "recent_activity", "propose_forward", "reply"]));
        // It has no tool to act in a project.
        expect(req.tools.some((t) => /start_thread|ask_decision|post_message/.test(t))).toBe(false);
        return { text: "", toolCalls: [call("get_project", { projectId: project.id })] };
      }
      // After its tool's result (user, assistant, tool).
      if (req.turns === 3) {
        read = req.last;
        return { text: "", toolCalls: [call("reply", { text: `[Bahçe](/projects/${project.id}) sakin.` })] };
      }
      return { text: "", toolCalls: [] };
    });

    const posted = await post(token, "Ne durumda?");
    expect(posted.messages.at(-1)).toMatchObject({ authorKind: "user", body: "Ne durumda?" });
    const chat = await settled(token, "the answer");
    expect(chat.turn).toEqual({ state: "idle" });
    expect(chat.messages.map((m) => [m.authorKind, m.body])).toEqual([
      ["user", "Ne durumda?"],
      ["agent", `[Bahçe](/projects/${project.id}) sakin.`],
    ]);
    expect(JSON.parse(read)).toMatchObject({ threads: [], finished: [] });

    // Its model calls count as the person's, under home rather than a project.
    const userId = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
    const usage = await env.DB.prepare("SELECT agent, user_id FROM usage_events WHERE project_id = ?").bind(`home:${userId}`).all();
    expect(usage.results.length).toBeGreaterThan(0);
    expect(usage.results.every((r) => r.agent === "home" && r.user_id === userId)).toBe(true);
  });

  it("reads only the person's own projects", async () => {
    const token = await signUp();
    const stranger = await newProject(await signUp("Başkası"), "Gizli");
    let answer = "";
    setFakeModel((req) => {
      if (!isHome(req)) return { text: "", toolCalls: [] };
      if (req.turns === 1) {
        expect(req.prompt).not.toContain(stranger.id);
        return { text: "", toolCalls: [call("get_project", { projectId: stranger.id }), call("propose_forward", { projectId: stranger.id, text: "Sil" })] };
      }
      // After both tools' results.
      if (req.turns === 4) {
        answer = req.last;
        return { text: "", toolCalls: [call("reply", { text: "Öyle bir projen yok." })] };
      }
      return { text: "", toolCalls: [] };
    });
    await post(token, "Gizli projesi ne durumda?");
    const chat = await settled(token, "the answer");
    expect(chat.turn).toEqual({ state: "idle" });
    expect(answer).toContain("No such project");
    expect(chat.messages.some((m) => m.forward)).toBe(false);
    expect(await projectChat(stranger.id)).toEqual([]);
  });

  it("sends work to a project only when the person taps Send on its forward card", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    const other = await newProject(token, "Mutfak");
    setFakeModel((req) => {
      if (!isHome(req) || req.turns > 1) return { text: "", toolCalls: [] };
      return {
        text: "",
        toolCalls: [call("reply", { text: "Bahçe'ye şunu göndereyim mi?" }), call("propose_forward", { projectId: project.id, text: "Sulama planını çıkar." })],
      };
    });
    await post(token, "Bahçe için sulama planı yaptır");
    const chat = await settled(token, "the forward card");
    const card = chat.messages.find((m) => m.forward)!;
    expect(card.forward).toEqual({ projectId: project.id, projectName: "Bahçe", text: "Sulama planını çıkar.", status: "proposed" });
    // Nothing went to the project yet.
    expect(await projectChat(project.id)).toEqual([]);

    // The person sends it to the other project, with their own words.
    const sent = await json<HomeChat>(
      api(`/api/home/forwards/${card.id}/send`, { method: "POST", token, body: JSON.stringify({ projectId: other.id, text: "Haftalık menü çıkar." }) }),
    );
    expect(sent.messages.find((m) => m.id === card.id)!.forward).toMatchObject({ projectId: other.id, projectName: "Mutfak", status: "sent" });
    const [message] = await projectChat(other.id);
    expect(message).toMatchObject({ authorKind: "user", body: "Haftalık menü çıkar.", via: "home" });
    expect(await projectChat(project.id)).toEqual([]);
    // Once only.
    expect((await api(`/api/home/forwards/${card.id}/send`, { method: "POST", token, body: "{}" })).status).toBe(409);
  });

  it("does not send a forward card to a project the person is not in", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    const stranger = await newProject(await signUp("Başkası"), "Gizli");
    setFakeModel((req) =>
      !isHome(req) || req.turns > 1 ? { text: "", toolCalls: [] } : { text: "", toolCalls: [call("propose_forward", { projectId: project.id, text: "Bak." })] },
    );
    await post(token, "Bahçe'ye bak dedir");
    const card = (await settled(token, "the forward card")).messages.find((m) => m.forward)!;
    const res = await api(`/api/home/forwards/${card.id}/send`, { method: "POST", token, body: JSON.stringify({ projectId: stranger.id }) });
    expect(res.status).toBe(409);
    expect(await projectChat(stranger.id)).toEqual([]);
    // Still there to send where it belongs, or to let go.
    const dismissed = await json<HomeChat>(api(`/api/home/forwards/${card.id}/dismiss`, { method: "POST", token }));
    expect(dismissed.messages.find((m) => m.id === card.id)!.forward!.status).toBe("dismissed");
    expect((await api(`/api/home/forwards/${card.id}/send`, { method: "POST", token, body: "{}" })).status).toBe(409);
  });

  it("sends a message tagged with a project straight to its chat, and brings the coordinator's answer back", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    const stranger = await newProject(await signUp("Başkası"), "Gizli");
    let homeTurns = 0;
    setFakeModel((req) => {
      if (isHome(req)) homeTurns++;
      return { text: "", toolCalls: [] };
    });
    const tagged = (body: unknown) => api("/api/home/messages", { method: "POST", token, body: JSON.stringify(body) });

    // Not to a project they are not in.
    expect((await tagged({ body: "Sil", mention: { projectId: stranger.id } })).status).toBe(409);
    expect(await projectChat(stranger.id)).toEqual([]);

    const chat = await json<HomeChat>(tagged({ body: "Sulama ne durumda?", mention: { projectId: project.id } }));
    const [message] = await projectChat(project.id);
    expect(message).toMatchObject({ authorKind: "user", body: "Sulama ne durumda?", via: "home" });
    expect(chat.messages.at(-1)).toMatchObject({
      authorKind: "user",
      body: "Sulama ne durumda?",
      mention: { projectId: project.id, projectName: "Bahçe", threadId: null, threadTitle: null, messageId: message!.id },
    });
    expect(chat.turn).toEqual({ state: "idle" });

    // The project's coordinator answers there; its first answer shows up at home, once.
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "thread-agent", body: "Not the coordinator." });
    const reply = await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: "Sulama thread'i yarın biter." });
    await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: "Bir şey daha." });
    const relayed = await until(async () => {
      const now = await home(token);
      return now.messages.some((m) => m.relay) ? now : null;
    }, "the coordinator's answer at home");
    expect(relayed.messages.filter((m) => m.relay)).toEqual([
      expect.objectContaining({
        authorKind: "agent",
        body: "Sulama thread'i yarın biter.",
        relay: { projectId: project.id, projectName: "Bahçe", threadId: null, threadTitle: null, messageId: reply.id, sentId: message!.id },
      }),
    ]);
    // Neither the tagged message nor the answer started a home coordinator turn.
    expect(homeTurns).toBe(0);
  });

  it("sends files with a tagged message to that project, and only with one", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    setFakeModel(() => ({ text: "", toolCalls: [] }));
    const upload = await api(`/api/projects/${project.id}/uploads?name=plan.png`, { token, method: "POST", body: "png" });
    const { file } = (await upload.json()) as { file: { path: string; size: number; contentType: string } };
    const send = (body: unknown) => api("/api/home/messages", { method: "POST", token, body: JSON.stringify(body) });

    // Files only go to a tagged project, and only files that are in it.
    expect((await send({ body: "Bak", attachments: [file.path] })).status).toBe(400);
    expect((await send({ body: "", mention: { projectId: project.id } })).status).toBe(400);
    expect((await send({ body: "Bak", mention: { projectId: project.id }, attachments: ["uploads/nope.png"] })).status).toBe(409);

    // The text may be empty when files go along.
    const chat = await json<HomeChat>(send({ body: "", mention: { projectId: project.id }, attachments: [file.path] }));
    const [message] = await projectChat(project.id);
    const attachment = { path: file.path, name: file.path.split("/").at(-1), size: file.size, contentType: file.contentType };
    expect(message).toMatchObject({ authorKind: "user", body: "", via: "home", attachments: [attachment] });
    expect(chat.messages.at(-1)).toMatchObject({ body: "", mention: { projectId: project.id, messageId: message!.id }, attachments: [attachment] });
  });

  it("sends a message tagged with a thread into that thread, and brings its agent's answer back", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    setFakeModel(() => ({ text: "", toolCalls: [] }));
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: "Sulama" });
    const thread = await agent.createThread(root.id, "Sulama planı");
    const tagged = (body: unknown) => api("/api/home/messages", { method: "POST", token, body: JSON.stringify(body) });

    expect((await tagged({ body: "Hızlan", mention: { projectId: project.id, threadId: createId("thread") } })).status).toBe(409);
    const chat = await json<HomeChat>(tagged({ body: "Damlama olsun.", mention: { projectId: project.id, threadId: thread.id } }));
    expect(chat.messages.at(-1)!.mention).toMatchObject({ projectId: project.id, threadId: thread.id, threadTitle: "Sulama planı" });
    const inThread = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === thread.id);
    expect(inThread.at(-1)).toMatchObject({ authorKind: "user", body: "Damlama olsun.", via: "home" });

    // The coordinator writing in the project chat is not the thread's answer.
    await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: "Sohbette bir not." });
    await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "thread-agent", body: "Damlamaya geçtim." });
    const relayed = await until(async () => {
      const now = await home(token);
      return now.messages.some((m) => m.relay) ? now : null;
    }, "the thread's answer at home");
    expect(relayed.messages.filter((m) => m.relay).map((m) => [m.body, m.relay!.threadId, m.relay!.threadTitle])).toEqual([["Damlamaya geçtim.", thread.id, "Sulama planı"]]);
  });

  it("follows a tagged message in its project for its status card, until its thread is done", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    setFakeModel(() => ({ text: "", toolCalls: [] }));
    const tagged = (body: unknown) => api("/api/home/messages", { method: "POST", token, body: JSON.stringify(body) });
    await json<HomeChat>(tagged({ body: "Sulamayı otomatik yap.", mention: { projectId: project.id } }));
    const [message] = await projectChat(project.id);
    const track = async () => (await home(token)).messages.at(-1)!.mention!.track;

    // The coordinator took it and did nothing visible yet: done, no thread, still followed.
    const taken = await until(async () => ((await track())?.coordinator === "done" ? track() : null), "the coordinator done with it");
    expect(taken).toEqual({ coordinator: "done", threads: [], final: false });

    // A thread opened on it joins the card, and the card follows it to its end.
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const thread = await agent.createThread(message!.id, "Otomatik sulama");
    expect((await track())!.threads).toEqual([
      { id: thread.id, title: "Otomatik sulama", how: "started", state: "queued", needs: null, cards: 0, step: null, progress: null, pullRequest: null },
    ]);
    agent.updateThread(thread.id, { resolved: true, status: "done" });
    expect(await track()).toMatchObject({ coordinator: "done", threads: [{ id: thread.id, state: "done" }], final: true });

    // Once final it is kept, not asked for again.
    agent.updateThread(thread.id, { resolved: false, status: "working" });
    expect(await track()).toMatchObject({ threads: [{ state: "done" }], final: true });

    // Another person's message there has no card for them.
    expect(await agent.homeTracks("someone-else", [message!.id])).toEqual({});
  });

  it("answers a project's card from the home page with one of its options", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const decision = { question: "Hangi renk?", options: [{ label: "Yeşil" }, { label: "Mavi" }], fromAgent: true };
    const asked = await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: `Bir sorum var.\n\n${formatDecision(decision)}` });
    const cards = await agent.homeCards();
    expect(cards).toEqual([expect.objectContaining({ threadId: null, messageId: asked.id, card: 0, total: 1, context: "Bir sorum var.", decision: expect.objectContaining({ question: "Hangi renk?" }) })]);

    const pick = (body: unknown, as = token) => api("/api/home/cards/pick", { method: "POST", token: as, body: JSON.stringify(body) });
    // Only one of its options, and only by a member.
    expect((await pick({ projectId: project.id, messageId: asked.id, card: 0, label: "Kırmızı" })).status).toBe(409);
    expect((await pick({ projectId: project.id, messageId: asked.id, card: 0, label: "Mavi" }, await signUp("Başkası"))).status).toBe(404);
    await json(pick({ projectId: project.id, messageId: asked.id, card: 0, label: "mavi" }));
    const answer = (await projectChat(project.id)).at(-1)!;
    expect(answer).toMatchObject({ authorKind: "user", body: "Mavi", pick: { messageId: asked.id, card: 0, question: "Hangi renk?" } });
    expect(await agent.homeCards()).toEqual([]);

    // Questions asked together come with how many there are and the text above them, commands included.
    const second = { question: "Hangi boyut?", options: [{ label: "Küçük" }, { label: "Büyük" }] };
    const both = await agent.sendMessage({
      threadId: null,
      authorKind: "agent",
      authorId: "coordinator",
      body: `Şunu çalıştıracağım:\n\n\`\`\`\nrm -rf dist\n\`\`\`\n\n${formatDecision(decision)}\n\n${formatDecision(second)}`,
    });
    expect(await agent.homeCards()).toEqual([
      expect.objectContaining({ messageId: both.id, card: 0, total: 2, context: "Şunu çalıştıracağım:\n\n```\nrm -rf dist\n```" }),
      expect.objectContaining({ messageId: both.id, card: 1, total: 2 }),
    ]);
  });

  it("names the waiting cards in the project list as they come and are answered", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const listed = async () => (await json<{ projects: Project[] }>(api("/api/projects", { token }))).projects.find((p) => p.id === project.id)!.activity!;
    const named = (ids: string[]) =>
      until(async () => {
        const cards = (await listed()).cards?.map((c) => `${c.messageId}/${c.card}`) ?? [];
        return JSON.stringify(cards) === JSON.stringify(ids) ? true : null;
      }, `the cards ${ids.join(", ")}`);
    const home = async () => (await json<{ cards: HomeCard[] }>(api("/api/home/cards", { token }))).cards.map((c) => `${c.messageId}/${c.card}`);
    const card = (question: string) => formatDecision({ question, options: [{ label: "Evet" }, { label: "Hayır" }] });
    const tap = (threadId: string | null, messageId: string, index = 0) =>
      agent.sendMessage({ threadId, authorKind: "user", authorId: "someone", body: "Evet", pick: { messageId, card: index } });

    // A card in the project chat alone, with no thread waiting, is listed too.
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "someone", body: "Sula." });
    const inChat = await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: card("Sohbette?") });
    await named([`${inChat.id}/0`]);
    expect((await listed()).waiting).toBe(0);
    expect(await home()).toEqual([`${inChat.id}/0`]);
    await tap(null, inChat.id);
    await named([]);

    // Two cards in one thread: answering one keeps the thread waiting, and only the other listed.
    const thread = await agent.createThread(root.id, "Sulama");
    const ask = (body: string) => agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "thread-agent", body });
    const first = await ask(card("Rutin silinsin mi?"));
    const second = await ask(`${card("Hafızaya?")}\n\n${card("Hemen mi?")}`);
    await named([`${first.id}/0`, `${second.id}/0`, `${second.id}/1`]);
    await tap(thread.id, first.id);
    await named([`${second.id}/0`, `${second.id}/1`]);
    expect((await listed()).waiting).toBe(1);
    // One question of two in the same message.
    await tap(thread.id, second.id);
    await named([`${second.id}/1`]);
    expect(await home()).toEqual([`${second.id}/1`]);

    // A card the server closes, and one in a thread that is closed, wait for nobody.
    const third = await ask(card("Son bir şey?"));
    await named([`${second.id}/1`, `${third.id}/0`]);
    await agent.editMessage(third.id, "Cevap gelmedi.");
    await named([`${second.id}/1`]);
    agent.updateThread(thread.id, { resolved: true, status: "done" });
    await named([]);
    expect(await home()).toEqual([]);
  });

  it("previews a thread for the home page and takes a message to it from its quick window", async () => {
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "someone", body: "Sulamayı otomatik yap." });
    const thread = await agent.createThread(root.id, "Otomatik sulama");
    await agent.updateThread(thread.id, { statusText: "Sulama\n✓ Oku\n✱ Yaz\n○ Gönder", status: "review_ready", needs: "decision" });
    await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "thread-agent", body: "Vanayı buldum." });
    const decision = { question: "Hangi saat?", options: [{ label: "Sabah" }, { label: "Akşam" }], fromAgent: true };
    const asked = await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "thread-agent", body: formatDecision(decision) });

    const peek = (as = token, threadId = thread.id) => api(`/api/home/threads/${project.id}/${threadId}`, { token: as });
    const seen = await json<HomeThreadPeek>(peek());
    expect(seen).toMatchObject({
      projectId: project.id,
      threadId: thread.id,
      title: "Otomatik sulama",
      state: "waiting",
      needs: "decision",
      plan: { title: "Sulama", steps: [{ state: "done", text: "Oku" }, { state: "active", text: "Yaz" }, { state: "todo", text: "Gönder" }] },
      pullRequest: null,
    });
    // A message that is only a card has no line of its own: its card comes apart, with the project's name.
    expect(seen.messages.map((m) => [m.authorKind, m.text])).toEqual([["agent", "Vanayı buldum."]]);
    expect(seen.cards).toEqual([expect.objectContaining({ projectId: project.id, projectName: "Bahçe", threadId: thread.id, messageId: asked.id, card: 0 })]);
    // Only members, only threads that exist.
    expect((await peek(await signUp("Başkası"))).status).toBe(404);
    expect((await peek(token, createId("thread"))).status).toBe(404);

    // A message from the quick window is the person's own in the thread, and leaves nothing in the home chat.
    const write = (body: unknown, as = token) =>
      api(`/api/home/threads/${project.id}/${thread.id}/messages`, { method: "POST", token: as, body: JSON.stringify(body) });
    expect((await write({ body: "  " })).status).toBe(400);
    expect((await write({ body: "Akşam olsun." }, await signUp("Üçüncü"))).status).toBe(404);
    await json(write({ body: "Akşam olsun." }));
    const after = await json<HomeThreadPeek>(peek());
    expect(after.messages.at(-1)).toMatchObject({ authorKind: "user", author: "İsmail", text: "Akşam olsun." });
    // Its own words answer the open card.
    expect(after.cards).toEqual([]);
    expect((await home(token)).messages).toEqual([]);
  });

  it("keeps the person's choice of CLI on a computer of theirs", async () => {
    const token = await signUp();
    const { runnerId } = await agentProject(token, () => {}, { features: FEATURES, hello: { clis: [CLAUDE] } });
    const put = (body: unknown, as = token) => api("/api/home/settings/agent", { method: "PUT", token: as, body: JSON.stringify(body) });
    const on = { mode: "cli", runnerId, cli: "claude", model: "opus", effort: "low", account: null };
    expect((await json<HomeSettings>(api("/api/home/settings", { token }))).agent).toEqual({ mode: "model" });
    expect((await json<HomeSettings>(put(on))).agent).toEqual({ ...on, computer: "Laptop" });
    // Not on someone else's computer.
    expect((await put(on, await signUp("Başkası"))).status).toBe(400);
    expect((await json<HomeSettings>(put({ mode: "model" }))).agent).toEqual({ mode: "model" });
  });

  it("works with the person's CLI on their computer, with only Myrel's home tools", async () => {
    setFakeModel(() => ({ text: "", toolCalls: [] }));
    const token = await signUp();
    const project = await newProject(token, "Bahçe");
    const turns: Turn[] = [];
    let listed = "";
    const play: Play = async (turn) => {
      if (!turn.start.agent?.mcpPath.startsWith("/api/home-mcp/")) return;
      turns.push(turn);
      listed = (await turn.call("list_projects")).text;
      expect((await turn.call("reply", { text: "Her şey yolunda." })).isError).toBe(false);
      return "Done.";
    };
    const { runnerId } = await agentProject(token, play, { features: FEATURES, hello: { clis: [CLAUDE] } });
    await json(api("/api/home/settings/agent", { method: "PUT", token, body: JSON.stringify({ mode: "cli", runnerId, cli: "claude", model: "opus", effort: null, account: null }) }));

    await post(token, "Durum?");
    const chat = await until(async () => {
      const c = await home(token);
      if (c.turn.state === "failed" || c.turn.state === "waiting") throw new Error(JSON.stringify(c.turn));
      return c.messages.some((m) => m.authorKind === "agent") && c.turn.state === "idle" ? c : null;
    }, "the CLI's answer");
    expect(chat.messages.at(-1)!.body).toBe("Her şey yolunda.");
    expect(turns).toHaveLength(1);
    const start = turns[0]!.start;
    expect(start.coordinator?.system).toContain("Myrel's home coordinator");
    expect(start.agent?.mcpPath).toMatch(/^\/api\/home-mcp\//);
    expect(start.model).toMatchObject({ model: "opus" });
    expect(JSON.parse(listed)).toEqual(expect.arrayContaining([expect.objectContaining({ projectId: project.id, name: "Bahçe" })]));
    // The turn's token is spent once it ended.
    const late = await api(start.agent!.mcpPath, {
      method: "POST",
      headers: { authorization: `Bearer ${start.agent!.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(late.status).toBe(401);
  }, 20_000);

  it("waits for the person's computer while it is offline, and asks the server's model only when they say so", async () => {
    const token = await signUp();
    const computer = await agentProject(token, () => {}, { features: FEATURES, hello: { clis: [CLAUDE] } });
    await json(api("/api/home/settings/agent", { method: "PUT", token, body: JSON.stringify({ mode: "cli", runnerId: computer.runnerId, cli: "claude", model: null, effort: null, account: null }) }));
    computer.close();
    const runner = await getAgentByName(env.RUNNER_AGENT, computer.runnerId);
    await until(async () => !(await runner.isOnline()), "the computer to go offline");

    let modelTurns = 0;
    setFakeModel((req) => {
      if (!isHome(req) || req.turns > 1) return { text: "", toolCalls: [] };
      modelTurns++;
      return { text: "", toolCalls: [call("reply", { text: "Sunucudan cevap." })] };
    });
    await post(token, "Durum?");
    const waiting = await until(async () => {
      const c = await home(token);
      return c.turn.state === "waiting" ? c : null;
    }, "the question to wait");
    expect(waiting.turn).toMatchObject({ state: "waiting", computer: "Laptop" });
    expect(modelTurns).toBe(0);

    const asked = await json<HomeChat>(api("/api/home/ask-server", { method: "POST", token }));
    expect(asked.turn.state).toBe("working");
    const chat = await settled(token, "the server's answer");
    expect(chat.messages.at(-1)!.body).toBe("Sunucudan cevap.");
    expect(modelTurns).toBe(1);

    // Once only: the next question waits for the computer again.
    await post(token, "Ya şimdi?");
    await until(async () => ((await home(token)).turn.state === "waiting" ? true : null), "the next question to wait");
    expect(modelTurns).toBe(1);
  }, 20_000);

  it("writes a morning summary from a template, on request or at the person's hour", async () => {
    const token = await signUp();
    await newProject(token, "Bahçe");
    const put = (body: unknown) => api("/api/home/settings/summary", { method: "PUT", token, body: JSON.stringify(body) });
    expect((await json<HomeSettings>(api("/api/home/settings", { token }))).summary).toEqual({ enabled: false, hour: 8, timezone: "UTC" });
    expect((await put({ enabled: true, hour: 7, timezone: "Mars/Olympus" })).status).toBe(400);
    expect((await json<HomeSettings>(put({ enabled: true, hour: 7, timezone: "Europe/Istanbul" }))).summary).toEqual({
      enabled: true,
      hour: 7,
      timezone: "Europe/Istanbul",
    });

    const chat = await json<HomeChat>(api("/api/home/summary", { method: "POST", token }));
    const summary = chat.messages.at(-1)!;
    expect(summary).toMatchObject({ authorKind: "agent", body: "", summary: { waiting: [], finished: [], failed: [], working: 0 } });
  });
});
