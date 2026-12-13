import { type Message, parseResearch, type ResearchSummary } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { approvedStart, namesAmount, researchBudgetAnswer, researchPath, researchStartAnswer, usd } from "../src/research/research";
import { agentProject, api, mcp, signUp, until } from "./fake-agent";

/**
 * A tiny Claude Managed Agents for tests: agents, environments and sessions in memory, the
 * requests recorded. A session's state is what the test sets next (status, stop reason, spend).
 */
const fakeClaude = {
  requests: [] as { method: string; path: string; body: Record<string, unknown> | undefined; key: string | null }[],
  agents: [] as Record<string, unknown>[],
  environments: [] as Record<string, unknown>[],
  session: null as null | {
    id: string;
    status: "running" | "idle" | "terminated";
    stop: string;
    spent: string;
    budget: string;
    report: string | null;
    metadata: Record<string, string>;
    /** The researcher's searches and reads so far, as agent.tool_use events. */
    tools: { id: string; name: string; input: Record<string, string>; at: string }[];
    interrupted: boolean;
  },
};

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : null;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== "api.anthropic.com" || !/^\/v1\/(agents|environments|sessions)/.test(url.pathname)) return realFetch(input, init);
  const method = init?.method ?? request?.method ?? "GET";
  const raw = init?.body ?? (request ? await request.text() : undefined);
  const body = raw ? (JSON.parse(raw as string) as Record<string, unknown>) : undefined;
  // The SDK sends an API key as a bearer token.
  const key = new Headers(init?.headers ?? request?.headers).get("authorization")?.replace(/^Bearer /, "") ?? null;
  fakeClaude.requests.push({ method, path: `${url.pathname}${url.search}`, body, key });
  const page = (data: unknown[]) => Response.json({ data, next_page: null });
  if (url.pathname === "/v1/agents") {
    if (method === "GET") return page(fakeClaude.agents);
    const agent = { id: `agent_${fakeClaude.agents.length + 1}`, version: 1, archived_at: null, ...body };
    fakeClaude.agents.push(agent);
    return Response.json(agent);
  }
  if (url.pathname === "/v1/environments") {
    if (method === "GET") return page(fakeClaude.environments);
    const environment = { id: `env_${fakeClaude.environments.length + 1}`, archived_at: null, ...body };
    fakeClaude.environments.push(environment);
    return Response.json(environment);
  }
  if (url.pathname === "/v1/sessions" && method === "POST") {
    const budget = (body!.budget as { max_list_cost: { amount: string } }).max_list_cost.amount;
    fakeClaude.session = { id: "sesn_1", status: "running", stop: "end_turn", spent: "0", budget, report: null, metadata: body!.metadata as Record<string, string>, tools: [], interrupted: false };
    return Response.json({ id: "sesn_1", status: "running" });
  }
  const s = fakeClaude.session!;
  const usage = { list_cost: { amount: s.spent, currency: "USD" } };
  if (url.pathname === "/v1/sessions/sesn_1") {
    if (method === "POST") s.budget = (body!.budget as { max_list_cost: { amount: string } }).max_list_cost.amount;
    return Response.json({ id: s.id, status: s.status, usage, budget: { type: "limit", max_list_cost: { amount: s.budget, currency: "USD" } } });
  }
  if (url.pathname === "/v1/sessions/sesn_1/events") {
    const types = url.searchParams.getAll("types[]").concat(url.searchParams.getAll("types"));
    if (types.includes("session.status_idle")) {
      return page([{ id: "sevt_idle", type: "session.status_idle", processed_at: "", stop_reason: { type: s.stop }, stop_details: null }]);
    }
    if (method === "POST") {
      if (JSON.stringify(body).includes("user.interrupt")) s.interrupted = true;
      return Response.json({ data: [] });
    }
    if (types.includes("agent.tool_use")) {
      const since = url.searchParams.get("created_at[gte]") ?? "";
      return page(
        s.tools
          .filter((t) => t.at >= since)
          .map((t) => ({ id: t.id, type: "agent.tool_use", name: t.name, input: t.input, processed_at: t.at })),
      );
    }
    if (types.includes("agent.message")) {
      return page(s.report ? [{ id: "sevt_msg", type: "agent.message", processed_at: "", content: [{ type: "text", text: s.report }] }] : []);
    }
    return page([]);
  }
  return Response.json({ type: "error", error: { type: "not_found_error", message: "not found" } }, { status: 404 });
}) as typeof fetch;

async function addAnthropicKey(token: string) {
  const res = await api("/api/account/keys", {
    method: "POST",
    token,
    body: JSON.stringify({ provider: "anthropic", label: "API kredisi", key: "sk-ant-api03-test-key", scope: "user" }),
  });
  expect(res.status).toBeLessThan(300);
}

describe("research", () => {
  it("matches the cards' labels in either language and names the report's file", () => {
    expect(usd(1000, "tr")).toBe("10,00 USD");
    expect(researchStartAnswer("Araştırmayı başlat", 1000)).toBe("start");
    expect(researchStartAnswer("Start the research", 1000)).toBe("start");
    expect(researchStartAnswer("Başlatma", 1000)).toBe("skip");
    expect(researchBudgetAnswer("10,00 USD ekle", 1000)).toBe("raise");
    expect(researchBudgetAnswer("Add 5.00 USD", 500)).toBe("raise");
    expect(researchBudgetAnswer("Olanla bitir", 1000)).toBe("finish");
    expect(researchPath("Rakip fiyatları: Özet & Şartlar", new Date("2026-11-13T10:00:00Z"), "tr")).toBe("arastirmalar/2026-11-13-rakip-fiyatlari-ozet-sartlar.md");
  });

  it("starts without a card only on a recent message of the person the thread works for", () => {
    const now = Date.parse("2026-12-04T10:00:00Z");
    const m = { id: "cmsg_1", threadId: null, authorKind: "user", authorId: "u1", body: "Rakipleri araştır, 20 USD ile başlatabilirsin", createdAt: "2026-12-04T09:00:00Z" };
    const ctx = { threadId: "thr_1", requester: "u1", used: [], budgetCents: 1000, now };
    expect(approvedStart(m, ctx)).toEqual({ approver: "u1" });
    expect(approvedStart({ ...m, threadId: "thr_1" }, ctx)).toEqual({ approver: "u1" });
    // A budget above the default only when the message names it.
    expect(approvedStart(m, { ...ctx, budgetCents: 2000 })).toEqual({ approver: "u1" });
    expect(approvedStart(m, { ...ctx, budgetCents: 3000 })).toHaveProperty("refused");
    // Never another member's words, the agent's own, another thread's, an old one or one used before.
    expect(approvedStart({ ...m, authorId: "u2" }, ctx)).toHaveProperty("refused");
    expect(approvedStart(m, { ...ctx, requester: null })).toHaveProperty("refused");
    expect(approvedStart({ ...m, authorKind: "agent" }, ctx)).toHaveProperty("refused");
    expect(approvedStart({ ...m, threadId: "thr_2" }, ctx)).toHaveProperty("refused");
    expect(approvedStart({ ...m, createdAt: "2026-12-02T09:00:00Z" }, ctx)).toHaveProperty("refused");
    expect(approvedStart(m, { ...ctx, used: ["cmsg_1"] })).toHaveProperty("refused");
    expect(approvedStart(null, ctx)).toHaveProperty("refused");
    expect(namesAmount("bütçe 12,50 USD", 1250)).toBe(true);
    expect(namesAmount("$20 is fine", 2000)).toBe(true);
    expect(namesAmount("20 dolar", 2000)).toBe(true);
    expect(namesAmount("200 USD olmaz", 2000)).toBe(false);
    // A number that is not a dollar amount does not raise the budget.
    expect(namesAmount("#50'ye bak, araştır", 5000)).toBe(false);
    expect(approvedStart(m, { ...ctx, budgetCents: 5000 })).toHaveProperty("refused");
    // Only the person's latest word: their newest message in the thread, or the project chat ask
    // that started it while they wrote nothing in the thread yet.
    const inThread = { ...m, threadId: "thr_1" };
    expect(approvedStart(inThread, { ...ctx, latest: "cmsg_1" })).toEqual({ approver: "u1" });
    expect(approvedStart(inThread, { ...ctx, latest: "cmsg_9" })).toHaveProperty("refused");
    expect(approvedStart(m, { ...ctx, latest: null })).toEqual({ approver: "u1" });
    expect(approvedStart(m, { ...ctx, latest: "cmsg_9" })).toHaveProperty("refused");
    // A thread that read text from outside the project always asks on the card.
    expect(approvedStart(m, { ...ctx, external: true })).toHaveProperty("refused");
  });

  it("asks first, runs on the approver's own key with a budget, and wakes the thread with the report", { timeout: 60_000 }, async () => {
    const token = await signUp();
    const prompts: string[] = [];
    const results: string[] = [];
    const listed: string[][] = [];
    const started = new Set<string>();
    const { project, close } = await agentProject(token, async (turn) => {
      prompts.push(turn.prompt);
      const tools = (await (await mcp(turn.start, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
      listed.push(tools.result.tools.map((t) => t.name));
      // The first turn of each thread asks for the research.
      if (started.has(turn.threadId)) return;
      started.add(turn.threadId);
      try {
        const out = await turn.call("start_research", {
          title: "Rakip fiyatları",
          question: "Türkiye'de ekip sohbet uygulamalarının 2026 fiyatlarını ve ücretsiz plan sınırlarını karşılaştır.",
          why: "Fiyatlandırma sayfası için güncel rakamlar lazım.",
        });
        results.push(`${out.isError ? "error: " : ""}${out.text}`);
      } catch (err) {
        // A tool that is not offered is an MCP error, not a result.
        results.push(`error: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const messages = async (threadId: string) => (await projectAgent.getMessagesAfter(0, 500)).messages.filter((m: Message) => m.threadId === threadId);

    // Without anyone's Anthropic key, the tool is not offered.
    const root0 = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: "Rakipleri araştırır mısın?" });
    const thread0 = await projectAgent.createThread(root0.id, "Rakipler");
    await (await getAgentByName(env.THREAD_AGENT, thread0.id)).start({ projectId: project.id, threadId: thread0.id, brief: "Research competitors." });
    await until(() => results.length === 1, "the first turn");
    expect(listed[0]).not.toContain("start_research");
    expect(results[0]).toMatch(/^error: /);
    await until(async () => (await projectAgent.getThread(thread0.id))?.status !== "working", "the first turn to end");

    await addAnthropicKey(token);
    prompts.length = 0;
    results.length = 0;
    listed.length = 0;
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: "Rakip fiyatlarını araştırır mısın?" });
    const thread = await projectAgent.createThread(root.id, "Fiyatlar");
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Research competitor prices." });

    await until(() => results.length === 1, "the research call");
    expect(listed[0]).toContain("start_research");
    expect(results[0]).toContain("A card asks people");
    const card = (await messages(thread.id)).find((m) => m.authorKind === "agent" && m.body.includes("```decision"));
    expect(card!.body).toContain("Araştırmayı başlat");
    expect(card!.body).toContain("> Türkiye'de ekip sohbet uygulamalarının 2026 fiyatlarını");
    expect(card!.body).toContain("10,00 USD");
    // Nothing went to Anthropic before someone said so.
    expect(fakeClaude.requests).toHaveLength(0);
    await until(async () => (await projectAgent.getThread(thread.id))?.status !== "working", "the turn to end");

    // The tap starts it on the tapper's own key, without a turn.
    const tap = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "Araştırmayı başlat" });
    await threadAgent.wake({ kind: "message", messageId: tap.id, body: tap.body, authorId: me, seq: tap.seq });
    await until(() => fakeClaude.session, "the session");
    const created = fakeClaude.requests.find((r) => r.method === "POST" && r.path === "/v1/sessions")!;
    expect(created.key).toBe("sk-ant-api03-test-key");
    expect(created.body!.budget).toEqual({ type: "limit", max_list_cost: { amount: "1000", currency: "USD" } });
    expect(JSON.stringify(created.body!.initial_events)).toContain("ücretsiz plan sınırlarını");
    const agentMade = fakeClaude.requests.find((r) => r.method === "POST" && r.path === "/v1/agents")!;
    expect(JSON.stringify(agentMade.body!.tools)).toContain('"web_search"');
    expect(prompts).toHaveLength(1);
    const line = await until(async () => (await messages(thread.id)).find((m) => m.authorKind === "agent" && parseResearch(m.body)), "the research card");
    const researchCard = async () => parseResearch((await messages(thread.id)).find((m) => m.id === line.id)!.body)!;
    expect(await researchCard()).toMatchObject({ status: "running", spentCents: 0, budgetCents: 1000, approverName: "İsmail", steps: [] });
    const researchId = fakeClaude.session!.metadata.myrel_research!;

    // Its searches and reads show on the card, newest first, and in the project's list.
    fakeClaude.session!.spent = "320";
    fakeClaude.session!.tools.push(
      { id: "sevt_t1", name: "web_search", input: { query: "Slack fiyatı 2026" }, at: "2026-11-13T10:00:01Z" },
      { id: "sevt_t2", name: "web_fetch", input: { url: "https://slack.com/pricing" }, at: "2026-11-13T10:00:02Z" },
    );
    await threadAgent.researchPoll({ id: researchId });
    fakeClaude.session!.tools.push({ id: "sevt_t3", name: "web_search", input: { query: "Teams Essentials fiyatı" }, at: "2026-11-13T10:00:03Z" });
    await threadAgent.researchPoll({ id: researchId });
    expect(await researchCard()).toMatchObject({
      status: "running",
      spentCents: 320,
      searches: 2,
      pages: 1,
      steps: [
        { kind: "search", text: "Teams Essentials fiyatı" },
        { kind: "read", text: "https://slack.com/pricing" },
        { kind: "search", text: "Slack fiyatı 2026" },
      ],
    });
    const list = (await (await api(`/api/projects/${project.id}/research`, { token })).json()) as { research: ResearchSummary[] };
    expect(list.research).toMatchObject([{ id: researchId, threadId: thread.id, threadTitle: "Fiyatlar", status: "running", spentCents: 320 }]);

    // It reaches its budget: a card asks whether to go on, and the approver adds as much again.
    fakeClaude.session!.status = "idle";
    fakeClaude.session!.stop = "budget_reached";
    fakeClaude.session!.spent = "1003";
    await threadAgent.researchPoll({ id: researchId });
    const budgetCard = await until(async () => (await messages(thread.id)).find((m) => m.body.includes("bütçesine ulaştı")), "the budget card");
    expect(budgetCard.body).toContain("10,00 USD ekle");
    const raise = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "10,00 USD ekle" });
    await threadAgent.wake({ kind: "message", messageId: raise.id, body: raise.body, authorId: me, seq: raise.seq });
    await until(() => fakeClaude.session!.budget === "2000", "the budget raised");

    // It finishes: the report goes to the project files and wakes the thread.
    fakeClaude.session!.stop = "end_turn";
    fakeClaude.session!.spent = "1450";
    fakeClaude.session!.report = "## Kısa cevap\n\nSlack ve Teams ücretli; [kaynak](https://example.com/pricing).";
    await threadAgent.researchPoll({ id: researchId });
    await until(() => prompts.length === 2, "the turn with the report");
    expect(prompts[1]).toContain('source="claude-research"');
    expect(prompts[1]).toContain("Slack ve Teams ücretli");
    const done = await until(async () => ((await researchCard()).status === "done" ? researchCard() : null), "the card at its end");
    expect(done).toMatchObject({ spentCents: 1450, budgetCents: 2000, summary: "Slack ve Teams ücretli; [kaynak](https://example.com/pricing)." });
    expect(done.partial).toBeUndefined();
    const path = done.report!;
    expect(path).toMatch(/^arastirmalar\/\d{4}-\d\d-\d\d-rakip-fiyatlari\.md$/);
    const after = (await (await api(`/api/projects/${project.id}/research`, { token })).json()) as { research: ResearchSummary[] };
    expect(after.research[0]).toMatchObject({ status: "done", report: path, spentCents: 1450 });
    const file = await projectAgent.readFileText(path);
    expect(file.text).toContain("Slack ve Teams ücretli");
    expect(file.text).toContain("> Türkiye'de ekip sohbet");
    close();
  });

  it("lets go of a start card people can no longer tap, replaces an untapped one, and gives a failed start a fresh card", { timeout: 60_000 }, async () => {
    const token = await signUp();
    await addAnthropicKey(token);
    const results: string[] = [];
    const ask = { title: "Entegratör şartları", question: "GİB özel entegratörü olmanın şartlarını resmî kaynaklarla çıkar." };
    const { project, close } = await agentProject(token, async (turn, index) => {
      if (index === 0) results.push((await turn.call("start_research", ask)).text);
      if (index === 1) {
        results.push((await turn.call("start_research", { ...ask, budget_usd: 40, why: "Bütçe 40 USD." })).text);
        results.push((await turn.call("start_research", { ...ask, budget_usd: 30, why: "Bütçe 30 USD." })).text);
      }
    });
    const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const messages = async (threadId: string) => (await projectAgent.getMessagesAfter(0, 500)).messages.filter((m: Message) => m.threadId === threadId);
    const cards = async (threadId: string) => (await messages(threadId)).filter((m) => m.authorKind === "agent" && m.body.includes("```decision"));
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: "Entegratör şartlarını araştır" });
    const thread = await projectAgent.createThread(root.id, "Entegratör");
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Research the integrator rules." });
    await until(() => results.length === 1, "the first card");
    await until(async () => (await projectAgent.getThread(thread.id))?.status !== "working", "the first turn to end");

    // Writing something else shows the card as answered on every client, so the ask is let go and the agent may ask again.
    const typed = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "40 USD araştırma bütçesi" });
    await threadAgent.wake({ kind: "message", messageId: typed.id, body: typed.body, authorId: me, seq: typed.seq });
    await until(() => results.length === 3, "the second turn's cards");
    expect(results[1]).toContain("A card asks people");
    // A second call before anyone tapped replaces the card: the old one loses its options.
    expect(results[2]).toContain("It replaces the card");
    // The first card stays as clients show it (answered by the typed message); the 40 USD one was withdrawn.
    const left = await cards(thread.id);
    expect(left).toHaveLength(2);
    const card = left[1];
    expect(card!.body).toContain("30,00 USD");
    expect((await messages(thread.id)).filter((m) => m.body.includes("kartı geri çekildi"))).toHaveLength(1);
    await until(async () => (await projectAgent.getThread(thread.id))?.status !== "working", "the second turn to end");

    // A start that fails (here: nobody known tapped it) says why and puts a fresh card up to tap again.
    const before = fakeClaude.requests.length;
    const tap = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "Araştırmayı başlat", pick: { messageId: card!.id, card: 0, question: "" } });
    await threadAgent.wake({ kind: "message", messageId: tap.id, body: tap.body, seq: tap.seq, pick: { messageId: card!.id, card: 0, question: "" } });
    const fresh = await until(async () => (await cards(thread.id)).find((m) => m.seq > card!.seq), "the fresh card");
    expect(fresh.body).toContain("30,00 USD");
    expect(fresh.body).toContain("Bütçe 30 USD.");
    expect((await messages(thread.id)).some((m) => m.authorKind === "system" && m.body.includes("Araştırma başlamadı"))).toBe(true);
    expect(fakeClaude.requests.length).toBe(before);
    // The fresh card starts it.
    const again = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "Araştırmayı başlat", pick: { messageId: fresh.id, card: 0, question: "" } });
    await threadAgent.wake({ kind: "message", messageId: again.id, body: again.body, authorId: me, seq: again.seq, pick: { messageId: fresh.id, card: 0, question: "" } });
    await until(() => fakeClaude.requests.some((r, i) => i >= before && r.method === "POST" && r.path === "/v1/sessions"), "the session");
    const created = fakeClaude.requests.findLast((r) => r.method === "POST" && r.path === "/v1/sessions")!;
    expect(created.body!.budget).toEqual({ type: "limit", max_list_cost: { amount: "3000", currency: "USD" } });
    close();
  });

  it("stops on the card's Stop with what it wrote so far", { timeout: 60_000 }, async () => {
    const token = await signUp();
    await addAnthropicKey(token);
    const prompts: string[] = [];
    const { project, close } = await agentProject(token, async (turn, index) => {
      prompts.push(turn.prompt);
      if (index === 0) {
        await turn.call("start_research", { title: "Kısa deneme", question: "Cloudflare Durable Objects alarm sınırlarını özetle, resmi kaynaklarla." });
      }
    });
    const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const messages = async (threadId: string) => (await projectAgent.getMessagesAfter(0, 500)).messages.filter((m: Message) => m.threadId === threadId);
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: "Alarm sınırlarını araştırır mısın?" });
    const thread = await projectAgent.createThread(root.id, "Alarmlar");
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Research alarm limits." });
    await until(async () => (await messages(thread.id)).some((m) => m.body.includes("```decision")), "the start card");
    await until(async () => (await projectAgent.getThread(thread.id))?.status !== "working", "the turn to end");
    const tap = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "Araştırmayı başlat" });
    await threadAgent.wake({ kind: "message", messageId: tap.id, body: tap.body, authorId: me, seq: tap.seq });
    const line = await until(async () => (await messages(thread.id)).find((m) => parseResearch(m.body)), "the research card");
    const researchId = parseResearch(line.body)!.id;

    const stop = await api(`/api/projects/${project.id}/research/${researchId}/stop`, { method: "POST", token, body: "{}" });
    expect(stop.status).toBe(204);
    expect(fakeClaude.session!.interrupted).toBe(true);
    fakeClaude.session!.status = "idle";
    fakeClaude.session!.stop = "end_turn";
    fakeClaude.session!.spent = "85";
    fakeClaude.session!.report = "## Kısa cevap\n\nEksik bir özet.";
    await threadAgent.researchPoll({ id: researchId });
    const done = await until(async () => {
      const c = parseResearch((await messages(thread.id)).find((m) => m.id === line.id)!.body);
      return c?.status === "done" ? c : null;
    }, "the stopped card");
    expect(done).toMatchObject({ partial: "stopped", stoppedBy: "İsmail", spentCents: 85, summary: "Eksik bir özet." });
    await until(() => prompts.length === 2, "the turn with what it had");
    expect(prompts[1]).toContain("İsmail stopped it");
    close();
  });
  it("starts at once on the person's key when their own message said to start it", { timeout: 60_000 }, async () => {
    const token = await signUp();
    await addAnthropicKey(token);
    const results: string[] = [];
    let said = "";
    let agentLine = "";
    const ask = { title: "Rakip fiyatları", question: "Türkiye'de ekip sohbet uygulamalarının 2026 fiyatlarını karşılaştır, resmî kaynaklarla." };
    const { project, close } = await agentProject(token, async (turn, index) => {
      if (index === 0) {
        // Not the agent's own words: the card asks.
        results.push((await turn.call("start_research", { ...ask, approved_by: agentLine })).text);
        // A budget the person did not name: the card asks (and replaces the first one).
        results.push((await turn.call("start_research", { ...ask, budget_usd: 30, approved_by: said })).text);
        // Their message, with the budget they named: it starts, and the untapped card goes.
        results.push((await turn.call("start_research", { ...ask, budget_usd: 20, approved_by: said })).text);
      }
    });
    const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const messages = async (threadId: string) => (await projectAgent.getMessagesAfter(0, 500)).messages.filter((m: Message) => m.threadId === threadId);
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: "Rakip fiyatlarını araştır, 20 USD bütçeyle araştırma başlatabilirsin." });
    said = root.id;
    agentLine = (await projectAgent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: "Araştırmayı başlatıyorum." })).id;
    const thread = await projectAgent.createThread(root.id, "Fiyatlar");
    const before = fakeClaude.requests.length;
    await (await getAgentByName(env.THREAD_AGENT, thread.id)).start({ projectId: project.id, threadId: thread.id, brief: "Research competitor prices; the person said to start it." });
    await until(() => results.length === 3, "the research calls");
    expect(results[0]).toContain("It did not start without asking: it is not a person's message.");
    expect(results[1]).toContain("needs the person to name it");
    expect(results[2]).toContain("started at once on İsmail's own Anthropic key");
    const created = fakeClaude.requests.find((r, i) => i >= before && r.method === "POST" && r.path === "/v1/sessions")!;
    expect(created.key).toBe("sk-ant-api03-test-key");
    expect(created.body!.budget).toEqual({ type: "limit", max_list_cost: { amount: "2000", currency: "USD" } });
    const line = await until(async () => (await messages(thread.id)).find((m) => parseResearch(m.body)), "the research card");
    expect(parseResearch(line.body)).toMatchObject({ status: "running", budgetCents: 2000, approverName: "İsmail" });
    // The cards asked before it started were withdrawn: none is left to tap.
    const left = (await messages(thread.id)).filter((m) => m.authorKind === "agent" && m.body.includes("```decision"));
    expect(left).toHaveLength(0);
    // Stop works as for a research started from its card.
    const stop = await api(`/api/projects/${project.id}/research/${parseResearch(line.body)!.id}/stop`, { method: "POST", token, body: "{}" });
    expect(stop.status).toBe(204);
    expect(fakeClaude.session!.interrupted).toBe(true);
    close();
  });
});
