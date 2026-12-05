import type { HomeThreadPeek, LiveThread, Notification, Project } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { closedThreads, liveProgress, liveThreadGroups, peekPlan, peekReply, recentThreads } from "../src/live-threads";

const thread = (id: string, state: LiveThread["state"], updatedAt = "2026-11-04T10:00:00.000Z", rest: Partial<LiveThread> = {}): LiveThread => ({
  id,
  title: id,
  state,
  needs: null,
  cards: 0,
  step: null,
  progress: null,
  updatedAt,
  ...rest,
});
const project = (id: string, live?: LiveThread[], replied?: LiveThread[]): Project => ({ id, name: id, role: "owner", createdAt: "2026-11-01T10:00:00.000Z", live, replied });
const ids = (rows: { thread: LiveThread }[]) => rows.map((r) => r.thread.id);

describe("liveThreadGroups", () => {
  it("splits by who is up and keeps the project list's order", () => {
    const { waiting, working } = liveThreadGroups([
      project("pinned", [thread("a", "working"), thread("b", "waiting")]),
      project("idle", []),
      project("older"),
      project("next", [thread("c", "queued"), thread("d", "failed")]),
    ]);
    expect(ids(waiting)).toEqual(["b", "d"]);
    expect(ids(working)).toEqual(["a", "c"]);
    expect(waiting[1]?.project.id).toBe("next");
  });

  it("lists threads that replied apart, newest first across projects", () => {
    const { working, replied } = liveThreadGroups([
      project("a", [thread("w", "working")], [thread("old", "replied", "2026-11-02T10:00:00.000Z")]),
      project("b", undefined, [thread("new", "replied", "2026-11-04T10:00:00.000Z")]),
    ]);
    expect(ids(working)).toEqual(["w"]);
    expect(ids(replied)).toEqual(["new", "old"]);
    expect(replied[0]?.project.id).toBe("b");
  });

  it("splits what waits on a person by what it asks", () => {
    const { decisions, reviews, blocked, failed, waiting } = liveThreadGroups([
      project("p", [
        thread("card", "waiting", undefined, { cards: 1 }),
        thread("question", "waiting", undefined, { needs: "decision" }),
        thread("draft", "waiting", undefined, { needs: "review" }),
        thread("stuck", "waiting", undefined, { needs: "blocked" }),
        thread("broke", "failed"),
        // A card wins over the review the same turn asked for.
        thread("both", "waiting", undefined, { needs: "review", cards: 2 }),
      ]),
    ]);
    expect(ids(decisions)).toEqual(["card", "question", "both"]);
    expect(ids(reviews)).toEqual(["draft"]);
    expect(ids(blocked)).toEqual(["stuck"]);
    expect(ids(failed)).toEqual(["broke"]);
    expect(ids(waiting)).toEqual(["card", "question", "draft", "stuck", "broke", "both"]);
  });
});

describe("liveProgress", () => {
  it("reads a plan's share from its progress", () => {
    expect(liveProgress(thread("a", "working", undefined, { progress: "2/5" }))).toBe(0.4);
    expect(liveProgress(thread("a", "working", undefined, { progress: "0/2" }))).toBe(0);
    expect(liveProgress(thread("a", "working", undefined, { progress: "3/3" }))).toBe(1);
  });

  it("has nothing to show without a plan", () => {
    expect(liveProgress(thread("a", "working"))).toBeNull();
    expect(liveProgress(thread("a", "working", undefined, { progress: "2" }))).toBeNull();
    expect(liveProgress(thread("a", "working", undefined, { progress: "1/0" }))).toBeNull();
  });
});

const news = (threadId: string | null, kind: Notification["kind"], projectId = "p"): Notification => ({
  id: `n_${threadId}_${kind}`,
  projectId,
  threadId,
  kind,
  title: `${threadId}`,
  body: "",
  url: "/",
  readAt: null,
  createdAt: "2026-11-04T10:00:00.000Z",
});
const titles = (notifications: Notification[], projects: Project[]) => recentThreads(notifications, projects).map((r) => r.notification.title);

describe("recentThreads", () => {
  it("lists each thread once, by its latest news", () => {
    expect(titles([news("a", "done"), news("a", "ready"), news("b", "ready")], [project("p")])).toEqual(["a", "b"]);
  });

  it("reads a thread closed by hand as finished, not by the reply before it", () => {
    const rows = recentThreads([news("a", "done"), news("a", "ready")], [project("p")]);
    expect(rows.map((r) => r.notification.kind)).toEqual(["done"]);
  });

  it("leaves out a thread whose latest news is not a result", () => {
    expect(titles([news("a", "decision"), news("a", "ready"), news("b", "failed")], [project("p")])).toEqual([]);
  });

  it("leaves out threads in progress or replied, other projects and news with no thread", () => {
    const projects = [project("p", [thread("live", "working")], [thread("open", "replied")])];
    expect(titles([news("live", "ready"), news("open", "ready"), news("x", "done", "gone"), news(null, "done"), news("a", "done")], projects)).toEqual(["a"]);
  });

  it("stops at five", () => {
    expect(titles(["a", "b", "c", "d", "e", "f"].map((id) => news(id, "done")), [project("p")])).toHaveLength(5);
  });
});

describe("closedThreads", () => {
  const closed = (notifications: Notification[], projects: Project[]) => closedThreads(notifications, projects).map((r) => r.notification.title);

  it("lists closed threads newest first, each once", () => {
    expect(closed([news("a", "done"), news("b", "done"), news("a", "done")], [project("p")])).toEqual(["a", "b"]);
  });

  it("leaves out a thread whose latest news is not its closing", () => {
    expect(closed([news("a", "ready"), news("a", "done"), news("b", "failed")], [project("p")])).toEqual([]);
  });

  it("leaves out a reopened thread at work, other projects and news with no thread", () => {
    const projects = [project("p", [thread("live", "working")])];
    expect(closed([news("live", "done"), news("x", "done", "gone"), news(null, "done"), news("a", "done")], projects)).toEqual(["a"]);
  });

  it("stops at ten", () => {
    expect(closed("abcdefghijkl".split("").map((id) => news(id, "done")), [project("p")])).toHaveLength(10);
  });
});

describe("peekPlan", () => {
  type Step = NonNullable<HomeThreadPeek["plan"]>["steps"][number];
  const states: Record<string, Step["state"]> = { d: "done", a: "active", t: "todo", s: "skipped" };
  const plan = (marks: string): { title: string; steps: Step[] } => ({
    title: "Plan",
    steps: [...marks].map((m, i) => ({ state: states[m]!, text: `s${i}`, depth: 0 })),
  });
  const texts = (r: ReturnType<typeof peekPlan>) => [r.done, r.steps.map((s) => s.text), r.more];

  it("shows a short plan whole, without skipped or nested steps", () => {
    const p = plan("dat");
    p.steps.push({ state: "todo", text: "nested", depth: 1 }, { state: "skipped", text: "skip", depth: 0 });
    expect(texts(peekPlan(p))).toEqual([0, ["s0", "s1", "s2"], 0]);
    expect(texts(peekPlan(null))).toEqual([0, [], 0]);
  });

  it("folds a long plan around the step at work", () => {
    expect(texts(peekPlan(plan("ddddattt")))).toEqual([3, ["s3", "s4", "s5", "s6"], 1]);
    expect(texts(peekPlan(plan("attttttt")))).toEqual([0, ["s0", "s1", "s2", "s3"], 4]);
    expect(texts(peekPlan(plan("dddddddd")))).toEqual([4, ["s4", "s5", "s6", "s7"], 0]);
    expect(texts(peekPlan(plan("ddddddda")))).toEqual([4, ["s4", "s5", "s6", "s7"], 0]);
  });
});

describe("peekReply", () => {
  it("is the agent's newest message with text", () => {
    const m = (id: string, authorKind: "user" | "agent", text: string) => ({ id, authorKind, author: null, text, createdAt: "2026-12-05T10:00:00.000Z" });
    const peek = { messages: [m("a", "agent", "Önce"), m("b", "agent", "Sonra"), m("c", "user", "Tamam")] } as HomeThreadPeek;
    expect(peekReply(peek)?.id).toBe("b");
    expect(peekReply(undefined)).toBeUndefined();
  });
});
