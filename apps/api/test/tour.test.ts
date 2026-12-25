import { createDb, schema } from "@myrel/db";
import type { Message, ProjectTour } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { agentProject, api, signUp, type Turn, until } from "./fake-agent";

async function setup(run: (turn: Turn, index: number) => Promise<void> = async (turn) => void (await turn.call("reply", { text: "Done." }))) {
  const token = await signUp();
  const { user } = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
  const { project, turns } = await agentProject(token, run);
  const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
  const due = async (as = token) => ((await (await api(`/api/projects/${project.id}/tour`, { token: as })).json()) as ProjectTour).due;
  const post = (path: string, body: unknown = {}, as = token) => api(`/api/projects/${project.id}/tour/${path}`, { method: "POST", token: as, body: JSON.stringify(body) });
  const start = async (language = "en") => ((await (await post("start", { language })).json()) as { threadId: string }).threadId;
  const messages = async (threadId: string | null) => ((await agent.getMessagesAfter(0, 500)).messages as Message[]).filter((m) => m.threadId === threadId);
  const settled = (id: string) => until(async () => (await agent.getThread(id))?.status !== "working", "the turn to end", 400);
  return { token, me: user.id, project, agent, turns, due, post, start, messages, settled };
}

describe("getting to know the project", () => {
  it("is offered once something is connected, while the project has no instructions or notes", async () => {
    const s = await setup();
    // Its folder on the person's computer is connected, and that is all it has.
    expect(await s.due()).toBe(true);
    await s.agent.putMemory("deploy", { description: "How we deploy", content: "By hand." }, { kind: "user", id: s.me });
    expect(await s.due()).toBe(false);
    await s.agent.deleteMemory("deploy");
    expect(await s.due()).toBe(true);
    await s.agent.setInstructions("Write in Turkish.", { kind: "user", id: s.me });
    expect(await s.due()).toBe(false);
  });

  it("waits for something to read, a repository as well", async () => {
    const token = await signUp();
    const { user } = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
    const { project } = (await (await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Empty" }) })).json()) as { project: { id: string } };
    const due = async () => ((await (await api(`/api/projects/${project.id}/tour`, { token })).json()) as ProjectTour).due;
    expect(await due()).toBe(false);
    const at = new Date();
    const d = createDb(env.DB);
    await d.insert(schema.githubInstallations).values({ id: 77, accountLogin: "acme", accountType: "Organization", createdAt: at, updatedAt: at });
    await d
      .insert(schema.projectRepos)
      .values({ projectId: project.id, repoId: 7, installationId: 77, fullName: "acme/app", defaultBranch: "main", private: true, addedBy: user.id, createdAt: at });
    expect(await due()).toBe(true);
    // Read-only once archived, so nothing is offered.
    await api(`/api/projects/${project.id}/archive`, { method: "PUT", token, body: JSON.stringify({ archived: true }) });
    expect(await due()).toBe(false);
    expect((await api(`/api/projects/${project.id}/tour/start`, { method: "POST", token, body: "{}" })).status).toBe(409);
  });

  it("starts as the person's own ask, once, and is not offered again", async () => {
    const s = await setup();
    const [a, b] = await Promise.all([s.start("tr"), s.start("tr")]);
    expect(a).toBe(b);
    expect(await s.agent.listThreads()).toHaveLength(1);
    const thread = (await s.agent.getThread(a))!;
    expect(thread.title).toBe("Projeyi tanıma");
    expect((await s.messages(null)).find((m) => m.id === thread.rootMessageId)).toMatchObject({ authorKind: "user", authorId: s.me });
    expect(await s.due()).toBe(false);
    await until(() => s.turns.length >= 1, "the turn", 400);
    expect(s.turns[0]!.prompt).toContain("Only read.");
    await s.settled(a);
  });

  it("not now puts it away for everyone, and outsiders and members cannot answer", async () => {
    const s = await setup();
    const stranger = await signUp("Başka");
    expect((await s.post("start", {}, stranger)).status).toBe(404);
    expect((await api(`/api/projects/${s.project.id}/tour`, { token: stranger })).status).toBe(404);
    const other = (await (await api("/api/auth/get-session", { token: stranger })).json()) as { user: { id: string } };
    await createDb(env.DB).insert(schema.projectMembers).values({ projectId: s.project.id, userId: other.user.id, role: "member", createdAt: new Date() });
    expect(await s.due(stranger)).toBe(false);
    expect((await s.post("start", {}, stranger)).status).toBe(403);
    expect((await s.post("dismiss", {}, stranger)).status).toBe(403);
    expect((await s.post("dismiss")).status).toBe(204);
    expect(await s.due()).toBe(false);
    expect((await s.post("start")).status).toBe(404);
    expect(await s.agent.listThreads()).toEqual([]);
  });

  it("puts every proposal on its own card, saves none itself and has no tool to publish with", { timeout: 15_000 }, async () => {
    let refused = false;
    const s = await setup(async (turn, index) => {
      if (index === 0) {
        await turn.call("change_instructions", { find: "", replace: "Run pnpm check before a pull request." });
        for (let i = 1; i <= 5; i++) await turn.call("memory_write", { name: `note-${i}`, description: `Note ${i}`, content: `Fact ${i}.` });
        await turn.call("create_routine", { name: "Dependencies", prompt: "Look for updates.", cron: "0 9 * * 1", target: "project_chat" });
        // A tool the thread does not have answers with a protocol error, which has no result.
        refused = await turn.call("write_file", { path: "notes.md", content: "x" }).then((r) => r.isError, () => true);
      }
      await turn.call("reply", { text: "Seven proposals wait for you." });
    });
    const id = await s.start();
    await until(() => s.turns.length >= 1, "the turn", 400);
    await s.settled(id);
    const cards = (await s.messages(id)).filter((m) => m.body.includes("Allow this change"));
    expect(cards).toHaveLength(7);
    // It read nothing from outside, so no card says it did.
    expect(cards.some((m) => m.body.includes("outside the project"))).toBe(false);
    expect((await s.agent.getInstructions()).text).toBe("");
    expect(await s.agent.listMemory()).toEqual([]);
    expect(await s.agent.listRoutines()).toEqual([]);
    expect(refused).toBe(true);
    expect((await s.agent.listFiles()).some((f) => f.path === "notes.md")).toBe(false);

    // One allowed: that note is saved, the others still wait.
    const second = cards.find((m) => m.body.includes("note-2"))!;
    const pick = { messageId: second.id, card: 0 };
    const m = await s.agent.sendMessage({ threadId: id, authorKind: "user", authorId: s.me, body: "Allow this change", pick });
    const thread = await getAgentByName(env.THREAD_AGENT, id);
    await thread.wake({ kind: "message", messageId: m.id, body: m.body, authorId: s.me, seq: m.seq, pick });
    await until(async () => (await s.agent.listMemory()).length === 1, "the note", 400);
    expect((await s.agent.listMemory())[0]!.name).toBe("note-2");
  });
});
