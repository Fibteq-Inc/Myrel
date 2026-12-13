import { decisionsIn, formatPlan, formatPlanUpdate, isPlanMessage, type Message, type Project, type ServerEvent, type Thread, type UsageSummary } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { coordinatorPrompt, fitCoordinatorPrompt } from "../src/agents/coordinator";
import type { ProjectAgent } from "../src/agents/project-agent";
import { agentProject, api, type Play, resetFakeGoalCheck, setFakeGoalCheck, signUp, until } from "./fake-agent";
import { type FakeRequest, resetFakeModel, setFakeModel } from "./fake-llm";

/** A project whose threads are worked by `play`, and a socket listening to it. */
async function setup(play: Play = () => {}, opts?: Parameters<typeof agentProject>[2]) {
  const token = await signUp();
  const computer = await agentProject(token, play, opts);
  const project: Project = computer.project;

  const ws = (await api(`/api/projects/${project.id}/ws?token=${encodeURIComponent(token)}`, {
    headers: { upgrade: "websocket" },
  })).webSocket!;
  const events: ServerEvent[] = [];
  ws.addEventListener("message", (e) => events.push(JSON.parse(e.data as string) as ServerEvent));
  ws.accept();
  const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
  return { project, ws, events, agent, token, turns: computer.turns, frames: computer.frames };
}

const call = (name: string, input: unknown) => ({ id: crypto.randomUUID(), name, input });
const isCoordinator = (r: FakeRequest) => r.system.includes("coordinator of a shared project chat");
const newMessageId = (prompt: string) => /\[(cmsg_[0-9A-Z]{26})\][^\n]*· NEW/.exec(prompt)?.[1];
/** The id of the NEW message whose text contains `text`, when several are new in one turn. */
const newMessageIdWith = (prompt: string, text: string) =>
  [...prompt.matchAll(/\[(cmsg_[0-9A-Z]{26})\][^\n]*· NEW\n((?: {4}[^\n]*(?:\n|$))*)/g)].find((m) => m[2]!.includes(text))?.[1];

afterEach(() => {
  resetFakeModel();
  resetFakeGoalCheck();
});

describe("coordinator and thread agent", () => {
  it("routes an ask into a thread whose agent answers there", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] }; // after its tool results, the model stops
      return {
        text: "",
        toolCalls: [
          call("start_thread", {
            message_id: newMessageId(req.prompt),
            title: "Durable Objects",
            instructions: "Explain Durable Objects briefly.",
            ack: "Durable Objects'i araştırıyorum.",
            project_ack: "Aldım, başlıyorum.",
          }),
        ],
      };
    });
    const play: Play = async (turn) => {
      await turn.call("reply", { text: "Durable Objects'i kısaca açıklayacağım." });
      const steps = (a: string, b: string) => [
        { text: "Researched", state: a },
        { text: "Benchmarks", state: b },
      ];
      await turn.call("update_plan", { title: "Durable Objects", steps: steps("active", "todo") });
      await turn.call("update_plan", { title: "Durable Objects", steps: steps("done", "skipped") });
      await turn.call("reply", { text: "Durable Objects are single-instance actors with storage." });
      return "Answered.";
    };

    const { project, ws, events, agent, turns } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "Durable Objects'i araştır" }));

    const thread = await until(async () => {
      const t = (await agent.listThreads())[0];
      return t?.status === "review_ready" ? t : null;
    }, "thread reply");
    expect(thread).toMatchObject({ title: "Durable Objects", statusText: "Durable Objects\n\n✓ Researched\n– Benchmarks",
      resolved: false,
    });

    // The project chat reads: the ask, the coordinator's "on it" line, then the thread card under it.
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m) => m.threadId === null);
    expect(chat.map((m) => [m.authorId === "coordinator" ? "coordinator" : "person", m.body])).toEqual([
      ["person", "Durable Objects'i araştır"],
      ["coordinator", "Aldım, başlıyorum."],
    ]);
    expect(thread.ackMessageId).toBe(chat[1]!.id);
    // People can open the brief under the "on it" line and under the thread's opening line.
    const brief = { kind: "brief", threadId: thread.id, note: "Explain Durable Objects briefly." };
    expect(chat[1]!.relay).toEqual(brief);

    const ctx = (await agent.getThreadContext(thread.id))!;
    expect(ctx.root.body).toBe("Durable Objects'i araştır");
    expect(ctx.messages.map((m) => [m.authorKind, m.authorId, m.body])).toEqual([
      ["agent", "coordinator", "Durable Objects'i araştırıyorum."],
      ["agent", "thread-agent", "Durable Objects'i kısaca açıklayacağım."],
      // One plan card right after the note, updated in place to the plan's last state.
      ["agent", "thread-agent", formatPlan("Durable Objects\n\n✓ Researched\n– Benchmarks")],
      ["agent", "thread-agent", "Durable Objects are single-instance actors with storage."],
    ]);
    expect(ctx.messages[0]!.relay).toEqual(brief);
    const card = ctx.messages[2]!;
    expect(
      events.some((e) => e.type === "message.created" && e.message.id === card.id && e.message.body.includes("✱ Researched")),
    ).toBe(true);
    expect(events.some((e) => e.type === "message.updated" && e.message.id === card.id && e.message.seq === card.seq)).toBe(true);

    // The thread's agent was the person's Claude Code in the project's folder, and saw the brief and the member's name.
    expect(turns).toHaveLength(1);
    expect(turns[0]!.start).toMatchObject({ cli: "claude", folder: "/Users/ismail/code/myrel" });
    expect(turns[0]!.prompt).toContain("You run as Claude Code on the person's own computer");
    expect(turns[0]!.prompt).toContain("Explain Durable Objects briefly.");
    expect(turns[0]!.prompt).toContain("İsmail (member)");
    // It replied itself, so its final message is not posted too.
    expect(ctx.messages.map((m) => m.body)).not.toContain("Answered.");

    // Clients heard about it live.
    await until(() => events.some((e) => e.type === "agent.activity" && e.threadId === thread.id && !e.active), "idle");
    expect(events.some((e) => e.type === "thread.updated" && e.thread.id === thread.id)).toBe(true);
    expect(project.id).toBe(thread.projectId);
    ws.close();
  });

  it("runs a thread split onto the coordinator's own post with the CLI it picks from the ask's offer", async () => {
    // One message asks for the same work from Claude Code and Codex CLI: a thread per CLI, the
    // second on the coordinator's own line. Before, that one silently ran with the folder's CLI.
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      if (req.turns === 1) {
        return {
          text: "",
          toolCalls: [
            call("start_thread", {
              message_id: newMessageId(req.prompt),
              title: "Maket (Claude)",
              instructions: "Make the mockup with Claude Code.",
              project_ack: "Başlıyorum.",
              cli: "claude",
              cli_reason: "Claude tarafı.",
            }),
            call("post_message", { text: "Codex tarafını da ayrı bir thread'de başlatıyorum." }),
          ],
        };
      }
      // Its own post is the newest tool result; the thread for the Codex side hangs under it.
      const post = /Posted (cmsg_[0-9A-Z]{26})/.exec(req.last)?.[1];
      if (!post) return { text: "", toolCalls: [] };
      return {
        text: "",
        toolCalls: [call("start_thread", { message_id: post, title: "Maket (Codex)", instructions: "Make the mockup with Codex CLI.", cli: "codex", cli_reason: "Codex tarafı." })],
      };
    });
    const token = await signUp();
    const computer = await agentProject(token, async () => "Done.", { clis: ["codex"], features: ["folders", "cancel", "agent", "agent-clis"] });
    const ws = (await api(`/api/projects/${computer.project.id}/ws?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket" } })).webSocket!;
    ws.accept();
    const agent = await getAgentByName(env.PROJECT_AGENT, computer.project.id);
    ws.send(JSON.stringify({ type: "message.send", body: "Hem Claude'a hem Codex'e maket yaptır", clis: ["claude", "codex"] }));

    const threads = await until(async () => {
      const list = await agent.listThreads();
      return list.length === 2 && list.every((t) => t.cli) ? list : null;
    }, "two threads with a CLI");
    expect(threads.map((t) => [t.title, t.cli?.id, t.cli?.by, t.cli?.options])).toEqual([
      ["Maket (Claude)", "claude", "coordinator", ["claude", "codex"]],
      ["Maket (Codex)", "codex", "coordinator", ["claude", "codex"]],
    ]);
    // Each thread's turn started with its own CLI on the computer.
    await until(() => (computer.turns.length === 2 ? computer.turns : null), "two turns");
    expect(computer.turns.map((t) => [t.threadId, t.start.cli]).sort()).toEqual(threads.map((t) => [t.id, t.cli!.id]).sort());
    ws.close();
  }, 15_000);

  it("runs a goal's threads with the CLI picked for it in the goal form, the ones it opens later too", async () => {
    // Seen on 2026-12-09: MiniMax picked in the CLI button, then the goal form opened in the message
    // box's place; its message carried no CLI, so the goal's thread ran with the folder's Claude Code.
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      const ask = newMessageId(req.prompt);
      if (req.turns === 1 && ask) {
        return { text: "", toolCalls: [call("start_thread", { message_id: ask, title: "Senaryo", instructions: "Write the script.", project_ack: "Başlıyorum." })] };
      }
      // The goal's wake: no person wrote, so the next step goes on a post of its own.
      if (req.turns === 1) return { text: "", toolCalls: [call("post_message", { text: "Sahnelere geçiyorum." })] };
      const post = /Posted (cmsg_[0-9A-Z]{26})/.exec(req.last)?.[1];
      return post ? { text: "", toolCalls: [call("start_thread", { message_id: post, title: "Sahneler", instructions: "Plan the scenes." })] } : { text: "", toolCalls: [] };
    });
    const token = await signUp();
    const computer = await agentProject(token, async () => "Done.", { clis: ["codex"], features: ["folders", "cancel", "agent", "agent-clis"] });
    const ws = (await api(`/api/projects/${computer.project.id}/ws?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket" } })).webSocket!;
    ws.accept();
    const agent = await getAgentByName(env.PROJECT_AGENT, computer.project.id);
    const until_ = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    ws.send(JSON.stringify({ type: "goal.set", body: "Goal: a commercial, Codex only", text: "A commercial", until: until_, budget: null, criterion: null, clis: ["codex"] }));

    const first = await until(async () => (await agent.listThreads())[0] ?? null, "the goal's first thread");
    expect(first.cli).toMatchObject({ id: "codex", by: "person" });
    const asked = (await agent.getMessagesAfter(0)).messages.find((m: Message) => m.body === "Goal: a commercial, Codex only");
    expect(asked?.clis).toEqual(["codex"]);

    // A later wake of the goal opens another thread on the coordinator's own post: the goal's CLI again.
    await until(() => (computer.turns.length === 1 ? true : null), "the first turn");
    await runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => (instance as unknown as { wakeGoal(r: string): Promise<void> }).wakeGoal("idle"));
    const second = await until(async () => (await agent.listThreads()).find((t) => t.title === "Sahneler") ?? null, "the goal's next thread");
    expect(second.cli).toMatchObject({ id: "codex" });
    await until(() => (computer.turns.length === 2 ? true : null), "two turns");
    expect(computer.turns.map((t) => t.start.cli)).toEqual(["codex", "codex"]);
    ws.close();
  }, 20_000);

  it("keeps the goal's CLIs to the goal's own threads when a routine or a person's message wakes the coordinator too", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      if (req.turns === 1) prompts.push(req.prompt);
      const post = /Posted (cmsg_[0-9A-Z]{26})/.exec(req.last)?.[1];
      if (req.prompt.includes("## Routines that just ran")) {
        if (req.turns === 1) return { text: "", toolCalls: [call("post_message", { text: "Rutin: logoyu kontrol ediyorum." })] };
        return post ? { text: "", toolCalls: [call("start_thread", { message_id: post, title: "Logo", instructions: "Check the logo." })] } : { text: "", toolCalls: [] };
      }
      if (req.prompt.includes("Also write the jingle")) {
        // The goal woke in the same turn as a person's ask: the goal's next step says it is the goal's.
        if (req.turns === 1) return { text: "", toolCalls: [call("post_message", { text: "Hedef: sahneler." })] };
        return post
          ? { text: "", toolCalls: [call("start_thread", { message_id: post, title: "Sahneler", instructions: "Plan the scenes.", for_goal: true, cli: "codex", cli_reason: "Hedef için seçildi." })] }
          : { text: "", toolCalls: [] };
      }
      return { text: "", toolCalls: [] };
    });
    const token = await signUp();
    const computer = await agentProject(token, async () => "Done.", { clis: ["codex"], features: ["folders", "cancel", "agent", "agent-clis"] });
    const ws = (await api(`/api/projects/${computer.project.id}/ws?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket" } })).webSocket!;
    ws.accept();
    const agent = await getAgentByName(env.PROJECT_AGENT, computer.project.id);
    const end = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    ws.send(JSON.stringify({ type: "goal.set", body: "Goal: a commercial", text: "A commercial", until: end, budget: null, criterion: null, clis: ["claude", "codex"] }));
    const goal = await until(async () => (await agent.getGoal()) ?? null, "the goal");
    await until(() => prompts.find((p) => p.includes("Goal: a commercial")) ?? null, "the goal's first turn");

    // A member's routine alone: its thread works for the routine's person with the folder's CLI, not the goal's.
    const routine = await agent.createRoutine(
      { name: "Logo", prompt: "Check the logo.", target: { kind: "coordinator" }, schedule: { kind: "once", at: new Date(Date.now() + 3600_000).toISOString() } },
      goal.createdBy,
    );
    await agent.runRoutineNow(routine.id);
    const logo = await until(async () => (await agent.listThreads()).find((t) => t.title === "Logo") ?? null, "the routine's thread");
    expect(logo.cli).toBeNull();

    // The goal's wake and a person's ask in one turn: the thread marked for_goal takes the goal's CLIs.
    await runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => {
      instance.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES ('goal', ${JSON.stringify({ kind: "goal", reason: "idle", goal: goal.createdAt })})`;
    });
    ws.send(JSON.stringify({ type: "message.send", body: "Also write the jingle" }));
    const scenes = await until(async () => (await agent.listThreads()).find((t) => t.title === "Sahneler") ?? null, "the goal's next thread");
    expect(scenes.cli).toMatchObject({ id: "codex", by: "coordinator", options: ["claude", "codex"] });
    // The coordinator saw the goal's CLIs and the limits of the computer they run on.
    const mixed = prompts.find((p) => p.includes("Also write the jingle"))!;
    expect(mixed).toContain("CLIs picked for it: Claude Code [claude], Codex CLI [codex]");
    expect(mixed).toContain("## The goal setter's computer's CLIs");
    ws.close();
  }, 30_000);

  it("starts a goal's thread only on the coordinator's own post of the turn, and only for the goal the turn showed", async () => {
    setFakeModel(() => ({ text: "", toolCalls: [] }));
    const { ws, agent } = await setup();
    const end = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    ws.send(JSON.stringify({ type: "goal.set", body: "Goal: the first one", text: "First", until: end, budget: null, criterion: null }));
    const first = await until(async () => (await agent.getGoal()) ?? null, "the goal");
    type Host = { post(body: string): Message; checkGoalThread(root: Message, forGoal: boolean): void };
    type Inside = { coordinatorHost(...args: unknown[]): Host; getMessage(id: string): Message | null; startGoal(input: object): Promise<unknown> };
    await runInDurableObject(agent as unknown as DurableObjectStub, async (instance: ProjectAgent) => {
      const inside = instance as unknown as Inside;
      const turnGoal = { createdAt: first.createdAt, createdBy: first.createdBy, clis: ["codex"], auto: false };
      const host = inside.coordinatorHost(undefined, undefined, undefined, undefined, null, [], [], turnGoal);
      const asked = inside.getMessage((await instance.getMessagesAfter(0)).messages.find((m: Message) => m.body === "Goal: the first one")!.id)!;
      // Someone else's message (a person's ask, a routine's post) cannot carry the goal on.
      expect(() => host.checkGoalThread(asked, true)).toThrow(/post of yours from this turn/);
      const post = host.post("Next step for the goal.");
      expect(() => host.checkGoalThread(post, true)).not.toThrow();
      // Another goal opened meanwhile: the old goal's thread does not start for its CLIs or its person.
      await inside.startGoal({ createdBy: first.createdBy, text: "Second", until: new Date(Date.now() + 3600_000), budget: null, criterion: null });
      expect(() => host.checkGoalThread(post, true)).toThrow(/changed during this turn/);
      // Without for_goal a post is no goal thread unless only the goal woke the turn.
      expect(() => host.checkGoalThread(post, false)).not.toThrow();
      const auto = inside.coordinatorHost(undefined, undefined, undefined, undefined, null, ["codex"], [], { ...turnGoal, auto: true });
      expect(() => auto.checkGoalThread(auto.post("Next."), false)).toThrow(/changed during this turn/);
    });
    ws.close();
  });

  it("ends only the goal that woke the turn, not one opened while the coordinator was answering", async () => {
    setFakeModel(() => ({ text: "", toolCalls: [] }));
    const { ws, agent } = await setup();
    const goalSet = (text: string) => ({ type: "goal.set", body: `Goal: ${text}`, text, until: new Date(Date.now() + 3600_000).toISOString(), budget: null, criterion: null });
    ws.send(JSON.stringify(goalSet("First")));
    const first = await until(async () => (await agent.getGoal()) ?? null, "the first goal");
    // The first goal's "end" wake is being answered when someone opens a second goal.
    ws.send(JSON.stringify(goalSet("Second")));
    const second = await until(async () => {
      const g = await agent.getGoal();
      return g && g.createdAt !== first.createdAt ? g : null;
    }, "the second goal");
    type Inside = { settleGoal(wake: "idle" | "end" | null, wokenAt?: string): void };
    await runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => {
      // The old turn settles last: the second goal stays open, with its idle count untouched.
      (instance as unknown as Inside).settleGoal("end", first.createdAt);
      (instance as unknown as Inside).settleGoal("idle", first.createdAt);
    });
    expect(await agent.getGoal()).toMatchObject({ text: "Second", createdAt: second.createdAt, idle: 0 });
    await runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => {
      (instance as unknown as Inside).settleGoal("end", second.createdAt);
    });
    expect(await agent.getGoal()).toBeFalsy();
    ws.close();
  }, 20_000);

  it("drops an old goal's end wake when another goal opened before the turn took it", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (isCoordinator(req) && req.turns === 1) prompts.push(req.prompt);
      return { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup();
    const goalSet = (text: string) => ({ type: "goal.set", body: `Goal: ${text}`, text, until: new Date(Date.now() + 3600_000).toISOString(), budget: null, criterion: null });
    ws.send(JSON.stringify(goalSet("First")));
    const first = await until(async () => (await agent.getGoal()) ?? null, "the first goal");
    await until(() => prompts.find((p) => p.includes("Goal: First")) ?? null, "the first goal's turn");
    // The first goal's end is queued (its time or budget ran out), but no turn takes it yet.
    type Inside = { notifyCoordinator(item: object): Promise<void>; coordinatorTaken: number };
    const queued = await runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => {
      const inside = instance as unknown as Inside;
      instance.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES ('goal', ${JSON.stringify({ kind: "goal", reason: "end", goal: first.createdAt })})`;
      // An older wake, from before wakes named their goal.
      instance.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES ('goal', ${JSON.stringify({ kind: "goal", reason: "end" })})`;
      return inside.coordinatorTaken;
    });
    expect(queued).toBeGreaterThan(0);
    // Then a second goal opens, and the turn takes both its message and the old wakes.
    ws.send(JSON.stringify(goalSet("Second")));
    await until(() => prompts.find((p) => p.includes("Goal: Second")) ?? null, "the second goal's turn");
    await agent.coordinatorTurn();
    const goal = await agent.getGoal();
    expect(goal).toMatchObject({ text: "Second" });
    expect(goal!.createdAt).not.toBe(first.createdAt);
    // Its wake is no "end" for it, and it was not counted as one of its automatic wakes either.
    expect(prompts.at(-1)).not.toContain("The standing goal's time");
    expect(goal!.wakes).toBe(0);
    ws.close();
  }, 20_000);

  it("leaves a goal opened while the coordinator ends the old one with finish_goal", async () => {
    let swap: (() => void) | null = null;
    const results: string[] = [];
    setFakeModel((req) => {
      if (!isCoordinator(req) || !req.prompt.includes("The standing goal's time")) return { text: "", toolCalls: [] };
      if (req.turns > 1) {
        results.push(req.last);
        return { text: "", toolCalls: [] };
      }
      // While the model writes the first goal's summary, a person opens a second goal.
      swap?.();
      swap = null;
      return { text: "", toolCalls: [call("finish_goal", { summary: "Bitti." })] };
    });
    const { ws, agent } = await setup();
    ws.send(JSON.stringify({ type: "goal.set", body: "Goal: First", text: "First", until: new Date(Date.now() + 3600_000).toISOString(), budget: null, criterion: null }));
    const first = await until(async () => (await agent.getGoal()) ?? null, "the first goal");
    await agent.coordinatorTurn();
    const second = new Date(Date.parse(first.createdAt) + 1000).toISOString();
    await runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => {
      swap = () => instance.sql`UPDATE coordinator_goal SET text = 'Second', created_at = ${second} WHERE id = 1`;
      // The first goal's time ran out: its end wakes the coordinator.
      instance.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES ('goal', ${JSON.stringify({ kind: "goal", reason: "end", goal: first.createdAt })})`;
    });
    await agent.coordinatorTurn();
    await until(() => results[0] ?? null, "finish_goal's result");
    expect(results[0]).toContain("The standing goal changed during this turn");
    expect(await agent.getGoal()).toMatchObject({ text: "Second", createdAt: second });
    ws.close();
  }, 20_000);

  // A whole thread turn of seven tool calls: about a second locally, past the default 5 s on a busy CI runner.
  it("notes plan steps added while the plan card sits further up, one note for changes in a row", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      return {
        text: "",
        toolCalls: [
          call("start_thread", { message_id: newMessageId(req.prompt), title: "Fix", instructions: "Fix it.", project_ack: "Tamam." }),
        ],
      };
    });
    const plan = (...steps: [string, string][]) => ({ title: "Fix", steps: steps.map(([text, state]) => ({ text, state })) });
    const play: Play = async (turn) => {
      await turn.call("update_plan", plan(["Read", "active"], ["Fix", "todo"]));
      // The card is still the last message: an added step is in view, no note.
      await turn.call("update_plan", plan(["Read", "active"], ["Fix", "todo"], ["Test", "todo"]));
      await turn.call("reply", { text: "Read the code." });
      // Ticks alone make no note.
      await turn.call("update_plan", plan(["Read", "done"], ["Fix", "active"], ["Test", "todo"]));
      // Now the card is behind the reply: a note, then a second change lands in the same note.
      await turn.call("update_plan", plan(["Read", "done"], ["Fix", "active"], ["Test", "todo"], ["Mobile", "todo"]));
      await turn.call("update_plan", plan(["Read", "done"], ["Fix", "failed"], ["Mobile", "todo"], ["Docs", "todo"]));
      await turn.call("reply", { text: "Fix failed." });
      // After another message, a new note.
      await turn.call("update_plan", plan(["Read", "done"], ["Fix", "failed"], ["Mobile", "todo"], ["Docs", "todo"], ["Retry", "active"]));
      return "Done.";
    };

    const { ws, agent } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "Fix it" }));
    const thread = await until(async () => {
      const t = (await agent.listThreads())[0];
      return t?.status === "review_ready" ? t : null;
    }, "thread done");

    const ctx = (await agent.getThreadContext(thread.id))!;
    expect(ctx.messages.filter((m) => m.authorId === "thread-agent").map((m) => m.body)).toEqual([
      formatPlan("Fix\n\n✓ Read\n✗ Fix\n○ Mobile\n○ Docs\n✱ Retry"),
      "Read the code.",
      formatPlanUpdate({ added: ["Mobile", "Docs"], removed: ["Test"], failed: ["Fix"] }),
      "Fix failed.",
      formatPlanUpdate({ added: ["Retry"], removed: [], failed: [] }),
    ]);
    // The notes are the plan's bookkeeping, not replies.
    expect(ctx.messages.filter((m) => m.authorId === "thread-agent" && !isPlanMessage(m.body))).toHaveLength(2);
    ws.close();
  }, 15_000);

  it("opens a new plan card under the new ask when a resolved thread gets more work", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Fix", instructions: "Fix it.", project_ack: "Tamam." })] }
        : { text: "", toolCalls: [] };
    });
    const plan = (...steps: [string, string][]) => ({ title: "Fix", steps: steps.map(([text, state]) => ({ text, state })) });
    const prompts: string[] = [];
    const play: Play = async (turn, index) => {
      prompts.push(turn.prompt);
      if (index === 0) {
        await turn.call("update_plan", plan(["Build", "done"]));
        await turn.call("reply", { text: "Built." });
        await turn.call("resolve_thread");
      } else if (index === 1) {
        // Same title as the finished plan: it still gets a card of its own at the end.
        await turn.call("update_plan", plan(["Tests", "done"]));
        await turn.call("reply", { text: "Tested." });
      } else {
        // The thread was waiting on the person, not resolved: the same round's card grows.
        await turn.call("update_plan", plan(["Tests", "done"], ["Docs", "done"]));
        await turn.call("reply", { text: "Documented." });
      }
    };

    const { ws, agent } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "Fix it" }));
    const thread: Thread = await until(async () => {
      const t = (await agent.listThreads())[0];
      return t?.resolved ? t : null;
    }, "resolved");
    const agentBodies = async () =>
      (await agent.getThreadContext(thread.id))!.messages.filter((m: Message) => m.authorId === "thread-agent").map((m: Message) => m.body);

    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "Add tests too" }));
    await until(async () => (await agentBodies()).includes("Tested."), "second round");
    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "And docs" }));
    await until(async () => (await agentBodies()).includes("Documented."), "third turn");

    expect(await agentBodies()).toEqual([
      formatPlan("Fix\n\n✓ Build"),
      "Built.",
      formatPlan("Fix\n\n✓ Tests\n✓ Docs"),
      "Tested.",
      formatPlanUpdate({ added: ["Docs"], removed: [], failed: [] }),
      "Documented.",
    ]);
    // The reopened turn is told its plan is finished, the next one sees the new round's plan as current.
    expect(prompts[1]).toContain("## Your plan from the earlier round");
    expect(prompts[2]).toContain("## Your current plan, as the thread shows it\nFix\n\n✓ Tests");
    ws.close();
    // Three turns in a row: about 1.5 s alone, past 5 s on a busy CI runner.
  }, 15_000);

  it("refuses to open a thread on a person's message without an acknowledgement line", async () => {
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      const message_id = newMessageId(req.prompt);
      // First try without project_ack; after the tool error (two more messages), try again with it.
      if (req.turns === 1) return { text: "", toolCalls: [call("start_thread", { message_id, title: "X", instructions: "Do X." })] };
      if (req.turns === 3) {
        return {
          text: "",
          toolCalls: [call("start_thread", { message_id, title: "X", instructions: "Do X.", project_ack: "Tamamdır." })],
        };
      }
      return { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup();
    ws.send(JSON.stringify({ type: "message.send", body: "X'i yap" }));

    const thread = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    const ack = (await agent.getMessage(thread.ackMessageId!))!;
    expect(ack).toMatchObject({ threadId: null, authorId: "coordinator", body: "Tamamdır." });
    expect(await agent.listThreads()).toHaveLength(1);
    ws.close();
  });

  it("opens a thread in the cloud when the coordinator says why, even with the person's computer online", async () => {
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      const message_id = newMessageId(req.prompt);
      const input = { message_id, title: "Push", instructions: "Push the branch.", project_ack: "Bulutta başlıyorum.", cloud: true };
      // First without cloud_reason; after the tool error (two more messages), with it.
      if (req.turns === 1) return { text: "", toolCalls: [call("start_thread", input)] };
      if (req.turns === 3) return { text: "", toolCalls: [call("start_thread", { ...input, cloud_reason: "Bu bilgisayarda GitHub kimliği yok." })] };
      return { text: "", toolCalls: [] };
    });
    const { ws, agent, turns } = await setup();
    ws.send(JSON.stringify({ type: "message.send", body: "Bulutta push et" }));

    const thread = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    expect(thread.runner).toEqual({ id: "cloud", by: "coordinator", reason: "Bu bilgisayarda GitHub kimliği yok." });
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    // The cloud turn fails here: this test runtime has no sandbox. It never reached the computer.
    await until(async () => (await threadAgent.getTasks())[0]?.status === "failed", "cloud turn");
    expect((await threadAgent.getTasks())[0]).toMatchObject({ backend: "sandbox" });
    expect(turns).toHaveLength(0);
    ws.close();
  });

  it("refuses a second thread for the same ask sent again", async () => {
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      if (req.turns === 1) {
        const message_id = newMessageId(req.prompt);
        return {
          text: "",
          toolCalls: [call("start_thread", { message_id, title: "Test PR", instructions: "Open a test PR.", project_ack: "Başlıyorum." })],
        };
      }
      // After the refusal, the coordinator says so instead.
      if (req.turns === 3 && req.prompt.includes("küçük bir test")) {
        return { text: "", toolCalls: [call("post_message", { text: "Zaten o thread'de." })] };
      }
      return { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup();
    ws.send(JSON.stringify({ type: "message.send", body: "Küçük bir test PR'ı oluşturur musun?" }));
    await until(async () => (await agent.listThreads())[0] ?? null, "first thread");
    ws.send(JSON.stringify({ type: "message.send", body: "küçük bir test PR'ı oluşturur musun" }));
    await until(
      async () => (await agent.getMessagesAfter(0)).messages.find((m) => m.body === "Zaten o thread'de.") ?? null,
      "refusal handled",
    );
    expect(await agent.listThreads()).toHaveLength(1);
    ws.close();
  });

  it("lets the coordinator close a thread it opened by mistake, and reopens it on a reply", async () => {
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      // After close_thread refused, the coordinator leaves it.
      if (req.turns === 3 && req.prompt.includes("Boşver yine")) {
        return { text: "", toolCalls: [call("post_message", { text: "Açık bıraktım." })] };
      }
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const message_id = newMessageId(req.prompt);
      const open = /↳ thread \[(thr_[0-9A-Z]{26})\]/.exec(req.prompt)?.[1];
      if (open && req.prompt.includes("Boşver")) {
        return { text: "", toolCalls: [call("close_thread", { thread_id: open, reason: "cancelled", note: "Bunu kapattım." })] };
      }
      return {
        text: "",
        toolCalls: [call("start_thread", { message_id, title: "X", instructions: "Do X.", project_ack: "Başlıyorum." })],
      };
    });
    const { ws, agent } = await setup();
    ws.send(JSON.stringify({ type: "message.send", body: "X'i yap" }));
    const opened = await until(async () => {
      const t = (await agent.listThreads())[0];
      return t?.status === "review_ready" ? t : null;
    }, "thread");
    ws.send(JSON.stringify({ type: "message.send", body: "Boşver, gerek yok" }));

    const closed = await until(async () => {
      const t = (await agent.getThread(opened.id))!;
      return t.closeReason ? t : null;
    }, "closed");
    expect(closed).toMatchObject({ resolved: true, status: "done", closeReason: "cancelled", duplicateOf: null });
    const all = (await agent.getMessagesAfter(0)).messages;
    expect(all.filter((m) => m.threadId === null).map((m) => m.body)).toContain("Bunu kapattım.");
    expect(all.find((m) => m.threadId === opened.id && m.authorKind === "system")?.body).toBe("Bunu kapattım.");
    expect(await agent.listThreads()).toHaveLength(1);

    // Writing in it opens it again, without the close reason.
    ws.send(JSON.stringify({ type: "message.send", threadId: opened.id, body: "Aslında yap" }));
    const reopened = await until(async () => {
      const t = (await agent.getThread(opened.id))!;
      return t.resolved ? null : t;
    }, "reopened");
    expect(reopened.closeReason).toBeNull();

    // Now that a person wrote in it, only a person may close it.
    ws.send(JSON.stringify({ type: "message.send", body: "Boşver yine" }));
    await until(async () => (await agent.getMessagesAfter(0)).messages.find((m) => m.body === "Açık bıraktım.") ?? null, "refused");
    expect((await agent.getThread(opened.id))!.resolved).toBe(false);
    ws.close();
  });

  it("wakes the thread agent on a reply in the thread, and lets it ask the coordinator", async () => {
    const requests: string[] = [];
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      if (req.prompt.includes("Requests from thread agents")) {
        requests.push(req.prompt);
        const asking = /Thread \[(thr_[0-9A-Z]{26})\] asks/.exec(req.prompt)![1];
        return { text: "", toolCalls: [call("message_thread", { thread_id: asking, note: "Ask the person first." })] };
      }
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Deploy", instructions: "Deploy it.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const play: Play = async (turn) => {
      const latest = turn.prompt.slice(turn.prompt.lastIndexOf("## Thread so far"));
      if (latest.includes("thanks")) {
        await turn.call("reply", { text: "Done." });
        await turn.call("resolve_thread");
      } else if (turn.prompt.includes("Ask the person first.")) {
        await turn.call("reply", { text: "Deploy now? Yes / No" });
      } else {
        await turn.call("request_coordinator", { kind: "permission", reason: "Deploying is irreversible." });
      }
    };

    const { ws, agent } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "deploy the site" }));

    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    const threadId = thread.id;
    const bodies = async () => ((await agent.getThreadContext(threadId))?.messages ?? []).map((m: Message) => m.body);
    await until(async () => (await bodies()).includes("Deploy now? Yes / No"), "question after coordinator note");
    expect(requests[0]).toContain("asks (permission): Deploying is irreversible.");
    // The coordinator's answer shows in the thread as one line people can open.
    const answer = (await agent.getThreadContext(threadId))!.messages.find((m: Message) => m.relay?.kind === "reply");
    expect(answer).toMatchObject({ authorId: "coordinator", body: "The coordinator answered.", relay: { threadId, note: "Ask the person first." } });
    expect((await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null && m.relay?.kind === "reply")).toEqual([]);

    ws.send(JSON.stringify({ type: "message.send", threadId, body: "thanks, all good" }));
    const done = await until(async () => {
      const t = await agent.getThread(threadId);
      return t?.resolved ? t : null;
    }, "resolved");
    expect(done.status).toBe("done");
    expect(await bodies()).toContain("Done.");
    ws.close();
  });

  it("tells the coordinator a thread waiting on it runs no turn, though its status still says working", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      prompts.push(req.prompt);
      // The request is left unanswered, so the thread stays waiting on the coordinator.
      if (req.prompt.includes("Requests from thread agents")) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id && req.prompt.includes("render the cliff")
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Cliff shots", instructions: "Render the cliff.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const play: Play = async (turn) => {
      await turn.call("request_coordinator", { kind: "routing", reason: "Give me the shared editor when it is free." });
    };
    const { ws, agent } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "render the cliff" }));
    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    await until(() => (prompts.some((p) => p.includes("Requests from thread agents")) ? true : null), "the request");
    const agentOf = await getAgentByName(env.THREAD_AGENT, thread.id);
    await until(async () => ((await agentOf.turnState()) === "idle" ? true : null), "thread turn over");
    expect((await agent.getThread(thread.id))?.status).toBe("working");

    ws.send(JSON.stringify({ type: "message.send", body: "what is running now?" }));
    const asked = await until(() => prompts.find((p) => p.includes("what is running now?")) ?? null, "coordinator turn");
    expect(asked).toContain(`[${thread.id}] "Cliff shots" · working · started on`);
    expect(asked).toContain("no turn running now: it is idle, waiting for your answer or note");
    expect(asked).not.toContain("a turn is running now");
    ws.close();
  });

  it("keeps a thread on its person's computer when the coordinator passes it news nobody asked for in the chat", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      if (req.prompt.includes("Requests from thread agents")) {
        const asking = /Thread \[(thr_[0-9A-Z]{26})\] asks/.exec(req.prompt)![1];
        // A follow-up (with a line in the project chat), though no person wrote this turn.
        return { text: "", toolCalls: [call("message_thread", { thread_id: asking, note: "The other side agreed.", project_ack: "Passed it on." })] };
      }
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Contract", instructions: "Agree the contract.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const play: Play = async (turn, index) => {
      if (index === 0) await turn.call("request_coordinator", { kind: "routing", reason: "Waiting on the other thread." });
      else await turn.call("reply", { text: "Continuing on the computer." });
    };
    const { ws, agent, turns } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "agree the contract" }));
    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    const bodies = async () => ((await agent.getThreadContext(thread.id))?.messages ?? []).map((m: Message) => m.body);
    // The forwarded news is worked on the same computer, not in the cloud for nobody.
    await until(async () => (await bodies()).includes("Continuing on the computer."), "the follow-up turn on the computer");
    expect(turns).toHaveLength(2);
    expect(turns[1]!.prompt).toContain("The other side agreed.");
    ws.close();
  });

  it("keeps a thread on its person's computer when the coordinator follows it up from a routine it made itself", async () => {
    let threadId = "";
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      if (req.prompt.includes("## Routines that just ran")) {
        // Its own check-in ran: it nudges the open thread instead of starting one.
        return { text: "", toolCalls: [call("message_thread", { thread_id: threadId, note: "Your turn with the editor.", project_ack: "Nudged it." })] };
      }
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Screens", instructions: "Take the screenshots.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const play: Play = async (turn, index) => {
      await turn.call("reply", { text: index === 0 ? "Waiting for the editor." : "Taking them on the computer." });
    };
    const { ws, agent, turns } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "take the screenshots" }));
    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    threadId = thread.id;
    const bodies = async () => ((await agent.getThreadContext(thread.id))?.messages ?? []).map((m: Message) => m.body);
    await until(async () => (await bodies()).includes("Waiting for the editor.") || null, "the first turn");
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await until(async () => ((await threadAgent.turnState()) === "idle" ? true : null), "first turn over");

    const routine = await agent.createRoutine(
      { name: "Check in", prompt: "Look at the open threads.", target: { kind: "coordinator" }, schedule: { kind: "once", at: new Date(Date.now() + 3600_000).toISOString() } },
      "agent",
    );
    await agent.runRoutineNow(routine.id);
    // Not a turn for nobody in the cloud: the same computer, for the person the thread works for.
    await until(async () => (await bodies()).includes("Taking them on the computer.") || null, "the follow-up turn on the computer");
    expect(turns).toHaveLength(2);
    expect(turns[1]!.prompt).toContain("Your turn with the editor.");
    ws.close();
  });

  it("opens a thread the coordinator starts on another thread's report for the person that thread works for", async () => {
    setFakeModel((req) => {
      if (req.prompt.includes("Requests from thread agents")) {
        // The coordinator posts its own line in the project chat and opens a thread on it.
        if (req.turns === 1) return { text: "", toolCalls: [call("post_message", { text: "CI is red; opening a thread for it." })] };
        const posted = /Posted (cmsg_[0-9A-Z]{26})/.exec(req.last)?.[1];
        return posted
          ? { text: "", toolCalls: [call("start_thread", { message_id: posted, title: "Flaky test", instructions: "Fix the flaky test." })] }
          : { text: "", toolCalls: [] };
      }
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Paste", instructions: "Build it.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const play: Play = async (turn) => {
      if (turn.prompt.includes("Build it.")) await turn.call("request_coordinator", { kind: "routing", reason: "Main CI is red from a flaky test." });
    };
    const { ws, agent, token } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "attach long pastes as files" }));

    const flaky: Thread = await until(async () => (await agent.listThreads()).find((t: Thread) => t.title === "Flaky test"), "thread from the report");
    const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
    const threadAgent = await getAgentByName(env.THREAD_AGENT, flaky.id);
    const meta = (key: string) =>
      runInDurableObject(threadAgent as unknown as DurableObjectStub, (_, state) =>
        state.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value || null,
      );
    // Not a thread nobody asked for (which would work in the cloud): it works for whoever the reporting thread did.
    expect(await meta("start_actor")).toBe(me);
    expect(await until(() => meta("requester"), "its first turn")).toBe(me);
    ws.close();
  });

  it("sends a thread agent's choice card to the coordinator first, which answers it or passes it to the person", async () => {
    const questions: string[] = [];
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      if (req.prompt.includes("## Questions from thread agents")) {
        questions.push(req.prompt);
        const id = /Question \[(qst_[0-9A-Z]{26})\]/.exec(req.prompt)![1];
        if (req.prompt.includes("Open a PR?")) {
          return { text: "", toolCalls: [call("answer_question", { question_id: id, answer: "PR aç", source: "proje talimatı" })] };
        }
        if (req.prompt.includes("Which color?")) {
          return { text: "", toolCalls: [call("ask_person", { question_id: id, note: "Renkler için daha önce verilmiş bir karar yok." })] };
        }
        return { text: "", toolCalls: [] }; // leaves it alone
      }
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Button", instructions: "Fix the button.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const options = [{ label: "Yes", consequence: "" }, { label: "No", consequence: "" }];
    const answers: string[] = [];
    const play: Play = async (turn, index) => {
      const ask = async (question: string, extra: object = {}) =>
        answers.push((await turn.call("ask_decision", { question, options, recommended: 0, ...extra })).text);
      if (index === 0) await ask("Open a PR?");
      else if (index === 1) {
        expect(turn.prompt).toContain('The coordinator answered your question "Open a PR?"');
        await ask("Which color?");
      } else if (index === 2) {
        expect(turn.prompt).toContain('(picked on the card "Which color?" in [');
        await ask("Ship it?");
      } else await ask("Delete the branch?", { ask_person: true });
    };

    const { ws, agent, turns } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "fix the button" }));
    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    const messages = async () => ((await agent.getThreadContext(thread.id))?.messages ?? []) as Message[];
    const card = (question: string) => async () => (await messages()).find((m) => m.body.includes(`"question": "${question}"`)) ?? null;

    // Answered by the coordinator: a line people can read and open, the agent carries on, and no card.
    const colorCard = await until(card("Which color?"), "the color card passed on");
    const answered = (await messages()).find((m) => m.relay?.kind === "answer");
    expect(answered).toMatchObject({
      authorId: "coordinator",
      body: "Koordinatör ajanın sorusunu cevapladı: **PR aç** (kaynak: proje talimatı)",
      relay: { threadId: thread.id },
    });
    expect(answered!.relay!.note).toContain("Open a PR?");
    expect(await card("Open a PR?")()).toBeNull();
    expect(questions[0]).toContain("Open a PR?\n");
    expect(questions[0]).toContain("1. Yes (recommended)");
    expect(answers[0]).toContain("Sent to the coordinator first");

    // Passed on: the card with the coordinator's line above it, and the thread waits on the person.
    expect(colorCard.authorId).toBe("thread-agent");
    expect(colorCard.body.startsWith("Renkler için daha önce verilmiş bir karar yok.\n\n```decision")).toBe(true);
    await until(async () => ((await agent.getThread(thread.id))?.status === "review_ready" ? true : null), "waiting on the person");

    // A tap answers its own card: the server keeps which one (with its question, whatever the client said).
    ws.send(
      JSON.stringify({ type: "message.send", threadId: thread.id, body: "Yes", pick: { messageId: colorCard.id, card: 0, question: "forged" } }),
    );
    const tapped = await until(async () => (await messages()).find((m) => m.body === "Yes") ?? null, "the tap");
    expect(tapped.pick).toEqual({ messageId: colorCard.id, card: 0, question: "Which color?" });

    // Left alone by the coordinator: the card still reaches the person when its turn ends.
    const shipCard = await until(card("Ship it?"), "the card the coordinator skipped");
    expect(shipCard.body.startsWith("```decision")).toBe(true);

    // Only the person can answer: straight to them, without the coordinator. A pick naming no option
    // of an agent's own card is the person's own words.
    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "go", pick: { messageId: shipCard.id, card: 0 } }));
    await until(card("Delete the branch?"), "the card for the person");
    // The card is posted before the tool's answer gets back to the agent.
    await until(() => answers.length === 4 || null, "the agent's answer");
    expect(answers[3]).toContain("The person's choice arrives as their message");
    expect((await messages()).find((m) => m.body === "go")?.pick).toEqual({ messageId: shipCard.id, card: 0, question: "Ship it?", own: true });
    expect(questions.some((q) => q.includes("Delete the branch?"))).toBe(false);
    expect(turns).toHaveLength(4);
    ws.close();
  }, 20_000);

  it("settles questions asked together one by one and wakes the agent once with every answer", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      if (req.prompt.includes("## Questions from thread agents")) {
        // Each question on its own: one the project settles, the others for the person.
        const asked = [...req.prompt.matchAll(/- Question \[(qst_[0-9A-Z]{26})\][^\n]*\n\s+([^\n]+)/g)];
        return {
          text: "",
          toolCalls: asked.map(([, id, question]) =>
            question === "Open a PR?"
              ? call("answer_question", { question_id: id, answer: "Yes", source: "proje talimatı" })
              : call("ask_person", { question_id: id, ...(question === "Which color?" && { note: "Renk için bir karar yok." }) }),
          ),
        };
      }
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Button", instructions: "Fix the button.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const yesNo = [{ label: "Yes", consequence: "" }, { label: "No", consequence: "" }];
    const colors = [{ label: "Blue", consequence: "" }, { label: "Red", consequence: "" }];
    const answers: string[] = [];
    const play: Play = async (turn, index) => {
      if (index > 0) return;
      const result = await turn.call("ask_decision", {
        question: "Open a PR?",
        options: yesNo,
        recommended: 0,
        context: "Three things before I start.",
        more_questions: [
          { question: "Which color?", options: colors, recommended: 0 },
          { question: "Ship it?", options: yesNo },
        ],
      });
      answers.push(result.text);
    };
    const { ws, agent, turns } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "fix the button" }));
    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    const messages = async () => ((await agent.getThreadContext(thread.id))?.messages ?? []) as Message[];

    // The two the coordinator passed on reach the person in one card, its line above them.
    const card = await until(async () => (await messages()).find((m) => m.body.includes('"question": "Ship it?"')) ?? null, "the card");
    expect(card.body.startsWith("Renk için bir karar yok.\n\nThree things before I start.\n\n```decision")).toBe(true);
    expect(card.body).toContain('"question": "Which color?"');
    expect(card.body).not.toContain('"question": "Open a PR?"');
    expect((await messages()).some((m) => m.relay?.kind === "answer" && m.relay.note.includes("Open a PR?"))).toBe(true);
    expect(answers[0]).toContain("settles each question on its own");
    await until(async () => ((await agent.getThread(thread.id))?.status === "review_ready" ? true : null), "waiting on the person");
    // The coordinator's answer alone did not wake the agent.
    expect(turns).toHaveLength(1);

    // One answer of two waits for the other.
    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "Red", pick: { messageId: card.id, card: 0 } }));
    await until(async () => ((await messages()).some((m) => m.body === "Red") ? true : null), "the first answer");
    await new Promise((r) => setTimeout(r, 300));
    expect(turns).toHaveLength(1);

    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "No", pick: { messageId: card.id, card: 1 } }));
    await until(() => (turns.length === 2 ? true : null), "the agent's turn with every answer");
    const prompt = turns[1]!.prompt;
    expect(prompt).toContain('The coordinator answered your question "Open a PR?"');
    expect(prompt).toContain('(picked on the card "Which color?" in [');
    expect(prompt).toContain('(picked on the card "Ship it?" in [');
    await new Promise((r) => setTimeout(r, 300));
    expect(turns).toHaveLength(2);
    ws.close();
  }, 20_000);

  it("takes the person's own words on an agent's card and lets them change the answer", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Button", instructions: "Fix the button.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const colors = [{ label: "Blue", consequence: "" }, { label: "Red", consequence: "" }];
    const play: Play = async (turn, index) => {
      // Myrel marks it as the agent's own, whatever the agent sends.
      if (index === 0) await turn.call("ask_decision", { question: "Which color?", options: colors, ask_person: true, fromAgent: false });
    };
    const { ws, agent, turns } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "fix the button" }));
    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    const messages = async () => ((await agent.getThreadContext(thread.id))?.messages ?? []) as Message[];
    const card = await until(async () => (await messages()).find((m) => m.body.includes('"question": "Which color?"')) ?? null, "the card");
    expect(decisionsIn(card.body)[0]?.fromAgent).toBe(true);
    // The thread counts it as waiting for the person, even while its agent works, until it is answered.
    expect((await agent.getThread(thread.id))?.summary?.waiting).toBe(1);

    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "Green, like the logo", pick: { messageId: card.id, card: 0 } }));
    await until(() => (turns.length === 2 ? true : null), "the turn with the person's own answer");
    expect((await agent.getThread(thread.id))?.summary?.waiting).toBe(0);
    expect(turns[1]!.prompt).toContain('(answered the card "Which color?" in [' + card.id + "] in their own words) Green, like the logo");

    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "Red", pick: { messageId: card.id, card: 0 } }));
    await until(() => (turns.length === 3 ? true : null), "the turn with the changed answer");
    const changed = (await messages()).find((m) => m.body === "Red");
    expect(changed?.pick).toEqual({ messageId: card.id, card: 0, question: "Which color?", was: "Green, like the logo" });
    expect(turns[2]!.prompt).toContain('(changed their answer: picked on the card "Which color?" in [' + card.id + '], which they had answered with "Green, like the logo";');
    ws.close();
  }, 20_000);

  it("keeps a thread waiting on the person after it presented work for their feedback", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Dark mode", instructions: "Propose it.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const refusals: string[] = [];
    const play: Play = async (turn) => {
      const latest = turn.prompt.slice(turn.prompt.lastIndexOf("## Thread so far"));
      if (latest.includes("looks good")) {
        await turn.call("resolve_thread");
        return;
      }
      await turn.call("publish_artifact", { title: "Dark mode", html: "<h1>Dark</h1>" });
      await turn.call("reply", { text: "Here is the proposal. What do you think?", needs: "review" });
      refusals.push((await turn.call("resolve_thread")).text);
    };

    const { ws, agent } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "add dark mode" }));

    const waiting: Thread = await until(async () => {
      const t = (await agent.listThreads())[0];
      return t?.status === "review_ready" ? t : null;
    }, "waiting on the person");
    expect(waiting.resolved).toBe(false);
    expect(waiting.needs).toBe("review");
    expect(refusals[0]).toContain("Not resolved");

    ws.send(JSON.stringify({ type: "message.send", threadId: waiting.id, body: "looks good, thanks" }));
    const done = await until(async () => {
      const t = await agent.getThread(waiting.id);
      return t?.resolved ? t : null;
    }, "resolved");
    expect(done.status).toBe("done");
    ws.close();
  });

  it("forwards a follow-up to a resolved thread, reopens it and links it in the project chat", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      if (!id) return { text: "", toolCalls: [] };
      const existing = /\[(thr_[0-9A-Z]{26})\] "Calculator"/.exec(req.prompt)?.[1];
      return {
        text: "",
        toolCalls: [
          existing
            ? call("message_thread", { thread_id: existing, note: "Make it orange.", project_ack: "Passed this on." })
            : call("start_thread", { message_id: id, title: "Calculator", instructions: "Build it.", project_ack: "On it." }),
        ],
      };
    });
    const play: Play = async (turn) => {
      if (turn.prompt.includes("Make it orange.")) return;
      await turn.call("reply", { text: "Here it is." });
      await turn.call("resolve_thread");
    };
    const { ws, agent, token } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "Build a calculator" }));
    const thread: Thread = await until(async () => ((await agent.listThreads())[0]?.resolved ? (await agent.listThreads())[0] : null), "resolved");

    ws.send(JSON.stringify({ type: "message.send", body: "Make the calculator orange" }));
    const forwarded = await until(async () => {
      const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
      return chat.find((m: Message) => m.body.startsWith("Passed this on.")) ?? null;
    }, "forward line");
    expect(forwarded.body).toBe(`Passed this on. [Calculator](#${thread.id})`);
    const followUp = { kind: "follow_up", threadId: thread.id, note: "Make it orange." };
    expect(forwarded.relay).toEqual(followUp);
    const inThread = (await agent.getThreadContext(thread.id))!.messages.at(-1)!;
    expect(inThread).toMatchObject({ authorId: "coordinator", body: "The coordinator forwarded a follow-up.", relay: followUp });
    expect(await agent.getThread(thread.id)).toMatchObject({ resolved: false });
    // The thread is told who asked, from the project chat message itself, not from the model.
    const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    const notes = await runInDurableObject(threadAgent as unknown as DurableObjectStub, (_, state) =>
      state.storage.sql.exec<{ forwarded: number; actor: string | null }>("SELECT forwarded, actor FROM notes").toArray(),
    );
    expect(notes).toContainEqual({ forwarded: 1, actor: me });
    ws.close();
  });

  it("passes what one thread delivers on to another open thread it affects", async () => {
    const coordinator: string[] = [];
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      coordinator.push(req.prompt);
      const id = newMessageId(req.prompt);
      if (id) {
        const title = req.prompt.includes(' "MCP" ') ? "Plans" : "MCP";
        return { text: "", toolCalls: [call("start_thread", { message_id: id, title, instructions: title, project_ack: "On it." })] };
      }
      const updates = req.prompt.slice(req.prompt.indexOf("## Thread updates"));
      if (req.prompt.includes("## Thread updates") && updates.includes("MCP connector support is ready")) {
        const thread = (title: string) => new RegExp(`\\[(thr_[0-9A-Z]{26})\\] "${title}"`).exec(req.prompt)![1];
        return {
          text: "",
          toolCalls: [
            call("relay_to_thread", {
              from_thread_id: thread("MCP"),
              to_thread_id: thread("Plans"),
              note: "MCP connectors are a new feature; count them in the plan limits.",
            }),
          ],
        };
      }
      return { text: "", toolCalls: [] };
    });
    const play: Play = async (turn) => {
      const latest = turn.prompt.slice(turn.prompt.lastIndexOf("## Thread so far"));
      if (turn.prompt.includes('Thread: "MCP"')) {
        await turn.call("reply", { text: latest.includes("finish it") ? "MCP connector support is ready." : "Working on MCP." });
      } else if (turn.prompt.includes('From the "MCP" thread: MCP connectors are a new feature')) {
        await turn.call("reply", { text: "Counting MCP connectors in the plan limits too." });
      } else {
        await turn.call("reply", { text: "Drafting the plans." });
      }
    };

    const { ws, agent } = await setup(play);
    const replies = async (threadId: string) =>
      ((await agent.getThreadContext(threadId))?.messages ?? []).filter((m: Message) => m.authorId === "thread-agent").map((m: Message) => m.body);
    const byTitle = async (title: string) => ((await agent.listThreads()) as Thread[]).find((t) => t.title === title) ?? null;

    ws.send(JSON.stringify({ type: "message.send", body: "Add MCP connectors" }));
    const mcpThread = await until(() => byTitle("MCP"), "MCP thread");
    await until(async () => (await replies(mcpThread.id)).includes("Working on MCP.") || null, "MCP reply");
    ws.send(JSON.stringify({ type: "message.send", body: "Set up the membership plans" }));
    const plans = await until(() => byTitle("Plans"), "Plans thread");
    await until(async () => (await replies(plans.id)).includes("Drafting the plans.") || null, "Plans reply");

    // The MCP thread delivers; the coordinator looks at thread updates (normally after a short delay).
    ws.send(JSON.stringify({ type: "message.send", threadId: mcpThread.id, body: "finish it" }));
    await until(async () => (await replies(mcpThread.id)).includes("MCP connector support is ready.") || null, "MCP done");
    await agent.coordinatorTurn();
    await until(
      async () => (await replies(plans.id)).includes("Counting MCP connectors in the plan limits too.") || null,
      "plans thread picks up the relay",
    );
    const marker = (await agent.getThreadContext(plans.id))!.messages.find((m: Message) => m.relay?.kind === "relay");
    expect(marker).toMatchObject({
      body: 'A note came from the "MCP" thread.',
      relay: { threadId: plans.id, fromThreadId: mcpThread.id, note: "MCP connectors are a new feature; count them in the plan limits." },
    });
    const look = coordinator.find((p) => p.includes("MCP connector support is ready."))!;
    expect(look).toContain("Nothing new in the project chat.");
    // Thread updates never land in the project chat.
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    expect(chat.map((m: Message) => m.body)).toEqual(["Add MCP connectors", "On it.", "Set up the membership plans", "On it."]);

    // The Plans thread's answer is not bounced back to the MCP thread.
    await agent.coordinatorTurn();
    expect(coordinator.at(-1)).toContain("Notes already relayed between threads");
    expect(await replies(mcpThread.id)).toEqual(["Working on MCP.", "MCP connector support is ready."]);
    ws.close();
   }, 20_000);

  it("tells a thread waiting on another one when that thread finishes without a word", async () => {
    const coordinator: string[] = [];
    const thread = (prompt: string, title: string) => new RegExp(`\\[(thr_[0-9A-Z]{26})\\] "${title}"`).exec(prompt)![1]!;
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      coordinator.push(req.prompt);
      const id = newMessageId(req.prompt);
      if (id) {
        const title = req.prompt.includes(' "Routines" ') ? "Guide" : "Routines";
        return { text: "", toolCalls: [call("start_thread", { message_id: id, title, instructions: title, project_ack: "On it." })] };
      }
      const finished = req.prompt.indexOf("## Threads that just finished");
      if (finished >= 0) {
        return {
          text: "",
          toolCalls: [
            call("relay_to_thread", {
              from_thread_id: thread(req.prompt, "Routines"),
              to_thread_id: thread(req.prompt, "Guide"),
              note: "Routines is finished; write its section now.",
            }),
          ],
        };
      }
      if (req.prompt.slice(req.prompt.indexOf("## Thread updates")).includes("Waiting for the routines thread.")) {
        const routines = thread(req.prompt, "Routines");
        return {
          text: "",
          toolCalls: [
            call("relay_to_thread", {
              from_thread_id: routines,
              to_thread_id: thread(req.prompt, "Guide"),
              note: `Write the routines section once [Routines](#${routines}) is finished.`,
            }),
          ],
        };
      }
      return { text: "", toolCalls: [] };
    });
    const play: Play = async (turn) => {
      if (turn.prompt.includes('Thread: "Routines"')) await turn.call("reply", { text: "Building routine editing." });
      else if (turn.prompt.includes('From the "Routines" thread: Routines is finished')) await turn.call("reply", { text: "Writing the routines section." });
      else if (turn.prompt.includes('From the "Routines" thread: Write the routines')) await turn.call("reply", { text: "OK, I will wait." });
      else await turn.call("reply", { text: "Waiting for the routines thread." });
    };

    const { ws, agent } = await setup(play);
    const replies = async (threadId: string) =>
      ((await agent.getThreadContext(threadId))?.messages ?? []).filter((m: Message) => m.authorId === "thread-agent").map((m: Message) => m.body);
    const byTitle = async (title: string) => ((await agent.listThreads()) as Thread[]).find((t) => t.title === title) ?? null;

    ws.send(JSON.stringify({ type: "message.send", body: "Let people edit routines" }));
    const routines = await until(() => byTitle("Routines"), "Routines thread");
    await until(async () => (await replies(routines.id)).includes("Building routine editing.") || null, "Routines reply");
    ws.send(JSON.stringify({ type: "message.send", body: "Write the user guide" }));
    const guide = await until(() => byTitle("Guide"), "Guide thread");
    await until(async () => (await replies(guide.id)).includes("Waiting for the routines thread.") || null, "Guide reply");

    // The coordinator tells the guide to wait for the routines thread.
    await agent.coordinatorTurn();
    await until(async () => (await replies(guide.id)).includes("OK, I will wait.") || null, "guide waits");
    await agent.coordinatorTurn();

    // The routines thread finishes with nothing posted the coordinator watches, as when its pull request merges.
    ws.send(JSON.stringify({ type: "thread.resolve", threadId: routines.id, resolved: true }));
    await until(async () => (await agent.getThread(routines.id))?.resolved || null, "routines resolved");
    await agent.coordinatorTurn();
    await until(async () => (await replies(guide.id)).includes("Writing the routines section.") || null, "guide hears it finished");

    const look = coordinator.at(-1)!;
    expect(look).toContain(`- Thread [${routines.id}] "Routines" finished at`);
    expect(look).toContain(`- in [${guide.id}] "Guide"`);
    expect(look).toContain(`Write the routines section once [Routines](#${routines.id}) is finished.`);
    expect(look).toContain("Nothing new in the project chat.");
    // Only open threads hear of it, and only through the coordinator's relay: nothing lands in the project chat.
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    expect(chat).toHaveLength(4);
    ws.close();
  }, 20_000);

  it("does not report a finished thread when no other thread is open", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Solo", instructions: "Solo", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup(async (turn) => {
      await turn.call("reply", { text: "Done." });
    });
    ws.send(JSON.stringify({ type: "message.send", body: "Do one thing" }));
    const solo = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    await until(async () => ((await agent.getThread(solo.id))?.status === "review_ready" ? true : null), "turn over");
    ws.send(JSON.stringify({ type: "thread.resolve", threadId: solo.id, resolved: true }));
    await until(async () => (await agent.getThread(solo.id))?.resolved || null, "resolved");
    const inbox = await runInDurableObject(agent as unknown as DurableObjectStub, (_, state) =>
      state.storage.sql.exec<{ kind: string }>("SELECT kind FROM coordinator_inbox").toArray(),
    );
    expect(inbox.filter((r) => r.kind === "finished")).toEqual([]);
    ws.close();
  });

  it("keeps working toward a standing goal after the last thread finishes, until it finishes the goal", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      // The next piece of work hangs under the coordinator's own post, started in the same turn.
      const posted = /Posted (cmsg_[0-9A-Z]{26})/.exec(req.last)?.[1];
      if (req.turns > 1) {
        return posted
          ? { text: "", toolCalls: [call("start_thread", { message_id: posted, title: "Part two", instructions: "Part two." })] }
          : { text: "", toolCalls: [] };
      }
      prompts.push(req.prompt);
      const id = newMessageId(req.prompt);
      if (id) {
        return {
          text: "",
          toolCalls: [
            call("set_goal", { message_id: id, goal: "Finish the docs, part one then part two.", line: "Sabaha kadar devam ediyorum." }),
            call("start_thread", { message_id: id, title: "Part one", instructions: "Part one.", project_ack: "Başlıyorum." }),
          ],
        };
      }
      if (req.prompt.includes("No thread is working now (none is open, or every open one is idle with no turn running) and the standing goal is still open")) {
        return req.prompt.includes('"Part two"')
          ? { text: "", toolCalls: [call("finish_goal", { summary: "İki bölüm de bitti." })] }
          : { text: "", toolCalls: [call("post_message", { text: "Sırada ikinci bölüm var." })] };
      }
      return { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup(async (turn) => {
      await turn.call("reply", { text: "Done." });
    });
    const byTitle = async (title: string) => ((await agent.listThreads()) as Thread[]).find((t) => t.title === title) ?? null;
    const finish = async (thread: Thread) => {
      await until(async () => ((await agent.getThread(thread.id))?.status === "review_ready" ? true : null), "turn over");
      ws.send(JSON.stringify({ type: "thread.resolve", threadId: thread.id, resolved: true }));
      await until(async () => (await agent.getThread(thread.id))?.resolved || null, "resolved");
    };

    ws.send(JSON.stringify({ type: "message.send", body: "Dokümanları sabaha kadar devam et, işi bitir" }));
    const one = await until(() => byTitle("Part one"), "first thread");
    const goal = await agent.getGoal();
    expect(goal).toMatchObject({ text: "Finish the docs, part one then part two.", wakes: 0, threads: 1 });
    // Without a time named, it runs until the next 08:00, never more than a day.
    expect(new Date(goal!.until).getUTCHours()).toBe(8);

    // The only thread finishing wakes the coordinator with its full tools, which no plain finished look gets.
    await finish(one);
    await agent.coordinatorTurn();
    expect(prompts.at(-1)).toContain("## Standing goal");
    expect(prompts.at(-1)).toContain("No thread is working now (none is open, or every open one is idle with no turn running) and the standing goal is still open");
    expect(prompts.at(-1)).toContain(`- Thread [${one.id}] "Part one" finished at`);
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    expect((await chat()).map((m: Message) => m.body)).toContain("Sırada ikinci bölüm var.");
    const two = await until(() => byTitle("Part two"), "second thread");
    expect(await agent.getGoal()).toMatchObject({ wakes: 1, threads: 2, idle: 0 });

    await finish(two);
    await agent.coordinatorTurn();
    expect(await agent.getGoal()).toBeNull();
    expect((await chat()).some((m: Message) => m.body.includes("İki bölüm de bitti."))).toBe(true);
    ws.close();
  }, 30_000);

  it("asks the person who set the goal before running its check command on their computer, then ends the goal as reached once it passes", async () => {
    let started = false;
    let ending: "reached" | null = null;
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      // Only this test's own ask opens the goal: a turn left queued by an earlier test must not, and
      // the taps on its cards are new messages too.
      if (id && !started && req.prompt.includes("bitti sayılması için testler geçmeli (pnpm test)")) {
        started = true;
        return {
          text: "",
          toolCalls: [
            call("set_goal", {
              message_id: id,
              goal: "Sabaha kadar devam et, işi bitir.",
              line: "Sabaha kadar devam ediyorum.",
              criterion: "Testler geçmeli.",
              check_command: "pnpm test",
            }),
          ],
        };
      }
      if (!ending || req.turns > 1) return { text: "", toolCalls: [] };
      return { text: "", toolCalls: [call("finish_goal", { summary: "Bitti.", outcome: ending })] };
    });
    const { ws, agent } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    ws.send(JSON.stringify({ type: "message.send", body: "Sabaha kadar devam et; bitti sayılması için testler geçmeli (pnpm test)" }));
    const goal = await until(async () => {
      const g = await agent.getGoal();
      return g?.criterion?.command === "pnpm test" ? g : null;
    }, "the goal with its criterion");
    // The command waits for the person: nothing ran on their computer yet.
    expect(goal.criterion).toMatchObject({ text: "Testler geçmeli.", command: "pnpm test", approved: false });
    expect(goal.check).toBeNull();
    const card = (await chat()).find((m: Message) => decisionsIn(m.body).length > 0)!;
    expect(decisionsIn(card.body)[0]!.question).toBe("Kontrol komutu çalıştırılsın mı?");
    // The card shows the whole command, in a block of its own.
    expect(card.body).toContain("```sh\npnpm test\n```");

    ws.send(JSON.stringify({ type: "message.send", body: "Çalıştır", pick: { messageId: card.id, card: 0 } }));
    const checked = await until(async () => {
      const g = await agent.getGoal();
      return g?.check?.passed ? g : null;
    }, "the check to pass");
    expect(checked.criterion).toMatchObject({ approved: true });
    expect(checked.check).toMatchObject({ ran: true, passed: true, code: 0 });
    // The card is closed with what happened, so nobody can answer it again.
    const closed = (await chat()).find((m: Message) => m.id === card.id)!;
    expect(closed.body).toBe("Kontrol komutu onaylandı: `pnpm test`.");

    // The coordinator may call it reached: the last check passed for the goal as it is.
    ending = "reached";
    ws.send(JSON.stringify({ type: "message.send", body: "Durum nedir?" }));
    await agent.coordinatorTurn();
    await until(async () => (await agent.getGoal()) === null || null, "the goal to end");
    const bodies = (await chat()).map((m: Message) => m.body);
    expect(bodies.some((b: string) => b.includes("Ulaşıldı · kontrol komutu geçti") && b.includes("Bitti."))).toBe(true);
    await agent.coordinatorTurn();
    ws.close();
  }, 30_000);

  it("refuses to call a goal reached while its check command fails, stops for the person after three failures, and goes on after +5 wakes", async () => {
    setFakeGoalCheck({ passed: false, code: 1, output: "1 test failed" });
    let started = false;
    let ending: "reached" | "gave_up" | null = null;
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      if (id && !started && req.prompt.includes("Keep going until the tests pass (pnpm test)")) {
        started = true;
        return {
          text: "",
          toolCalls: [
            call("set_goal", {
              message_id: id,
              goal: "Keep going until the tests pass.",
              line: "Devam ediyorum.",
              criterion: "The tests pass.",
              check_command: "pnpm test",
            }),
          ],
        };
      }
      if (!ending || req.turns > 1) return { text: "", toolCalls: [] };
      return { text: "", toolCalls: [call("finish_goal", { summary: ending === "reached" ? "Bitti." : "Vazgeçtim.", outcome: ending })] };
    });
    const { ws, agent } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    const cards = async () => (await chat()).filter((m: Message) => decisionsIn(m.body).length > 0);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until the tests pass (pnpm test)" }));
    await until(async () => {
      const g = await agent.getGoal();
      return g?.criterion?.command === "pnpm test" ? g : null;
    }, "the goal with its criterion");
    const card = (await cards())[0]!;
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: card.id, card: 0 } }));
    await until(async () => {
      const g = await agent.getGoal();
      return g?.fails === 1 ? g : null;
    }, "the first failed check");
    // Two more runs, asked for from the banner, make three in a row: the person is asked what to do.
    for (const fails of [2, 3]) {
      ws.send(JSON.stringify({ type: "goal.check" }));
      await until(async () => {
        const g = await agent.getGoal();
        return g?.fails === fails ? g : null;
      }, `failed check ${fails}`);
    }
    const failsCard = (await cards()).at(-1)!;
    expect(decisionsIn(failsCard.body)[0]!.question).toBe("Should the goal go on?");
    // The loop waits for the person: the fallback look wakes nobody while the card is open.
    const createdAt = (await agent.getGoal())!.createdAt;
    await agent.goalCheck({ createdAt, repeat: true });
    const inbox = await runInDurableObject(agent as unknown as DurableObjectStub, (_, state) =>
      state.storage.sql.exec<{ kind: string }>("SELECT kind FROM coordinator_inbox").toArray(),
    );
    expect(inbox.filter((r) => r.kind === "goal")).toEqual([]);

    // +5 wakes: the count of failed checks starts again, the card closes, and the loop goes on.
    ws.send(JSON.stringify({ type: "message.send", body: "+5 wakes", pick: { messageId: failsCard.id, card: 0 } }));
    const resumed = await until(async () => {
      const g = await agent.getGoal();
      return g?.fails === 1 && g.extraWakes === 5 ? g : null;
    }, "the goal to go on with one failed check again");
    expect(resumed.check).toMatchObject({ ran: true, passed: false });
    expect((await chat()).find((m: Message) => m.id === failsCard.id)!.body).toContain("may wake 5 more times");
    // One failure is not three: no new card, and the two answered ones are closed.
    expect(await cards()).toEqual([]);

    // Reached is the server's call: the last check failed, so the goal stays open.
    ending = "reached";
    ws.send(JSON.stringify({ type: "message.send", body: "How is it going?" }));
    await agent.coordinatorTurn();
    expect(await agent.getGoal()).not.toBeNull();
    expect((await chat()).map((m: Message) => m.body).join("\n")).not.toContain("Bitti.");

    // Giving up is allowed, and the server says how it really ended.
    ending = "gave_up";
    ws.send(JSON.stringify({ type: "message.send", body: "And now?" }));
    await agent.coordinatorTurn();
    await until(async () => (await agent.getGoal()) === null || null, "the goal to end");
    const bodies = (await chat()).map((m: Message) => m.body);
    expect(bodies.some((b: string) => b.includes("Gave up: the last check failed") && b.includes("Vazgeçtim."))).toBe(true);
    await agent.coordinatorTurn();
    ws.close();
  }, 30_000);

  it("ends a goal as unverified when its check command cannot run on the computer", async () => {
    let started = false;
    let ending: "unverified" | null = null;
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      if (id && !started && req.prompt.includes("Keep going until the tests pass (pnpm test), on this computer")) {
        started = true;
        return {
          text: "",
          toolCalls: [
            call("set_goal", {
              message_id: id,
              goal: "Keep going until the tests pass.",
              line: "Devam ediyorum.",
              criterion: "The tests pass.",
              check_command: "pnpm test",
            }),
          ],
        };
      }
      if (!ending || req.turns > 1) return { text: "", toolCalls: [] };
      return { text: "", toolCalls: [call("finish_goal", { summary: "Kontrol çalışmadı.", outcome: ending })] };
    });
    // A runner too old to run a goal's check command.
    const { ws, agent } = await setup(() => {}, { features: ["folders", "cancel", "agent"] });
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until the tests pass (pnpm test), on this computer" }));
    await until(async () => {
      const g = await agent.getGoal();
      return g?.criterion?.command === "pnpm test" ? g : null;
    }, "the goal with its criterion");
    const card = (await chat()).find((m: Message) => decisionsIn(m.body).length > 0)!;
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: card.id, card: 0 } }));
    const checked = await until(async () => {
      const g = await agent.getGoal();
      return g?.check ? g : null;
    }, "the check to be tried");
    // Nothing ran, so it is not a failed check and the person is not asked about it.
    expect(checked.check).toMatchObject({ ran: false, passed: false, code: null, reason: "outdated" });
    expect(checked.check!.output).toContain("Update myrel-runner");
    expect(checked.fails).toBe(0);

    ending = "unverified";
    ws.send(JSON.stringify({ type: "message.send", body: "Durum nedir?" }));
    await agent.coordinatorTurn();
    await until(async () => (await agent.getGoal()) === null || null, "the goal to end");
    const bodies = (await chat()).map((m: Message) => m.body);
    expect(bodies.some((b: string) => b.includes("Not verified: myrel-runner on their computer is too old for it.") && b.includes("Kontrol çalışmadı."))).toBe(true);
    await agent.coordinatorTurn();
    ws.close();
  }, 30_000);

  it("lets only the person who set the goal approve its command, and only on the card that shows it", async () => {
    setFakeModel((req) => {
      if (!isCoordinator(req) || req.turns > 1) return { text: "", toolCalls: [] };
      // The second ask names another command: its card replaces the first one. Only the asks open a goal.
      // On a busy machine the other member's "Run it" can still be new in the same turn as the second
      // ask, so the goal goes on the ask itself, not on whichever message is new first.
      const secondId = newMessageIdWith(req.prompt, "Actually keep going");
      const id = secondId ?? newMessageIdWith(req.prompt, "Keep going until pnpm test passes here");
      const second = secondId !== undefined;
      if (!id) return { text: "", toolCalls: [] };
      return {
        text: "",
        toolCalls: [
          call("set_goal", {
            message_id: id,
            goal: "Keep going until it is done.",
            line: "Devam ediyorum.",
            criterion: "The checks pass.",
            check_command: second ? "pnpm lint" : "pnpm test",
          }),
        ],
      };
    });
    const { project, ws, agent } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    const cards = async () => (await chat()).filter((m: Message) => decisionsIn(m.body).length > 0);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until pnpm test passes here" }));
    const first = await until(async () => (await cards())[0] ?? null, "the first card");
    // Another member of the project taps it: the command would run on the first member's computer.
    const other = await signUp("Ayşe");
    const otherId = ((await (await api("/api/auth/get-session", { token: other })).json()) as { user: { id: string } }).user.id;
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)")
      .bind(project.id, otherId, Date.now())
      .run();
    const otherWs = (await api(`/api/projects/${project.id}/ws?token=${encodeURIComponent(other)}`, { headers: { upgrade: "websocket" } })).webSocket!;
    otherWs.accept();
    otherWs.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: first.id, card: 0 } }));
    await until(async () => (await chat()).some((m: Message) => m.body.includes("only they can approve it")) || null, "the refusal");
    expect(await agent.getGoal()).toMatchObject({ criterion: { command: "pnpm test", approved: false }, check: null });

    // The coordinator sets the goal again on a new ask: a new card for the new command.
    ws.send(JSON.stringify({ type: "message.send", body: "Actually keep going until pnpm lint passes" }));
    // The new card comes from a coordinator turn, which can take more than 5 s on a busy CI machine.
    const second = await until(async () => (await cards()).find((m: Message) => m.body.includes("pnpm lint")) ?? null, "the second card", 600);
    // A tap on the first card, the one they read, must not approve the command they never saw.
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: first.id, card: 0 } }));
    await new Promise((r) => setTimeout(r, 200));
    expect(await agent.getGoal()).toMatchObject({ criterion: { command: "pnpm lint", approved: false }, check: null });

    // Saying the label is not answering: only a tap on the card that shows the command is.
    ws.send(JSON.stringify({ type: "message.send", body: "Run it" }));
    await new Promise((r) => setTimeout(r, 200));
    expect(await agent.getGoal()).toMatchObject({ criterion: { command: "pnpm lint", approved: false }, check: null });
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: second.id, card: 0 } }));
    const approved = await until(async () => {
      const g = await agent.getGoal();
      return g?.criterion?.approved ? g : null;
    }, "the command to be approved");
    expect(approved.criterion).toMatchObject({ command: "pnpm lint" });
    otherWs.close();
    await agent.coordinatorTurn();
    ws.close();
  }, 30_000);

  it("opens a goal from the person's own goal form, runs the command they allowed and wakes the coordinator", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (isCoordinator(req) && req.turns === 1) prompts.push(req.prompt);
      return { text: "", toolCalls: [] };
    });
    const { ws, events, agent } = await setup();
    const end = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const form = {
      type: "goal.set",
      body: "Goal from the form: fix the checkout bugs",
      text: "Fix the checkout bugs",
      until: end,
      budget: { tokens: 5_000_000, costMicros: null },
      criterion: { text: "The checkout tests pass.", command: "pnpm test" },
    };
    // A command without the person's consent in the form: refused, and nothing opens.
    ws.send(JSON.stringify(form));
    await until(() => events.find((e) => e.type === "error" && e.code === "invalid_goal") ?? null, "the refusal");
    expect(await agent.getGoal()).toBeFalsy();

    ws.send(JSON.stringify({ ...form, approve: true, clientId: "goal-form" }));
    const goal = await until(async () => {
      const g = await agent.getGoal();
      return g?.check?.passed ? g : null;
    }, "the goal's first check");
    expect(goal).toMatchObject({
      text: "Fix the checkout bugs",
      until: end,
      budget: { tokens: 5_000_000, costMicros: null },
      criterion: { text: "The checkout tests pass.", command: "pnpm test", approved: true },
    });
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    const asked = chat.find((m: Message) => m.body === form.body);
    expect(asked).toMatchObject({ authorKind: "user", authorId: goal.createdBy });
    // The consent in the form is the approval: no card asks for it again.
    expect(chat.some((m: Message) => decisionsIn(m.body).length > 0)).toBe(false);
    expect(events.some((e) => e.type === "message.ack" && e.clientId === "goal-form")).toBe(true);
    await until(() => prompts.some((p) => p.includes(form.body)) || null, "the coordinator's turn on the message");
    ws.close();
  }, 30_000);

  it("keeps an approved command when only the criterion's words change, and asks again for another one", async () => {
    let started = false;
    setFakeModel((req) => {
      if (!isCoordinator(req) || req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      // Only this test's own ask opens the goal: a turn left queued by an earlier test must not.
      if (!id || started || !req.prompt.includes("Keep going until pnpm test passes, all of it")) return { text: "", toolCalls: [] };
      started = true;
      return {
        text: "",
        toolCalls: [call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum.", criterion: "The tests pass.", check_command: "pnpm test" })],
      };
    });
    const { ws, agent } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    const cards = async () => (await chat()).filter((m: Message) => decisionsIn(m.body).length > 0);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until pnpm test passes, all of it" }));
    const card = await until(async () => (await cards())[0] ?? null, "the card");
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: card.id, card: 0 } }));
    await until(async () => {
      const g = await agent.getGoal();
      return g?.check?.passed ? g : null;
    }, "the first check");

    // The same command, other words: still approved, and checked again. The check takes a moment here,
    // so the wait below sees it running rather than racing a fake computer that answers at once.
    setFakeGoalCheck({}, 400);
    ws.send(JSON.stringify({ type: "goal.criterion", criterion: { text: "The tests and the lint pass.", command: "pnpm test" } }));
    const same = await until(async () => {
      const g = await agent.getGoal();
      return g?.criterion?.text === "The tests and the lint pass." && g.checking ? g : null;
    }, "the check for the new words");
    expect(same.criterion).toMatchObject({ command: "pnpm test", approved: true });

    // Another command: nothing runs until the person approves this one.
    await until(async () => ((await agent.getGoal())?.check?.passed ? true : null), "the check to finish");
    ws.send(JSON.stringify({ type: "goal.criterion", criterion: { text: "The tests and the lint pass.", command: "pnpm lint" } }));
    const again = await until(async () => {
      const g = await agent.getGoal();
      return g?.criterion?.command === "pnpm lint" ? g : null;
    }, "the new command");
    expect(again.criterion).toMatchObject({ approved: false });
    expect(again.check).toBeNull();
    expect((await cards()).at(-1)!.body).toContain("pnpm lint");

    // Removed: no criterion, and the card is closed.
    ws.send(JSON.stringify({ type: "goal.criterion", criterion: null }));
    await until(async () => ((await agent.getGoal())?.criterion === null ? true : null), "the criterion to be gone");
    expect(await cards()).toEqual([]);
    await agent.coordinatorTurn();
    ws.close();
  }, 30_000);

  it("runs one check at a time on the computer, and another after it when one was asked for meanwhile", async () => {
    setFakeGoalCheck({}, 400);
    let started = false;
    setFakeModel((req) => {
      if (!isCoordinator(req) || req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      if (!id || started || !req.prompt.includes("Keep going until pnpm test passes, every time")) return { text: "", toolCalls: [] };
      started = true;
      return {
        text: "",
        toolCalls: [call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum.", criterion: "The tests pass.", check_command: "pnpm test" })],
      };
    });
    const { ws, agent, frames } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until pnpm test passes, every time" }));
    const card = await until(async () => (await chat()).find((m: Message) => decisionsIn(m.body).length > 0) ?? null, "the card");
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: card.id, card: 0 } }));
    // The goal reads "checking" as soon as the check is claimed, before the pull request heads are read and
    // the command reaches the computer: wait for the command itself, or a slow CI runner sees none yet.
    await until(async () => ((await agent.getGoal())?.checking ? true : null), "the first check to start");
    await until(() => frames.filter((f) => f.type === "goal.check").length === 1 || null, "the first check on the computer");
    // Asked again while it runs: no second command on the computer.
    ws.send(JSON.stringify({ type: "goal.check" }));
    await new Promise((r) => setTimeout(r, 150));
    expect(frames.filter((f) => f.type === "goal.check")).toHaveLength(1);
    expect(await agent.getGoal()).toMatchObject({ checking: true });
    // The first result comes in, and the one asked for follows it.
    await until(async () => frames.filter((f) => f.type === "goal.check").length === 2 || null, "the second check");
    await until(async () => {
      const g = await agent.getGoal();
      return g?.check?.passed && !g.checking ? g : null;
    }, "the second result");
    await agent.coordinatorTurn();
    ws.close();
  }, 30_000);

  it("runs the check again for the criterion's new words when a result for the old ones comes in, and keeps the wake it ran before", async () => {
    setFakeGoalCheck({}, 400);
    let started = false;
    let idleWakes = 0;
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      // The goal's idle wake: the coordinator is told that no thread works and the goal is open.
      if (req.prompt.includes("and the standing goal is still open")) idleWakes++;
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      if (!id || started || !req.prompt.includes("Keep going until pnpm test passes, word for word")) return { text: "", toolCalls: [] };
      started = true;
      return {
        text: "",
        toolCalls: [call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum.", criterion: "The tests pass.", check_command: "pnpm test" })],
      };
    });
    const { ws, agent, frames } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until pnpm test passes, word for word" }));
    const card = await until(async () => (await chat()).find((m: Message) => decisionsIn(m.body).length > 0) ?? null, "the card");
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: card.id, card: 0 } }));
    await until(async () => ((await agent.getGoal())?.checking ? true : null), "the first check to start");
    // The fallback look asks for the goal's idle wake while the check runs.
    const createdAt = (await agent.getGoal())!.createdAt;
    await agent.goalCheck({ createdAt, repeat: true });
    // The criterion's words change meanwhile, with the same approved command.
    ws.send(JSON.stringify({ type: "goal.criterion", criterion: { text: "The tests pass, and so does the lint.", command: "pnpm test" } }));
    // The old result says nothing about the new words: the check runs again, and the wake it ran before is kept.
    await until(async () => frames.filter((f) => f.type === "goal.check").length === 2 || null, "the second check");
    await until(async () => {
      const g = await agent.getGoal();
      return g?.check?.passed && !g.checking ? g : null;
    }, "the result for the new criterion");
    // The wake the first check was to run before still comes, once, with the new result.
    await until(() => (idleWakes === 1 ? true : null), "the coordinator to be woken for the goal");
    ws.close();
  }, 30_000);

  it("wakes the coordinator for the goal when the run that was asked for during a check is the one to wake it", async () => {
    setFakeGoalCheck({}, 400);
    let started = false;
    let idleWakes = 0;
    setFakeModel((req) => {
      if (!isCoordinator(req)) return { text: "", toolCalls: [] };
      if (req.prompt.includes("and the standing goal is still open")) idleWakes++;
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      if (!id || started || !req.prompt.includes("Keep going until pnpm test passes, once more")) return { text: "", toolCalls: [] };
      started = true;
      return {
        text: "",
        toolCalls: [call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum.", criterion: "The tests pass.", check_command: "pnpm test" })],
      };
    });
    const { ws, agent, frames } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until pnpm test passes, once more" }));
    const card = await until(async () => (await chat()).find((m: Message) => decisionsIn(m.body).length > 0) ?? null, "the card");
    ws.send(JSON.stringify({ type: "message.send", body: "Run it", pick: { messageId: card.id, card: 0 } }));
    await until(async () => ((await agent.getGoal())?.checking ? true : null), "the first check to start");
    // While it runs, the fallback look asks for the goal's idle wake, and the person asks for another run.
    const createdAt = (await agent.getGoal())!.createdAt;
    await agent.goalCheck({ createdAt, repeat: true });
    ws.send(JSON.stringify({ type: "goal.check" }));
    // The first result comes in; the run asked for follows it, and it carries the wake.
    await until(async () => frames.filter((f) => f.type === "goal.check").length === 2 || null, "the second check");
    await until(async () => {
      const g = await agent.getGoal();
      return g?.check?.passed && !g.checking ? g : null;
    }, "the second result");
    await until(() => (idleWakes === 1 ? true : null), "the coordinator to be woken for the goal");
    ws.close();
  }, 30_000);

  it("drops a result for a check that is not the running one, and closes an open card when the goal ends", async () => {
    let started = false;
    setFakeModel((req) => {
      if (!isCoordinator(req) || req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      if (!id || started || !req.prompt.includes("Keep going until pnpm test passes, one last time")) return { text: "", toolCalls: [] };
      started = true;
      return {
        text: "",
        toolCalls: [call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum.", criterion: "The tests pass.", check_command: "pnpm test" })],
      };
    });
    const { ws, agent } = await setup();
    const chat = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until pnpm test passes, one last time" }));
    const card = await until(async () => (await chat()).find((m: Message) => decisionsIn(m.body).length > 0) ?? null, "the card");
    // An answer for no run of this goal changes nothing: no result, no failed check.
    await agent.goalCheckDone({ checkId: "not-a-run", ran: true, passed: true, code: 0, output: "All good.", base: "main@1a2b3c4", branches: 0 });
    expect(await agent.getGoal()).toMatchObject({ check: null, fails: 0 });
    // The goal ends with its card still open: nobody is left to answer it.
    ws.send(JSON.stringify({ type: "goal.stop" }));
    await until(async () => (await agent.getGoal()) === null || null, "the goal to end");
    expect((await chat()).find((m: Message) => m.id === card.id)!.body).toBe("This question is closed: the goal ended.");
    ws.close();
  }, 30_000);

  it("shows the standing goal to clients and lets a member stop it", async () => {
    setFakeModel((req) => {
      if (req.turns > 1 || !isCoordinator(req)) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id ? { text: "", toolCalls: [call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum." })] } : { text: "", toolCalls: [] };
    });
    const { ws, events, agent } = await setup();
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until morning" }));
    await until(() => events.some((e) => e.type === "goal.updated" && e.goal?.text === "Keep going.") || null, "goal shown");

    ws.send(JSON.stringify({ type: "sync", afterSeq: 0 }));
    const synced = await until(() => events.find((e) => e.type === "sync.result" && e.goal) ?? null, "sync with goal");
    expect(synced).toMatchObject({ goal: { text: "Keep going.", threads: 0 } });

    ws.send(JSON.stringify({ type: "goal.stop" }));
    await until(() => events.some((e) => e.type === "goal.updated" && e.goal === null) || null, "goal stopped");
    expect(await agent.getGoal()).toBeNull();
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    expect(chat.at(-1)!.body).toContain("stopped the standing goal");
    ws.close();
  });

  it("ends a standing goal once its budget is used up by the threads it opened", async () => {
    setFakeModel((req) => {
      if (req.turns > 1 || !isCoordinator(req)) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? {
            text: "",
            toolCalls: [
              call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum.", budget_tokens: 10_000 }),
              call("start_thread", { message_id: id, title: "Solo", instructions: "Solo", project_ack: "On it." }),
            ],
          }
        : { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup(async () => {});
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until morning" }));
    const solo = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    expect((await agent.getGoal())!.budget).toEqual({ tokens: 10_000, costMicros: null });
    const before = (await agent.getGoal())!.spent.tokens;
    // The coordinator's own turns count too (the fake model's calls use 1,100 tokens each).
    const stats = { model: "", durationMs: 1, calls: 0, inputTokens: 9000, cachedInputTokens: 0, outputTokens: 1000, costMicros: null, runtime: "local" as const, harness: "claude" };
    await agent.sendMessage({ threadId: solo.id, authorKind: "agent", authorId: "thread-agent", body: "Halfway.", stats });
    await until(async () => (await agent.getGoal()) === null || null, "the goal to end");
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    expect(chat.some((m: Message) => m.body.includes("its budget ran out"))).toBe(true);
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(10_000);
    ws.close();
  }, 20_000);

  it("ends a standing goal after wakes that start no work", async () => {
    setFakeModel((req) => {
      if (req.turns > 1 || !isCoordinator(req)) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? {
            text: "",
            toolCalls: [
              call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum." }),
              call("start_thread", { message_id: id, title: "Solo", instructions: "Solo", project_ack: "On it." }),
            ],
          }
        : { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup(async (turn) => {
      await turn.call("reply", { text: "Done." });
    });
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until morning" }));
    const solo = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    await until(async () => ((await agent.getThread(solo.id))?.status === "review_ready" ? true : null), "turn over");
    ws.send(JSON.stringify({ type: "thread.resolve", threadId: solo.id, resolved: true }));
    await until(async () => (await agent.getThread(solo.id))?.resolved || null, "resolved");

    await agent.coordinatorTurn();
    expect(await agent.getGoal()).toMatchObject({ wakes: 1, idle: 1 });
    // The fallback look finds no open thread and wakes it again; a second idle wake ends the goal.
    const { createdAt } = (await agent.getGoal())!;
    await agent.goalCheck({ createdAt, repeat: true });
    await agent.coordinatorTurn();
    expect(await agent.getGoal()).toBeNull();
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    expect(chat.at(-1)!.body).toContain("The standing goal ended");
    ws.close();
  }, 20_000);

  it("wakes the coordinator for its goal when the open threads all sit idle, waiting on it", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (req.turns > 1 || !isCoordinator(req)) return { text: "", toolCalls: [] };
      prompts.push(req.prompt);
      const id = newMessageId(req.prompt);
      if (id) {
        return {
          text: "",
          toolCalls: [
            call("set_goal", { message_id: id, goal: "Take the screenshots.", line: "Sabaha kadar devam ediyorum." }),
            call("start_thread", { message_id: id, title: "Screens", instructions: "Take the screenshots.", project_ack: "Başlıyorum." }),
          ],
        };
      }
      const waiting = /\[(thr_[0-9A-Z]{26})\][^\n]*no turn running now/.exec(req.prompt)?.[1];
      return req.prompt.includes("No thread is working now") && waiting
        ? { text: "", toolCalls: [call("message_thread", { thread_id: waiting, note: "GPU sende." })] }
        : { text: "", toolCalls: [] };
    });
    // The thread ends its turn open, waiting on a note from the coordinator, as people saw it do.
    const { ws, agent } = await setup(async (turn) => {
      await turn.call("reply", { text: turn.prompt.includes("GPU sende") ? "Taking them now." : "I wait until the coordinator writes GPU sende." });
    });
    ws.send(JSON.stringify({ type: "message.send", body: "Ekran görüntülerini sabaha kadar bitir" }));
    const screens = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    const replies = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === screens.id).map((m: Message) => m.body);
    await until(async () => ((await replies()).some((b: string) => b.includes("I wait until")) ? true : null), "waits");
    const looks = () =>
      runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => instance.getSchedules().filter((x) => x.callback === "idleCheck").length);
    await until(async () => ((await looks()) > 0 ? true : null), "idle look scheduled");

    // The thread is still open, so the old check never woke the goal: nothing ran, the goal slept for good.
    expect((await agent.getThread(screens.id))?.resolved).toBe(false);
    await agent.idleCheck();
    await agent.coordinatorTurn();
    expect(prompts.at(-1)).toContain("No thread is working now");
    expect(prompts.at(-1)).toContain(`[${screens.id}]`);
    await until(async () => ((await replies()).includes("Taking them now.") ? true : null), "note reached the thread");
    // Waking the waiting thread is the goal's work: the idle count does not grow.
    expect(await agent.getGoal()).toMatchObject({ wakes: 1, idle: 0 });
    ws.close();
  }, 20_000);

  it("without a goal, wakes the coordinator once to pass a note to a thread idle and waiting on it", async () => {
    const prompts: string[] = [];
    const tools: string[][] = [];
    setFakeModel((req) => {
      if (req.turns > 1 || !isCoordinator(req)) return { text: "", toolCalls: [] };
      prompts.push(req.prompt);
      tools.push(req.tools);
      const id = newMessageId(req.prompt);
      if (id) {
        return { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Screens", instructions: "Take the screenshots.", project_ack: "Başlıyorum." })] };
      }
      const waiting = /\[(thr_[0-9A-Z]{26})\][^\n]*no turn running now/.exec(req.prompt)?.[1];
      return req.prompt.includes("no standing goal is open") && waiting
        ? { text: "", toolCalls: [call("message_thread", { thread_id: waiting, note: "GPU sende.", project_ack: "Not geçildi." })] }
        : { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup(async (turn) => {
      await turn.call("reply", { text: turn.prompt.includes("GPU sende") ? "Taking them now." : "I wait until the coordinator writes GPU sende." });
    });
    ws.send(JSON.stringify({ type: "message.send", body: "Ekran görüntülerini al" }));
    const screens = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    const replies = async () => (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === screens.id).map((m: Message) => m.body);
    await until(async () => ((await replies()).some((b: string) => b.includes("I wait until")) ? true : null), "waits");
    // The look counts only threads whose turn is over, not just their reply sent.
    const turnOver = () =>
      until(async () => ((await (await getAgentByName(env.THREAD_AGENT, screens.id)).turnState()) === "idle" ? true : null), "turn over");
    await turnOver();
    expect(await agent.getGoal()).toBeNull();

    await agent.idleCheck();
    await agent.coordinatorTurn();
    const look = prompts.at(-1)!;
    expect(look).toContain("no standing goal is open");
    expect(look).toContain("I wait until the coordinator writes GPU sende.");
    // It may only pass notes on: no new threads, nothing in the project chat. Those tools stay listed,
    // the same as in the turn that started the thread (for the prompt cache), and refuse when called.
    expect(tools.at(-1)).toContain("message_thread");
    expect(tools.at(-1)).toEqual(tools[0]);
    await until(async () => ((await replies()).includes("Taking them now.") ? true : null), "note reached the thread");
    await turnOver();
    const chat = (await agent.getMessagesAfter(0)).messages.filter((m: Message) => m.threadId === null);
    expect(chat.map((m: Message) => m.body)).not.toContain("Not geçildi.");

    // Idle again with new last words, it looks once more; with the same words, not again.
    const looks = prompts.length;
    await agent.idleCheck();
    await agent.coordinatorTurn();
    expect(prompts.length).toBe(looks + 1);
    await agent.idleCheck();
    await agent.coordinatorTurn();
    expect(prompts.length).toBe(looks + 1);
    ws.close();
  }, 20_000);

  it("leaves a standing goal asleep while a thread's turn still runs", async () => {
    setFakeModel((req) => {
      if (req.turns > 1 || !isCoordinator(req)) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? {
            text: "",
            toolCalls: [
              call("set_goal", { message_id: id, goal: "Keep going.", line: "Devam ediyorum." }),
              call("start_thread", { message_id: id, title: "Long", instructions: "Long.", project_ack: "On it." }),
            ],
          }
        : { text: "", toolCalls: [] };
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { ws, agent } = await setup(async (turn) => {
      await turn.call("reply", { text: "Working on it." });
      await held;
    });
    ws.send(JSON.stringify({ type: "message.send", body: "Keep going until morning" }));
    const long = await until(async () => (await agent.listThreads())[0] ?? null, "thread");
    await until(async () => (await agent.getMessagesAfter(0)).messages.some((m: Message) => m.threadId === long.id && m.body === "Working on it.") || null, "running");

    await agent.idleCheck();
    const { createdAt } = (await agent.getGoal())!;
    await agent.goalCheck({ createdAt, repeat: true });
    const inbox = await runInDurableObject(agent as unknown as DurableObjectStub, (_, state) =>
      state.storage.sql.exec<{ kind: string }>("SELECT kind FROM coordinator_inbox").toArray(),
    );
    expect(inbox.filter((r) => r.kind === "goal")).toEqual([]);
    release();
    ws.close();
  }, 20_000);

  it("keeps a person's message for the retry when a coordinator turn dies before answering", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      prompts.push(req.prompt);
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Links", instructions: "Fix it.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const { ws, agent } = await setup();
    // The first turn dies the way a restart or a failed lookup does: thrown out of the queue callback.
    let failures = 0;
    await runInDurableObject(agent as unknown as DurableObjectStub, (instance) => {
      const self = instance as unknown as { runCoordinatorTurn: (...args: unknown[]) => Promise<void> };
      const real = self.runCoordinatorTurn.bind(instance);
      self.runCoordinatorTurn = async (...args) => {
        if (failures++ === 0) throw new Error("object restarted");
        return real(...args);
      };
    });
    ws.send(JSON.stringify({ type: "message.send", body: "links do not open on mobile" }));

    await until(async () => (failures > 0 ? true : null), "the failed turn");
    await agent.coordinatorTurn();
    const thread = await until(async () => (await agent.listThreads())[0] ?? null, "thread from the retry");
    expect(thread.title).toBe("Links");
    expect(prompts[0]).toMatch(/· NEW\n\s+links do not open on mobile/);
    // Handled once: a later turn finds nothing left.
    await agent.coordinatorTurn();
    expect(prompts).toHaveLength(1);
    ws.close();
  });

  it("lets people edit their own messages; the coordinator marks a project-chat edit seen", async () => {
    const prompts: string[] = [];
    setFakeModel((req) => {
      if (req.turns > 1 || !isCoordinator(req)) return { text: "", toolCalls: [] };
      prompts.push(req.prompt);
      return { text: "", toolCalls: [] }; // says nothing, so Myrel adds the 👀 itself
    });
    const { ws, events, agent } = await setup();
    ws.send(JSON.stringify({ type: "message.send", body: "helo" }));
    const sent = await until(async () => (prompts.length ? (await agent.getMessagesAfter(0)).messages[0] : null), "first turn");

    ws.send(JSON.stringify({ type: "message.edit", messageId: sent.id, body: "hello" }));
    const seen = await until(
      () => events.find((e) => e.type === "reaction.added" && e.reaction.messageId === sent.id) ?? null,
      "seen reaction",
    );
    expect(seen).toMatchObject({ reaction: { emoji: "👀", authorKind: "agent", authorId: "coordinator" } });
    const updated = events.find((e) => e.type === "message.updated" && e.message.id === sent.id);
    expect(updated).toMatchObject({ message: { body: "hello", seq: sent.seq } });
    expect(updated?.type === "message.updated" && updated.message.editedAt).toBeTruthy();
    expect(prompts[1]).toContain("## Messages people edited");
    expect(prompts[1]).toMatch(/· edited [^\n]+\n\s+hello/);

    // Only one's own messages, and not into an empty one.
    ws.send(JSON.stringify({ type: "message.edit", messageId: sent.id, body: "" }));
    await until(() => events.find((e) => e.type === "error" && e.code === "cannot_edit") ?? null, "empty refused");
    const notice = await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: "Hi" });
    ws.send(JSON.stringify({ type: "message.edit", messageId: notice.id, body: "Bye" }));
    await until(() => (events.filter((e) => e.type === "error" && e.code === "cannot_edit").length === 2 ? true : null), "agent message refused");
    expect((await agent.getMessage(notice.id))?.body).toBe("Hi");
    ws.close();
  });

  it("shows a thread agent the message a person edited as new, and marks it seen", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Color", instructions: "Paint it.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });
    const prompts: string[] = [];
    const play: Play = async (turn) => {
      prompts.push(turn.prompt);
      await turn.call("reply", { text: `Turn ${prompts.length}.` });
    };
    const { ws, events, agent } = await setup(play);
    ws.send(JSON.stringify({ type: "message.send", body: "paint the button" }));
    const thread: Thread = await until(async () => (await agent.listThreads())[0], "thread");
    await until(() => (prompts.length === 1 ? true : null), "first turn");
    await until(async () => ((await agent.getThread(thread.id))?.status === "review_ready" ? true : null), "first turn over");

    ws.send(JSON.stringify({ type: "message.send", threadId: thread.id, body: "make it blue" }));
    await until(() => (prompts.length === 2 ? true : null), "second turn");
    await until(async () => ((await agent.getThread(thread.id))?.status === "review_ready" ? true : null), "second turn over");
    const mine = (await agent.getThreadContext(thread.id))!.messages.find((m: Message) => m.body === "make it blue")!;

    ws.send(JSON.stringify({ type: "message.edit", messageId: mine.id, body: "make it red" }));
    await until(() => (prompts.length === 3 ? true : null), "turn for the edit");
    expect(prompts[2]).toMatch(/· edited [^\n]+· NEW\n\s+make it red/);
    const seen = await until(
      () => events.find((e) => e.type === "reaction.added" && e.reaction.messageId === mine.id) ?? null,
      "seen reaction",
    );
    expect(seen).toMatchObject({ reaction: { emoji: "👀", authorId: "thread-agent" } });
    const bodies = async () => (await agent.getThreadContext(thread.id))!.messages.map((m: Message) => m.body);
    await until(async () => ((await bodies()).includes("Turn 3.") ? true : null), "edit turn reply");
    // The turn lets go of the runner before the socket closes.
    const after = events.indexOf(seen);
    await until(
      () => (events.slice(after).some((e) => e.type === "agent.activity" && e.threadId === thread.id && !e.active) ? true : null),
      "edit turn over",
    );
    ws.close();
  }, 20_000);

  it("names every new project chat message again after the thread updates", () => {
    const m = { id: "cmsg_A", threadId: null, authorKind: "user", authorId: "u1", body: "two asks", createdAt: "2026-10-23T09:30:00.000Z", seq: 1 };
    const prompt = coordinatorPrompt({
      projectName: "P",
      names: { u1: "İsmail" },
      chat: [m as Message],
      threads: [],
      routines: [],
      inbox: [{ kind: "message", messageId: "cmsg_A" }, { kind: "thread", threadId: "thr_B", messageId: "cmsg_C" }],
      knowledge: { instructions: "", memoryIndex: "", memory: [], files: [], moreFiles: 0 },
      now: new Date("2026-10-23T09:30:05Z"),
      defaultTimezone: "UTC",
    });
    expect(prompt.trim().split("\n").at(-1)).toContain("Each NEW project chat message needs its own handling");
    expect(prompt.trim().split("\n").at(-1)).toContain("[cmsg_A]");
  });

  it("says in the coordinator's thread list which threads really run a turn now", () => {
    const thread = (id: string, title: string, status: Thread["status"]) =>
      ({ id, title, status, rootMessageId: "cmsg_R", resolved: false, createdAt: "", updatedAt: "" }) as unknown as Thread;
    const prompt = coordinatorPrompt({
      projectName: "P",
      names: {},
      chat: [],
      threads: [thread("thr_A", "Runs", "working"), thread("thr_B", "Queued", "working"), thread("thr_C", "Waits", "working"), thread("thr_D", "Ready", "review_ready")],
      turns: {
        thr_A: { state: "running", label: "Bash: render" },
        thr_B: { state: "queued", label: 'Queued: "Runs" is working in this folder' },
        thr_C: { state: "idle" },
        thr_D: { state: "idle" },
      },
      routines: [],
      inbox: [],
      knowledge: { instructions: "", memoryIndex: "", memory: [], files: [], moreFiles: 0 },
      now: new Date("2026-10-23T09:30:05Z"),
      defaultTimezone: "UTC",
    });
    expect(prompt).toContain('"Runs" · working · started on cmsg_R · a turn is running now\n');
    expect(prompt).not.toContain("Bash: render");
    expect(prompt).toContain('"Queued" · working · started on cmsg_R · a turn is due and waiting to start: Queued: "Runs" is working in this folder');
    expect(prompt).toContain('"Waits" · working · started on cmsg_R · no turn running now: it is idle, waiting for your answer or note');
    expect(prompt).toContain('"Ready" · review_ready · started on cmsg_R · no turn running now\n');
  });

  it("fits the coordinator's prompt for a CLI by leaving out the oldest chat messages, never a new one", () => {
    const msg = (n: number) =>
      ({ id: `cmsg_${n}`, threadId: null, authorKind: "user", authorId: "u1", body: `ask ${n} ${"x".repeat(2000)}`, createdAt: "2026-10-23T09:30:00.000Z", seq: n }) as Message;
    const input = {
      projectName: "P",
      names: { u1: "İsmail" },
      chat: Array.from({ length: 40 }, (_, i) => msg(i + 1)),
      threads: [],
      routines: [],
      inbox: [{ kind: "message" as const, messageId: "cmsg_1" }, { kind: "message" as const, messageId: "cmsg_40" }],
      knowledge: { instructions: "", memoryIndex: "", memory: [], files: [], moreFiles: 0 },
      now: new Date("2026-10-23T09:30:05Z"),
      defaultTimezone: "UTC",
    };
    const full = coordinatorPrompt(input);
    expect(fitCoordinatorPrompt(input, full.length)).toBe(full);
    const fitted = fitCoordinatorPrompt(input, 30_000);
    expect(fitted.length).toBeLessThanOrEqual(30_000);
    // The new ones stay, even the oldest; the oldest of the rest go first, and the prompt says so.
    expect(fitted).toContain("ask 1 ");
    expect(fitted).toContain("ask 40 ");
    expect(fitted).not.toContain("ask 2 ");
    expect(fitted).toContain("ask 39 ");
    expect(fitted).toMatch(/\((\d+) older messages left out to fit\)/);
    // As few as needed: one more message would not fit.
    const omitted = Number(/\((\d+) older/.exec(fitted)![1]);
    const kept = input.chat.filter((m, i) => m.id === "cmsg_1" || i >= omitted + 1);
    expect(coordinatorPrompt({ ...input, chat: [input.chat[omitted]!, ...kept], omitted: omitted - 1 }).length).toBeGreaterThan(30_000);
  });

  it("puts the time last in the coordinator's prompt, so turns share a prefix for the prompt cache", () => {
    const input = {
      projectName: "P",
      names: {},
      chat: [],
      threads: [],
      routines: [],
      inbox: [],
      knowledge: { instructions: "", memoryIndex: "", memory: [], files: [], moreFiles: 0 },
      defaultTimezone: "UTC",
    };
    const a = coordinatorPrompt({ ...input, now: new Date("2026-10-23T09:30:05Z") });
    const b = coordinatorPrompt({ ...input, now: new Date("2026-10-23T09:41:17Z") });
    const timeAt = a.indexOf("Current time:");
    expect(timeAt).toBeGreaterThan(a.indexOf("## Project chat"));
    expect(b.slice(0, timeAt)).toBe(a.slice(0, timeAt));
  });

  it("reports a failed coordinator turn in the project chat", async () => {
    setFakeModel(() => {
      throw new Error("should not be called");
    });
    const { ws, agent } = await setup();
    // A thread that does not exist is refused without reaching any agent.
    ws.send(JSON.stringify({ type: "message.send", threadId: "thr_01JZZZZZZZZZZZZZZZZZZZZZZZ", body: "x" }));
    ws.send(JSON.stringify({ type: "message.send", body: "hello" }));
    const notice = await until(async () => {
      const { messages } = await agent.getMessagesAfter(0);
      return messages.find((m: Message) => m.authorKind === "system");
    }, "system notice");
    // The fake model throws, so the coordinator reports the failure instead of going silent.
    expect(notice.body).toContain("should not be called");
    ws.close();
  });

  it("meters every model call and reports it on the usage dashboard", async () => {
    setFakeModel((req) => {
      if (req.turns > 1) return { text: "", toolCalls: [] };
      const id = newMessageId(req.prompt);
      return id
        ? { text: "", toolCalls: [call("start_thread", { message_id: id, title: "Pricing", instructions: "Look into it.", project_ack: "On it." })] }
        : { text: "", toolCalls: [] };
    });

    const { project, ws, token, agent } = await setup(async (turn) => {
      await turn.call("reply", { text: "Here it is." });
    });
    ws.send(JSON.stringify({ type: "message.send", body: "what does it cost?" }));

    const usage = async (query = "") =>
      (await (await api(`/api/usage?days=7&tzOffset=-180${query}`, { token })).json()) as UsageSummary;
    // Coordinator: start_thread, then stop. The thread's agent ran on the person's own CLI and account.
    const summary = await until(async () => {
      const s = await usage("&cli=coordinator");
      return s.totals.calls === 2 ? s : null;
    }, "two metered calls");
    await until(async () => (await agent.getMessagesAfter(0)).messages.some((m: Message) => m.body === "Here it is."), "the reply");

    // The fake model reports 1000 input / 100 output tokens per call and auto has no built-in price.
    expect(summary.totals).toMatchObject({
      calls: 2,
      inputTokens: 2000,
      cachedInputTokens: 0,
      outputTokens: 200,
      costMicros: 0,
      unpricedCalls: 2,
      turns: 1,
      modelOutputTokens: 200,
    });
    // The thread's agent ran on the person's computer, so no sandbox time.
    expect(summary.sandbox).toEqual({ runs: 0, seconds: 0 });
    await env.DB.prepare(
      "INSERT INTO sandbox_runs (id, project_id, thread_id, started_at, ended_at, seconds) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind("task_sandbox_test", project.id, "thread_x", Date.now() - 90_000, Date.now(), 90)
      .run();
    expect((await usage()).sandbox).toEqual({ runs: 1, seconds: 90 });
    expect((await usage("&projectId=proj_01JZZZZZZZZZZZZZZZZZZZZZZZ")).sandbox).toEqual({ runs: 0, seconds: 0 });
    expect(summary.daily).toHaveLength(7);
    expect(summary.daily.at(-1)!.calls).toBe(2);
    expect(summary.byProject).toEqual([expect.objectContaining({ projectId: project.id, name: "Myrel", calls: 2 })]);
    expect(summary.byModel).toEqual([expect.objectContaining({ provider: "fireworks", model: "auto" })]);
    expect(Object.fromEntries(summary.byAgent.map((a) => [a.agent, a.calls]))).toEqual({ coordinator: 2 });

    const [row] = (await env.DB.prepare("SELECT user_id FROM usage_events WHERE project_id = ?").bind(project.id).all())
      .results;
    expect(row!.user_id).toMatch(/.+/);

    // Filters: another project id matches nothing, and other people never see this usage.
    expect((await usage("&projectId=proj_01JZZZZZZZZZZZZZZZZZZZZZZZ")).totals.calls).toBe(0);
    const other = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `o${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "O" }),
    });
    const theirs = await api("/api/usage", { token: other.headers.get("set-auth-token")! });
    expect(((await theirs.json()) as UsageSummary).totals.calls).toBe(0);
    expect((await api("/api/usage")).status).toBe(401);
    ws.close();
  });
});
