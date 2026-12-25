import type { Project, Routine, ServerEvent } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { agentProject, signUp } from "./fake-agent";
import { resetFakeModel, setFakeModel } from "./fake-llm";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function until<T>(fn: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 160; i++) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const archive = (token: string, id: string, archived: boolean) =>
  api(`/api/projects/${id}/archive`, { method: "PUT", token, body: JSON.stringify({ archived }) });
const names = async (token: string, query = "") =>
  ((await (await api(`/api/projects${query}`, { token })).json()) as { projects: Project[] }).projects.map((p) => p.name);
const userId = async (token: string) => ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;

afterEach(resetFakeModel);

describe("archiving a project", () => {
  it("takes it out of the list and makes it read-only, for owners and admins to do and undo", async () => {
    const owner = await signUp();
    const member = await signUp();
    const stranger = await signUp();
    const created = await api("/api/projects", { method: "POST", token: owner, body: JSON.stringify({ name: "Done" }) });
    const { project } = (await created.json()) as { project: Project };
    expect(project.archivedAt).toBeNull();
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?1, ?2, 'member', ?3)")
      .bind(project.id, await userId(member), Date.now())
      .run();
    const base = `/api/projects/${project.id}`;
    const memory = (token: string) => api(`${base}/memory/Plan`, { method: "PUT", token, body: JSON.stringify({ description: "d", content: "c" }) });
    expect((await memory(owner)).status).toBe(200);

    expect((await archive(member, project.id, true)).status).toBe(403);
    expect((await archive(stranger, project.id, true)).status).toBe(404);
    const res = await archive(owner, project.id, true);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { project: Project }).project.archivedAt).toBeTruthy();

    expect(await names(owner)).toEqual([]);
    expect(await names(member, "?archived=true")).toEqual(["Done"]);
    // Reading goes on; changing does not, through any of the project's routes.
    expect((await api(`${base}/memory`, { token: member })).status).toBe(200);
    const refused = await memory(owner);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe("archived");
    expect((await api(`${base}/settings`, { method: "PATCH", token: owner, body: JSON.stringify({ name: "New" }) })).status).toBe(409);
    expect((await api(`${base}/routines`, { method: "POST", token: owner, body: "{}" })).status).toBe(409);
    // Whoever is not in it learns nothing.
    expect((await memory(stranger)).status).toBe(404);
    expect((await api(`${base}/memory/Plan`, { method: "PUT", body: "{}" })).status).toBe(401);
    // A person's own things stay theirs: the pin, and leaving.
    expect((await api(`${base}/pin`, { method: "PUT", token: owner, body: JSON.stringify({ pinned: true }) })).status).toBe(200);
    expect((await api(`${base}/members/${await userId(member)}`, { method: "DELETE", token: member })).status).toBeLessThan(300);

    expect((await archive(owner, project.id, false)).status).toBe(200);
    expect(await names(owner)).toEqual(["Done"]);
    expect(await names(owner, "?archived=true")).toEqual([]);
    expect((await memory(owner)).status).toBe(200);
  });

  it("stops the work and the routines, and lets both go on once restored", { timeout: 30_000 }, async () => {
    setFakeModel(() => ({ text: "", toolCalls: [] }));
    const token = await signUp();
    const me = await userId(token);
    let turns = 0;
    let release = () => {};
    const { project, frames, close } = await agentProject(token, async () => {
      turns++;
      if (turns === 1) await new Promise<void>((resolve) => (release = resolve));
    });
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const ws = (await api(`/api/projects/${project.id}/ws?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket" } })).webSocket!;
    const events: ServerEvent[] = [];
    ws.addEventListener("message", (e) => events.push(JSON.parse(e.data as string) as ServerEvent));
    ws.accept();

    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: "Uzun iş" });
    const thread = await agent.createThread(root.id, "Uzun iş");
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Work.", actor: me });
    await until(() => turns === 1, "the first turn");
    const daily = await agent.createRoutine(
      { name: "Daily", prompt: "Look.", target: { kind: "thread", threadId: thread.id }, schedule: { kind: "cron", cron: "0 9 * * *", timezone: "UTC" } },
      me,
    );
    expect(daily.nextRunAt).toBeTruthy();

    expect((await archive(token, project.id, true)).status).toBe(200);
    await until(() => frames.some((f) => f.type === "task.cancel"), "the turn being stopped");
    release();
    await until(() => events.some((e) => e.type === "project.archived" && e.archived), "the event");
    const routine = async () => (await agent.listRoutines()).find((r: Routine) => r.id === daily.id)!;
    expect((await routine()).nextRunAt).toBeNull();

    // Whatever would start work does nothing: the socket, a routine's alarm, a wake from GitHub.
    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "Devam" }));
    await until(() => events.some((e) => e.type === "error" && e.code === "archived"), "the refusal");
    await agent.runRoutine({ routineId: daily.id });
    await threadAgent.wake({ kind: "github", event: "CI failed" });
    expect((await agent.postFromHome(me, "Devam", thread.id)) as { error?: string }).toHaveProperty("error");
    await new Promise((r) => setTimeout(r, 300));
    expect(turns).toBe(1);

    expect((await archive(token, project.id, false)).status).toBe(200);
    expect((await routine()).nextRunAt).toBeTruthy();
    expect(turns).toBe(1);
    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "Devam" }));
    await until(() => turns === 2, "the turn after restoring");
    ws.close();
    close();
  });
});
