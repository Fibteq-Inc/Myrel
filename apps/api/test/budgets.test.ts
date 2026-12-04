import type { Message } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { budgetAnswer, raisedBudget } from "../src/agents/thread-budget";
import { agentProject, api, type Play, signUp, until } from "./fake-agent";

/** A thread on the person's fake computer in a project whose threads may use `budget`, worked by `play`. */
async function budgetSetup(play: Play, budget: { tokens: number | null; costMicros: number | null } | null) {
  const token = await signUp();
  const computer = await agentProject(token, play);
  const { project } = computer;
  const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
  const saved = await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token, body: JSON.stringify({ threadBudget: budget }) });
  expect(saved.status).toBe(200);
  const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
  const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: me, body: "Write the tests" });
  const thread = await projectAgent.createThread(root.id, "Tests");
  const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
  await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Write the tests.", actor: me });
  const messages = async () => (await projectAgent.getMessagesAfter(0, 500)).messages.filter((m: Message) => m.threadId === thread.id);
  return { ...computer, token, me, projectAgent, threadAgent, thread, messages };
}

describe("thread budgets", () => {
  it("are off by default and saved with the project's settings", async () => {
    const token = await signUp();
    const created = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Budgets" }) });
    const { project } = (await created.json()) as { project: { id: string } };
    const read = async () => ((await (await api(`/api/projects/${project.id}/settings`, { token })).json()) as { settings: Record<string, unknown> }).settings;
    expect(await read()).toMatchObject({ threadBudget: null, goalBudget: null });
    const budget = { tokens: 2_000_000, costMicros: 3_000_000 };
    await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token, body: JSON.stringify({ threadBudget: budget, goalBudget: { tokens: null, costMicros: null } }) });
    // A budget with neither part set limits nothing, so it is stored as off.
    expect(await read()).toMatchObject({ threadBudget: budget, goalBudget: null });
  });

  it("warn at 80%, stop the turn when full and go on after +50% on the card", { timeout: 40_000 }, async () => {
    let computer!: Awaited<ReturnType<typeof budgetSetup>>;
    const usage = (taskId: string, tokens: number) =>
      computer.send({ type: "task.progress", taskId, text: "", usage: { inputTokens: tokens - 100, outputTokens: 100 } });
    computer = await budgetSetup(
      async (turn, index) => {
        if (index > 0) return "Done.";
        usage(turn.start.taskId, 850);
        await until(async () => (await computer.messages()).some((m) => m.body.includes("85% of its budget")), "the warning line");
        usage(turn.start.taskId, 1100);
        await until(() => computer.frames.some((f) => f.type === "task.cancel" && f.taskId === turn.start.taskId), "task.cancel");
        return { fail: "Cancelled." };
      },
      { tokens: 1000, costMicros: null },
    );
    const { projectAgent, threadAgent, thread, me, messages, turns } = computer;

    const card = await until(async () => (await messages()).find((m) => m.body.includes("```decision") && m.body.includes("+50%")), "the budget card");
    expect(card.body).toContain("used up its budget");
    await until(async () => (await projectAgent.getThread(thread.id))?.needs === "decision", "the thread to wait on the card");
    expect((await projectAgent.getThread(thread.id))!.status).toBe("review_ready");
    // No failure report: the stop was Myrel's.
    expect((await messages()).some((m) => m.body.includes("was cancelled"))).toBe(false);
    expect(turns).toHaveLength(1);

    const tap = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "+50%", pick: { messageId: card.id, card: 0 } });
    await threadAgent.wake({ kind: "message", messageId: tap.id, body: tap.body, authorId: me, seq: tap.seq, pick: { messageId: card.id, card: 0 } });

    await until(() => turns.length === 2, "the turn after the raise");
    // Half again over what it had used (more than the old limit).
    expect((await projectAgent.getThread(thread.id))!.budget).toEqual({ tokens: 1650, costMicros: null });
    expect(turns[1]!.prompt).toContain("stopped at the thread's budget");
    expect((await messages()).some((m) => m.authorKind === "system" && m.body.includes("The budget is now 1.6K tokens"))).toBe(true);
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "review_ready", "the turn to end");
    computer.close();
  });

  it("start no turn while full, and ask once more only when someone writes after Stop", { timeout: 40_000 }, async () => {
    let computer!: Awaited<ReturnType<typeof budgetSetup>>;
    computer = await budgetSetup(
      async (turn) => {
        computer.send({ type: "task.progress", taskId: turn.start.taskId, text: "", usage: { inputTokens: 2000, outputTokens: 10 } });
        await until(() => computer.frames.some((f) => f.type === "task.cancel" && f.taskId === turn.start.taskId), "task.cancel");
        return { fail: "Cancelled." };
      },
      { tokens: 1000, costMicros: null },
    );
    const { projectAgent, threadAgent, thread, me, messages, turns } = computer;
    const cards = async () => (await messages()).filter((m) => m.body.includes("```decision"));
    const card = await until(async () => (await cards())[0], "the budget card");

    const tap = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "Stop", pick: { messageId: card.id, card: 2 } });
    await threadAgent.wake({ kind: "message", messageId: tap.id, body: tap.body, authorId: me, seq: tap.seq, pick: { messageId: card.id, card: 2 } });
    expect((await projectAgent.getThread(thread.id))!.needs).toBeNull();

    // A wake nobody asked for (a routine, a CI event) starts nothing and asks nobody.
    await threadAgent.wake({ kind: "routine", name: "Nightly", prompt: "Check CI" });
    await new Promise((r) => setTimeout(r, 300));
    expect(turns).toHaveLength(1);
    expect(await cards()).toHaveLength(1);

    // Someone writing gets the card again instead of a turn.
    const m = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body: "Please finish it" });
    await threadAgent.wake({ kind: "message", messageId: m.id, body: m.body, authorId: me, seq: m.seq });
    await until(async () => (await cards()).length === 2, "the second card");
    expect(turns).toHaveLength(1);
    computer.close();
  });

  it("read the card's labels in either language and raise from what was used", () => {
    expect(budgetAnswer("+50%")).toBe("half");
    expect(budgetAnswer(" +%100 ")).toBe("double");
    expect(budgetAnswer("durdur")).toBe("stop");
    expect(budgetAnswer("go on")).toBeNull();
    expect(raisedBudget({ tokens: 1000, costMicros: 2_000_000 }, { tokens: 400, costMicros: 3_000_000 }, "double")).toEqual({
      tokens: 2000,
      costMicros: 6_000_000,
    });
  });
});
