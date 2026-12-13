import type { Goal, GoalCheck } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { checkedText, criterionCardMessage, failsCardMessage, goalBranches, goalOutcomeLine } from "../src/agents/goal-check";

const check = (over: Partial<GoalCheck> = {}): GoalCheck => ({
  at: "2026-12-07T07:40:00.000Z",
  ran: true,
  passed: true,
  code: 0,
  output: "",
  base: "main@1a2b3c4",
  branches: 2,
  reason: null,
  ...over,
});
const goal = (c: GoalCheck | null, approved = true): Goal =>
  ({
    text: "Sabaha kadar bildirim ayarlarını bitir",
    criterion: { text: "Testler geçince", command: "pnpm test", approved },
    check: c,
  }) as Goal;

describe("a goal's check, in the reader's language", () => {
  it("names what was checked without English in a Turkish line", () => {
    expect(checkedText(check(), "tr")).toBe("main@1a2b3c4 + 2 dal");
    expect(checkedText(check({ branches: 1 }), "en")).toBe("main@1a2b3c4 + 1 branch");
    expect(checkedText(check({ base: "", branches: 0 }), "tr")).toBe("varsayılan dal");
    const card = failsCardMessage(check({ passed: false, code: 1 }), "tr");
    expect(card).toContain("(main@1a2b3c4 + 2 dal)");
    expect(card).not.toMatch(/branch|default/);
  });

  it("puts no raw timestamp in the line a goal ends with", () => {
    const line = goalOutcomeLine("reached", goal(check()), "tr");
    expect(line).toBe("Ulaşıldı · kontrol komutu geçti (main@1a2b3c4 + 2 dal).");
    expect(goalOutcomeLine("gave_up", goal(check({ passed: false, code: 1 })), "en")).toBe(
      "Gave up: the last check failed (exit 1, main@1a2b3c4 + 2 branches).",
    );
  });

  it("says why a check could not run in the reader's language when Myrel knows", () => {
    const outdated = check({ ran: false, passed: false, code: null, output: "Update myrel-runner on this computer…", reason: "outdated" });
    expect(goalOutcomeLine("unverified", goal(outdated), "tr")).toBe("Doğrulanamadı: bilgisayarındaki myrel-runner bunun için eski.");
    // Otherwise the computer's own words, e.g. a branch that would not merge.
    const conflict = check({ ran: false, passed: false, code: null, output: "The branch feat does not merge cleanly onto main@1a2b3c4" });
    expect(goalOutcomeLine("unverified", goal(conflict), "en")).toContain("does not merge cleanly");
  });

  it("tells the person the copy is clean before they approve", () => {
    const card = criterionCardMessage({ text: "Testler geçince", command: "pnpm test", approved: false }, "tr");
    expect(card).toContain("```sh\npnpm test\n```");
    expect(card).toContain("pnpm install && pnpm test");
  });

  it("says before approval that the agents' code runs on the computer and forks are left out", () => {
    const en = criterionCardMessage({ text: "Tests pass", command: "pnpm test", approved: false }, "en");
    expect(en).toContain("Whatever code the agents put on those branches runs on your computer with it; pull requests from forks are left out.");
    const tr = criterionCardMessage({ text: "Testler geçince", command: "pnpm test", approved: false }, "tr");
    expect(tr).toContain("fork'lardan gelen PR'lar dışarıda bırakılır");
  });

  it("names the pull requests from forks a check left out", () => {
    expect(checkedText(check({ forks: 1 }), "en")).toBe("main@1a2b3c4 + 2 branches; 1 pull request from a fork left out");
    expect(checkedText(check({ branches: 0, forks: 2 }), "tr")).toBe("main@1a2b3c4; fork'tan gelen 2 PR dışarıda bırakıldı");
    expect(checkedText(check({ forks: 0 }), "en")).toBe("main@1a2b3c4 + 2 branches");
  });
});

describe("the branches a goal's check merges", () => {
  const pull = (threadId: string, branch: string, number: number, fork: boolean | null) => ({ threadId, branch, sha: `sha-${number}`, number, fork });

  it("takes the goal's threads' pull requests and leaves out those from forks", () => {
    const picked = goalBranches(
      [
        pull("t1", "myrel/a", 1, false),
        pull("t1", "patch-1", 2, true),
        // Followed before Myrel knew: still merged, and the runner never fetches a fork's head for it.
        pull("t2", "myrel/b", 3, null),
        pull("other", "myrel/c", 4, false),
        pull("t2", "--upload-pack=x", 5, false),
      ],
      new Set(["t1", "t2"]),
    );
    expect(picked.branches).toEqual([
      { name: "myrel/a", sha: "sha-1", pull: 1 },
      { name: "myrel/b", sha: "sha-3", pull: 3 },
    ]);
    expect(picked.heads).toEqual(["sha-1", "sha-3"]);
    expect(picked.forks).toBe(1);
  });
});
