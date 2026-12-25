import { createId, type PullRequest, type Thread } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { groupThreads } from "../src/thread-groups";

const projectId = createId("project");
const thread = (title: string, patch: Partial<Thread> = {}): Thread => ({
  id: createId("thread"),
  projectId,
  rootMessageId: createId("message"),
  ackMessageId: null,
  title,
  status: "review_ready",
  statusText: null,
  needs: null,
  resolved: false,
  closeReason: null,
  duplicateOf: null,
  cli: null,
  runner: null,
  model: null,
  seenSeq: null,
  parentId: null,
  budget: null,
  resumesAt: null,
  ownerId: null,
  summary: null,
  label: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...patch,
});
const pr = (threadId: string, state: PullRequest["state"]) => ({ url: createId("message"), threadId, state }) as unknown as PullRequest;
const state = (threads: Thread[], prs: PullRequest[] = []) => ({
  threads: Object.fromEntries(threads.map((t) => [t.id, t])),
  pullRequests: Object.fromEntries(prs.map((p) => [p.url, p])),
});
const titles = (g: ReturnType<typeof groupThreads>) => g.open.map((o) => [o.group, o.threads.map((t) => t.title)]);

describe("groupThreads", () => {
  it("puts each open thread where it stands, in order, and leaves out empty groups", () => {
    const review = thread("open pr");
    const merged = thread("merged pr");
    const asks = thread("asks", { needs: "decision" });
    const card = thread("card left open", { status: "working", summary: { replies: 1, usage: null, planMessageId: null, waiting: 1 } });
    const all = [merged, review, thread("works", { status: "working" }), asks, card, thread("failed", { status: "failed" }), thread("done", { status: "done", resolved: true })];
    // A thread that waits on a person stays there with a pull request open too.
    const grouped = groupThreads(state(all, [pr(review.id, "open"), pr(merged.id, "merged"), pr(asks.id, "open")]));
    expect(titles(grouped)).toEqual([
      ["waiting", ["asks", "card left open", "failed"]],
      ["working", ["works"]],
      ["review", ["open pr"]],
      ["idle", ["merged pr"]],
    ]);
    expect(grouped.resolved.map((t) => t.title)).toEqual(["done"]);
    expect(titles(groupThreads(state([thread("one")])))).toEqual([["idle", ["one"]]]);
  });

  it("lists the most recently active first, filters by title and keeps a check under its thread", () => {
    const old = thread("Fix login");
    const recent = thread("Fix logout", { updatedAt: "2026-12-02T00:00:00.000Z" });
    const check = thread("Fix login check", { parentId: old.id });
    const grouped = groupThreads(state([old, recent, check, thread("Docs")]), " fix ");
    expect(titles(grouped)).toEqual([["idle", ["Fix logout", "Fix login"]]]);
    expect(grouped.children.get(old.id)).toEqual([check]);
  });
});
