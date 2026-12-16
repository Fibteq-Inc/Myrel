import type { HomeCard, OpenCardRef, Project } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { cardsStillWaiting, chatCardAbove, contextParts, homeCardGroups, waitingCardsKey } from "../src/home-cards";

const card = (messageId: string, index: number, total: number, projectId = "p"): HomeCard =>
  ({
    projectId,
    projectName: projectId,
    threadId: null,
    threadTitle: null,
    messageId,
    card: index,
    total,
    context: "",
    decision: { question: `${messageId} ${index}`, options: [{ label: "a", consequence: "" }, { label: "b", consequence: "" }] },
    createdAt: "2026-12-04T10:00:00.000Z",
  }) as HomeCard;

describe("homeCardGroups", () => {
  it("puts a message's questions in one group, in their order, keeping the list's order", () => {
    const groups = homeCardGroups([card("m1", 2, 3), card("m2", 0, 1), card("m1", 1, 3)]);
    expect(groups.map((g) => [g.key, g.cards.map((c) => c.card), g.total])).toEqual([
      ["p:m1", [1, 2], 3],
      ["p:m2", [0], 1],
    ]);
  });

  it("keeps the same message id of two projects apart", () => {
    expect(homeCardGroups([card("m", 0, 1, "a"), card("m", 0, 1, "b")])).toHaveLength(2);
  });
});

describe("contextParts", () => {
  it("keeps commands as code and drops Markdown marks from prose", () => {
    expect(contextParts("Şunu **çalıştıracağım**, [bak](https://x.y):\n\n```sh\nrm -rf dist\n```\n\nSonra `build`.")).toEqual([
      { kind: "text", text: "Şunu çalıştıracağım, bak:" },
      { kind: "code", text: "rm -rf dist", more: false },
      { kind: "text", text: "Sonra build." },
    ]);
  });

  it("cuts long code and runs an unclosed fence to the end", () => {
    const parts = contextParts(`Komut:\n\`\`\`\n${Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n")}`);
    expect(parts[1]).toEqual({ kind: "code", text: Array.from({ length: 6 }, (_, i) => `line ${i}`).join("\n"), more: true });
  });

  it("keeps a link's text, drops images, and leaves broken brackets alone", () => {
    expect(contextParts("a [b [c](u) d ![i](x.png)e [f] g](h) [k](l")).toEqual([{ kind: "text", text: "a [b c d e [f] g](h) [k](l" }]);
  });

  it("stays fast on many unclosed brackets", () => {
    const started = performance.now();
    contextParts("![".repeat(50_000) + "[](".repeat(50_000));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("has nothing for empty text", () => {
    expect(contextParts("")).toEqual([]);
  });
});

describe("the waiting cards the project list names", () => {
  const project = (cards: OpenCardRef[] | undefined, waiting = 1, id = "p") => ({ id, activity: { working: 0, waiting, ...(cards && { cards }) } }) as Project;
  const ref = (messageId: string, card = 0, threadId: string | null = "t") => ({ threadId, messageId, card }) as OpenCardRef;

  it("changes its key when one of a thread's cards is answered, though the thread still waits", () => {
    const before = waitingCardsKey([project([ref("m1"), ref("m2")])]);
    const after = waitingCardsKey([project([ref("m2")])]);
    expect(before.waiting && after.waiting).toBe(true);
    expect(after.key).not.toBe(before.key);
    // One card in another's place.
    expect(waitingCardsKey([project([ref("m3")])]).key).not.toBe(after.key);
  });

  it("goes by the cards, not the waiting threads, unless the server names none", () => {
    expect(waitingCardsKey([project([], 3)])).toEqual({ waiting: false, key: "" });
    expect(waitingCardsKey([project([ref("m1", 0, null)], 0)]).waiting).toBe(true);
    expect(waitingCardsKey([project(undefined, 2)])).toEqual({ waiting: true, key: "p:2" });
  });

  it("drops a fetched card answered since, and ones of projects not shown", () => {
    const fetched = [card("m1", 0, 1), card("m2", 0, 2), card("m2", 1, 2), card("m9", 0, 1, "other")];
    expect(cardsStillWaiting(fetched, [project([ref("m2", 1)])])).toEqual([fetched[2]]);
    expect(cardsStillWaiting(fetched, [project(undefined)])).toEqual(fetched.slice(0, 3));
  });

  it("knows when a project chat's card is above the messages held", () => {
    const held = [{ id: "m5" }] as never;
    expect(chatCardAbove(project([ref("m1", 0, null)]), held)).toBe(true);
    expect(chatCardAbove(project([ref("m5", 0, null), ref("m1")]), held)).toBe(false);
    expect(chatCardAbove(undefined, held)).toBe(false);
  });
});
