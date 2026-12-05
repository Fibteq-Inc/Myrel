import type { HomeMessage, Project } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { awaitingHomeAnswer, caretAfterEdit, homeActivity, homePlace, matchProjects, mergeHomePage, prependHomePage, typedTag, withoutTag } from "../src/home";

const project = (name: string, extra: Partial<Project> = {}): Project => ({ id: `prj_${name}`, name, role: "owner", createdAt: "2026-12-01T10:00:00.000Z", ...extra });
const at = (min: number) => new Date(Date.parse("2026-12-04T12:00:00.000Z") + min * 60_000).toISOString();
const msg = (id: string, createdAt: string, extra: Partial<HomeMessage> = {}): HomeMessage => ({ id, authorKind: "user", body: id, createdAt, ...extra });
const place = { projectId: "prj_a", projectName: "A", threadId: null, threadTitle: null };

describe("awaitingHomeAnswer", () => {
  const now = Date.parse(at(1));
  it("waits after a tagged message until its project answers", () => {
    const tagged = msg("m1", at(0), { mention: place });
    expect(awaitingHomeAnswer([tagged], now)).toBe(true);
    // An answer from another place does not count.
    const other = msg("r0", at(0), { authorKind: "agent", relay: { ...place, projectId: "prj_b", projectName: "B", messageId: "x" } });
    expect(awaitingHomeAnswer([tagged, other], now)).toBe(true);
    const answer = msg("r1", at(1), { authorKind: "agent", relay: { ...place, messageId: "x" } });
    expect(awaitingHomeAnswer([tagged, answer], now)).toBe(false);
  });
  it("stops waiting after a while, and without a tagged message", () => {
    expect(awaitingHomeAnswer([msg("m1", at(0), { mention: place })], Date.parse(at(11)))).toBe(false);
    expect(awaitingHomeAnswer([msg("m1", at(0))], now)).toBe(false);
  });
});

describe("typedTag", () => {
  it("finds an @ at the start or after a space, up to the caret", () => {
    expect(typedTag("@Myr", 4)).toEqual({ start: 0, query: "Myr" });
    expect(typedTag("bak @ba", 7)).toEqual({ start: 4, query: "ba" });
    expect(typedTag("@", 1)).toEqual({ start: 0, query: "" });
  });
  it("ignores mail addresses, finished lines and text after the caret", () => {
    expect(typedTag("ali@ornek.com", 13)).toBeNull();
    expect(typedTag("@a\nb", 4)).toBeNull();
    expect(typedTag("selam @a", 5)).toBeNull();
  });
  it("takes the typed tag out", () => {
    expect(withoutTag("bak @Myr ", { start: 4, query: "Myr" })).toBe("bak  ");
  });
});

describe("matchProjects", () => {
  it("puts names starting with the query first, then shorter names", () => {
    const names = matchProjects([project("Myrel Mobil"), project("Fibteq Web"), project("Eski Myrel"), project("Myrel")], "myr").map((p) => p.name);
    expect(names).toEqual(["Myrel", "Myrel Mobil", "Eski Myrel"]);
  });
});

describe("home labels", () => {
  it("names a thread under its project", () => {
    expect(homePlace({ projectName: "Myrel", threadTitle: "Ödeme" })).toBe("Myrel › Ödeme");
    expect(homePlace({ projectName: "Myrel", threadTitle: null })).toBe("Myrel");
  });
  it("counts live work, waiting cards and replied threads", () => {
    const live = (state: "working" | "waiting" | "replied") => ({ id: "thr_x", title: "x", state, needs: null, cards: 0, step: null, progress: null, updatedAt: at(0) });
    expect(
      homeActivity([
        project("a", { live: [live("working"), live("waiting")], replied: [live("replied")], activity: { working: 2, waiting: 1 } }),
        project("b", { activity: { working: 1, waiting: 0 }, replied: [live("replied"), live("replied")] }),
      ]),
    ).toEqual({ working: 2, waiting: 1, replied: 3 });
  });
});

describe("caretAfterEdit", () => {
  it("puts the caret right after what was typed or pasted", () => {
    expect(caretAfterEdit("", "@")).toBe(1);
    expect(caretAfterEdit("bak  dedim", "bak @M dedim")).toBe(6);
    expect(caretAfterEdit("aa", "aaa")).toBe(3);
    expect(caretAfterEdit("selam", "sel")).toBe(3);
  });
});

describe("mergeHomePage", () => {
  const m = (id: string, body = id) => msg(id, at(0), { body });
  it("keeps messages that slid out of the newest page, and older pages loaded above", () => {
    const held = prependHomePage([m("c"), m("d"), m("e")], [m("a"), m("b"), m("c")]);
    expect(held.map((x) => x.id)).toEqual(["a", "b", "c", "d", "e"]);
    // Two new messages pushed c and d out of the newest page; they stay.
    const next = mergeHomePage(held, [m("e"), m("f"), m("g")]);
    expect(next.map((x) => x.id)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  });
  it("replaces changed messages and keeps the objects of unchanged ones", () => {
    const held = [m("a"), m("b")];
    const same = mergeHomePage(held, [m("a"), m("b")]);
    expect(same).toBe(held);
    const changed = mergeHomePage(held, [m("a"), m("b", "edited")]);
    expect(changed[0]).toBe(held[0]);
    expect(changed[1]!.body).toBe("edited");
  });
});
