import type { Message } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { askOffer, coordinatorPrompt, dropStaleGoalWakes, goalTurn, offeredFor, pickCli, renderCli } from "../src/agents/coordinator";

describe("picking a thread's CLI", () => {
  it("keeps the folder's CLI when the ask offers none, and the only one when it offers one", () => {
    expect(pickCli([], "codex", "why")).toBeNull();
    expect(pickCli(["codex"], undefined, undefined)).toEqual({ id: "codex", options: ["codex"], by: "person", reason: null });
  });

  it("needs the coordinator's pick among several, with a reason people can read", () => {
    expect(() => pickCli(["claude", "codex"], undefined, undefined)).toThrow(/Pass cli/);
    expect(() => pickCli(["claude", "codex"], "antigravity", "why")).toThrow(/Pass cli/);
    expect(() => pickCli(["claude", "codex"], "codex", "  ")).toThrow(/cli_reason/);
    expect(pickCli(["claude", "codex"], "codex", " Claude Code is at its limit. ")).toEqual({
      id: "codex",
      options: ["claude", "codex"],
      by: "coordinator",
      reason: "Claude Code is at its limit.",
    });
  });

  it("lets a thread on the coordinator's own post, splitting the ask, pick among the ask's CLIs", () => {
    const base = { projectId: "proj_01JTEST0000000000000000001", threadId: null, seq: 1, createdAt: new Date().toISOString() };
    const ask: Message = { ...base, id: "msg_01JTEST0000000000000000001", authorKind: "user", authorId: "u1", body: "Both", clis: ["claude", "codex"] };
    const post: Message = { ...base, id: "msg_01JTEST0000000000000000002", authorKind: "agent", authorId: "coordinator", body: "Codex side", seq: 2 };
    const posted = new Set([post.id]);
    // The person's message offers its own CLIs; the coordinator's post from this turn inherits the ask's.
    expect(offeredFor(ask, posted, ["codex"])).toEqual(["claude", "codex"]);
    expect(offeredFor(post, posted, ["claude", "codex"])).toEqual(["claude", "codex"]);
    expect(pickCli(offeredFor(post, posted, ["claude", "codex"]), "codex", "Codex tarafı.")).toMatchObject({ id: "codex", by: "coordinator" });
    // An older post of the coordinator's, or a post this turn with no ask offering CLIs, keeps the folder's CLI.
    expect(offeredFor(post, new Set(), ["claude", "codex"])).toEqual([]);
    expect(offeredFor(post, posted, [])).toEqual([]);
    expect(pickCli(offeredFor(post, posted, []), "codex", "why")).toBeNull();
  });

  it("gives the coordinator's own posts the goal's CLIs only in a turn the goal alone woke", () => {
    const base = { projectId: "proj_01JTEST0000000000000000001", threadId: null, seq: 1, createdAt: new Date().toISOString() };
    const picked: Message = { ...base, id: "msg_01JTEST0000000000000000001", authorKind: "user", authorId: "u1", body: "Both", clis: ["codex"] };
    const plain: Message = { ...base, id: "msg_01JTEST0000000000000000002", authorKind: "user", authorId: "u1", body: "And this", seq: 2 };
    const chat = [picked, plain];
    // A new ask that offers CLIs wins over the goal's.
    expect(askOffer(chat, new Set([picked.id, plain.id]), ["minimax"], false)).toEqual(["codex"]);
    // A new ask with no pick keeps the folder's CLI, goal or not.
    expect(askOffer(chat, new Set([plain.id]), ["minimax"], false)).toEqual([]);
    // The goal's own wake: its CLIs.
    expect(askOffer(chat, new Set(), ["minimax"], true)).toEqual(["minimax"]);
    expect(askOffer(chat, new Set(), [], true)).toEqual([]);

    // Only the goal and its threads' news make a goal turn; a routine or a person's message does not.
    const wake = { kind: "goal", reason: "idle" } as const;
    expect(goalTurn([wake, { kind: "finished", threadId: "thr_1" }])).toBe(true);
    expect(goalTurn([{ kind: "finished", threadId: "thr_1" }])).toBe(false);
    expect(goalTurn([wake, { kind: "routine", messageId: plain.id, routineId: "rtn_1", name: "Daily" }])).toBe(false);
    expect(goalTurn([wake, { kind: "message", messageId: plain.id }])).toBe(false);

    // A wake queued for another goal, or naming none, is dropped; the open goal's stays.
    const own = { kind: "goal", reason: "end", goal: "2026-12-09T09:00:00.000Z" } as const;
    const old = { kind: "goal", reason: "end", goal: "2026-12-08T09:00:00.000Z" } as const;
    expect(dropStaleGoalWakes([own, old, wake, { kind: "finished", threadId: "thr_1" }], own.goal)).toEqual([own, { kind: "finished", threadId: "thr_1" }]);
    expect(dropStaleGoalWakes([own], undefined)).toEqual([]);

    // for_goal on the coordinator's own post takes the goal's CLIs over the turn's ask's.
    const post: Message = { ...base, id: "msg_01JTEST0000000000000000003", authorKind: "agent", authorId: "coordinator", body: "Next", seq: 3 };
    expect(offeredFor(post, new Set([post.id]), [], ["minimax"])).toEqual(["minimax"]);
    expect(offeredFor(post, new Set([post.id]), ["codex"])).toEqual(["codex"]);
  });

  it("shows the coordinator the offered CLIs and the computer's limits", () => {
    const ask: Message = {
      id: "msg_01JTEST0000000000000000001",
      projectId: "proj_01JTEST0000000000000000001",
      threadId: null,
      authorKind: "user",
      authorId: "u1",
      body: "Fix the tests",
      clis: ["claude", "codex"],
      seq: 1,
      createdAt: new Date().toISOString(),
    };
    const prompt = coordinatorPrompt({
      projectName: "Myrel",
      names: { u1: "İsmail" },
      chat: [ask],
      threads: [],
      routines: [],
      inbox: [{ kind: "message", messageId: ask.id }],
      knowledge: { instructions: "", memoryIndex: "", memory: [], files: [], moreFiles: 0 },
      now: new Date(),
      defaultTimezone: "UTC",
      askerClis: {
        u1: [
          { id: "claude", version: "2.1.0", limits: { status: "limited", windows: [{ kind: "session", usedPercent: 100, resetsAt: null }], at: new Date().toISOString() } },
          { id: "codex", version: "0.50.0" },
        ],
      },
    });
    expect(prompt).toContain("CLIs offered: Claude Code [claude], Codex CLI [codex]");
    expect(prompt).toContain("Limits on İsmail's computer:");
    expect(prompt).toContain("Claude Code [claude] 2.1.0: LIMITED, refuses work until a reset; session 100% used");
    expect(renderCli({ id: "codex", version: null })).toBe("- Codex CLI [codex]: no limits reported");
  });

  it("shows each ask's limits from its own author's computer when two people offer CLIs in one turn", () => {
    const at = new Date().toISOString();
    const base = { projectId: "proj_01JTEST0000000000000000001", threadId: null, createdAt: at, authorKind: "user" as const };
    const first: Message = { ...base, id: "msg_01JTEST0000000000000000001", authorId: "u1", body: "Fix the tests", clis: ["claude", "codex"], seq: 1 };
    const second: Message = { ...base, id: "msg_01JTEST0000000000000000002", authorId: "u2", body: "Write the docs", clis: ["claude", "codex"], seq: 2 };
    const full = { status: "limited" as const, windows: [{ kind: "session" as const, usedPercent: 100, resetsAt: null }], at };
    const prompt = coordinatorPrompt({
      projectName: "Myrel",
      names: { u1: "İsmail", u2: "Ayşe" },
      chat: [first, second],
      threads: [],
      routines: [],
      inbox: [
        { kind: "message", messageId: first.id },
        { kind: "message", messageId: second.id },
      ],
      knowledge: { instructions: "", memoryIndex: "", memory: [], files: [], moreFiles: 0 },
      now: new Date(),
      defaultTimezone: "UTC",
      // İsmail's Claude Code is out; Ayşe's Codex is; neither report stands for the other's ask.
      askerClis: {
        u1: [{ id: "claude", version: "2.1.0", limits: full }, { id: "codex", version: "0.50.0" }],
        u2: [{ id: "claude", version: "2.1.0" }, { id: "codex", version: "0.50.0", limits: full }],
      },
    });
    const [, afterFirst] = prompt.split("Limits on İsmail's computer:");
    const [mine, afterSecond] = afterFirst!.split("Limits on Ayşe's computer:");
    expect(mine).toContain("Claude Code [claude] 2.1.0: LIMITED");
    expect(mine).not.toContain("Codex CLI [codex] 0.50.0: LIMITED");
    expect(afterSecond).toContain("Codex CLI [codex] 0.50.0: LIMITED");
    expect(afterSecond).not.toContain("Claude Code [claude] 2.1.0: LIMITED");
  });
});
