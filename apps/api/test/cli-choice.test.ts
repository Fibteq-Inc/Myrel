import type { Message } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { askOffer, coordinatorPrompt, goalTurn, offeredFor, pickCli, renderCli } from "../src/agents/coordinator";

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
      computerClis: [
        { id: "claude", version: "2.1.0", limits: { status: "limited", windows: [{ kind: "session", usedPercent: 100, resetsAt: null }], at: new Date().toISOString() } },
        { id: "codex", version: "0.50.0" },
      ],
    });
    expect(prompt).toContain("CLIs offered: Claude Code [claude], Codex CLI [codex]");
    expect(prompt).toContain("## The computer's CLIs");
    expect(prompt).toContain("Claude Code [claude] 2.1.0: LIMITED, refuses work until a reset; session 100% used");
    expect(renderCli({ id: "codex", version: null })).toBe("- Codex CLI [codex]: no limits reported");
  });
});
