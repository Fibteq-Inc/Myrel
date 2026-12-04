import { describe, expect, it } from "vitest";
import {
  buildOutline,
  type FindableMessage,
  findMatches,
  foldText,
  mergeOutline,
  mergeSearch,
  type OutlineEntry,
  previewText,
  RAIL_DAYS,
  RAIL_MIN,
  railEntries,
  railFit,
  searchMessages,
} from "../src/find";

const msg = (seq: number, authorKind: string, body: string, extra: Partial<FindableMessage> = {}): FindableMessage => ({
  id: `m${seq}`,
  seq,
  authorKind,
  authorId: authorKind === "user" ? "u1" : "coordinator",
  body,
  createdAt: `2026-12-04T10:00:${String(seq).padStart(2, "0")}.000Z`,
  ...extra,
});

describe("foldText", () => {
  it("lowers case and treats Turkish i forms alike, keeping positions", () => {
    expect(foldText("İstanbul IŞIK ılık")).toBe("istanbul işik ilik");
    const text = "Ünİversite ẞ İİ";
    expect(foldText(text)).toHaveLength(text.length);
  });
});

describe("findMatches", () => {
  it("finds every occurrence regardless of case", () => {
    expect(findMatches("Runner runs the runner", "RUNNER")).toEqual([
      [0, 6],
      [16, 22],
    ]);
  });
  it("matches dotted and dotless i", () => {
    expect(findMatches("İŞİ bitir", "işi")).toEqual([[0, 3]]);
    expect(findMatches("Issue", "ıssue")).toEqual([[0, 5]]);
  });
  it("ignores searches shorter than two characters", () => {
    expect(findMatches("aaa", "a")).toEqual([]);
    expect(findMatches("aaa", "  a ")).toEqual([]);
  });
});

describe("previewText", () => {
  it("keeps one line without code blocks and marks", () => {
    expect(previewText("**Done.** See [the PR](https://x).\n\n```ts\ncode\n```\nnext", 100)).toBe("Done. See the PR. next");
    expect(previewText("a".repeat(20), 10)).toBe(`${"a".repeat(9)}…`);
  });
});

describe("buildOutline", () => {
  it("lists people's messages with the first readable reply, skipping picks and plan cards", () => {
    const entries = buildOutline([
      msg(1, "user", "first ask"),
      msg(2, "agent", "```plan\nPlan\n○ a\n```"),
      msg(3, "agent", "Here is the answer"),
      msg(4, "agent", "another"),
      msg(5, "user", "Option A", { pick: { messageId: "m3", card: 0 } }),
      msg(6, "user", "second ask"),
    ]);
    expect(entries.map((e) => [e.id, e.reply])).toEqual([
      ["m1", "Here is the answer"],
      ["m6", undefined],
    ]);
  });
});

describe("merging with the server", () => {
  const held = [msg(10, "user", "held ask runner"), msg(11, "agent", "ok")];
  it("outline: server entries plus held ones, held winning", () => {
    const server = {
      lastSeq: 10,
      entries: [
        { id: "m2", seq: 2, authorId: "u1", createdAt: "", text: "old", length: 3, reply: "r" },
        { id: "m10", seq: 10, authorId: "u1", createdAt: "", text: "stale", length: 5, reply: "server reply" },
      ],
    };
    expect(mergeOutline(held, server).map((e) => [e.id, e.text, e.reply])).toEqual([
      ["m2", "old", "r"],
      ["m10", "held ask runner", "ok"],
    ]);
  });
  it("search: server hits plus held ones, held messages judged by what is held", () => {
    const server = {
      lastSeq: 11,
      truncated: false,
      hits: [
        { id: "m2", seq: 2, count: 1 },
        { id: "m11", seq: 11, count: 1 },
      ],
    };
    expect(mergeSearch(held, "runner", server)).toEqual([
      { id: "m2", seq: 2, count: 1 },
      { id: "m10", seq: 10, count: 1 },
    ]);
    expect(searchMessages(held, "OK")).toEqual([{ id: "m11", seq: 11, count: 1 }]);
  });
});

describe("railEntries", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const day = 86_400_000;
  // One person's message every hour back from now, oldest first.
  const entries = (count: number, every = 3_600_000): OutlineEntry[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `e${i}`,
      seq: i + 1,
      authorId: "u1",
      createdAt: new Date(now - (count - 1 - i) * every).toISOString(),
      text: `ask ${i}`,
      length: 5,
    }));

  it("keeps the last days only", () => {
    const all = entries(60, day);
    const { entries: kept, older } = railEntries(all, now);
    expect(kept).toHaveLength(RAIL_DAYS + 1);
    expect(kept.at(-1)!.id).toBe("e59");
    expect(older).toBe(true);
  });
  it("keeps at least the newest RAIL_MIN of a quiet conversation", () => {
    const all = entries(RAIL_MIN + 5, 3 * day);
    const { entries: kept, older } = railEntries(all, now);
    expect(kept).toHaveLength(RAIL_MIN);
    expect(kept[0]!.id).toBe("e5");
    expect(older).toBe(true);
  });
  it("leaves a short conversation whole", () => {
    const all = entries(5, 90 * day);
    expect(railEntries(all, now)).toEqual({ entries: all, older: false });
  });
  it("keeps no more than fit, the newest", () => {
    // A busy month: thousands of messages within the last days.
    const all = entries(3000, 60_000);
    const fit = railFit(600);
    const { entries: kept, older } = railEntries(all, now, fit);
    expect(kept).toHaveLength(fit);
    expect(kept.at(-1)!.id).toBe("e2999");
    expect(older).toBe(true);
  });
});
