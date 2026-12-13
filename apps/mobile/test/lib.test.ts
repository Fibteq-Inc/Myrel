import type { Message } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { appPage } from "../src/lib/app-page";
import { chosenOption, decisionState, parseDecision } from "../src/lib/decision";
import { base64Bytes, dataUrlBase64, displayName, fileKind } from "../src/lib/files";
import { foldedStart, surelyLong } from "../src/lib/fold";
import { formatDateTime, formatWeekday } from "../src/lib/format";
import { notificationNavigation, notificationPath } from "../src/lib/push-target";
import { unwrapHref, wrapHref } from "../src/lib/raw-href";
import { secureKey } from "../src/lib/secure-key";

describe("secureKey", () => {
  it("keeps allowed characters and escapes the rest without collisions", () => {
    expect(secureKey("altair.token-1")).toBe("altair.token-1");
    const a = secureKey("altair:token:https://a.example.com");
    expect(a).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(secureKey("a_b")).not.toBe(secureKey("a:b"));
    expect(secureKey("https://a.b")).not.toBe(secureKey("https___a.b"));
  });
});

describe("decisions", () => {
  const json = JSON.stringify({
    question: "Redirect old links?",
    options: [
      { label: "Redirect", consequence: "Old links keep working." },
      { label: "Close", consequence: "Old links fail." },
    ],
    recommended: 0,
  });

  it("parses a valid decision block and rejects malformed ones", () => {
    expect(parseDecision(json)?.options[1]?.label).toBe("Close");
    expect(parseDecision("{")).toBeNull();
    expect(parseDecision(JSON.stringify({ question: "Q", options: [{ label: "only one" }] }))).toBeNull();
    expect(parseDecision(JSON.stringify({ question: "Q", options: [{ label: "a" }, { label: "b" }] }))?.options[0]).toEqual({
      label: "a",
      consequence: "",
    });
  });

  it("matches an answer to its option and finds answers in order", () => {
    const d = parseDecision(json)!;
    expect(chosenOption(d, " redirect ")).toBe(0);
    expect(chosenOption(d, "something else")).toBe(-1);
    expect(chosenOption(d, undefined)).toBe(-1);

    const msg = (id: string, authorKind: Message["authorKind"], body: string, seq: number): Message => ({
      id,
      projectId: "proj_01J00000000000000000000000",
      threadId: null,
      authorKind,
      authorId: authorKind === "user" ? "u1" : "agent",
      body,
      seq,
      createdAt: new Date(seq * 1000).toISOString(),
    });
    const card = "```decision\n" + json + "\n```";
    const { answers } = decisionState([
      msg("a1", "agent", card, 1),
      msg("a2", "agent", card, 2),
      { ...msg("u1", "user", "Close", 3), pick: { messageId: "a2", card: 0 } },
      msg("a3", "agent", "no card", 4),
    ]);
    // Only the card that was tapped is answered.
    expect(answers.get("a1")).toEqual([undefined]);
    expect(answers.get("a2")).toEqual(["Close"]);
    expect(answers.has("a3")).toBe(false);
  });
});

describe("notificationPath", () => {
  it("opens the thread, else the project, and ignores anything else", () => {
    expect(notificationPath({ projectId: "proj_01ABC", threadId: "thr_01DEF" })).toBe("/projects/proj_01ABC/threads/thr_01DEF");
    expect(notificationPath({ projectId: "proj_01ABC", threadId: null })).toBe("/projects/proj_01ABC");
    expect(notificationPath({ projectId: "../evil" })).toBeNull();
    expect(notificationPath(null)).toBeNull();
  });
});

describe("notificationNavigation", () => {
  const thread = "/projects/proj_B/threads/thr_T";
  it("leaves another project before opening the thread", () => {
    expect(notificationNavigation("/projects/proj_A/threads/thr_X", thread)).toBe("switch");
    expect(notificationNavigation("/projects/proj_A", thread)).toBe("switch");
    expect(notificationNavigation("/projects/proj_A/settings", "/projects/proj_B")).toBe("switch");
  });
  it("pushes from the project list (cold start) or within the same project", () => {
    expect(notificationNavigation("/", thread)).toBe("push");
    expect(notificationNavigation("/settings", thread)).toBe("push");
    expect(notificationNavigation("/projects/proj_B", thread)).toBe("push");
    expect(notificationNavigation("/projects/proj_B/threads/thr_U", thread)).toBe("push");
  });
  it("does nothing when the thread is already open", () => {
    expect(notificationNavigation(thread, thread)).toBe("none");
  });
});

describe("raw hrefs", () => {
  it("survive react-native-marked's rewrite of links without a scheme", () => {
    for (const href of ["#thr_01M5KPJTCFFJ9NBF9VG26M2Y6F", "notes/rapor.md", "/abs/x.ts", "https://x.io"]) {
      expect(wrapHref(href)).toMatch(/^[a-z]+:/i);
      expect(unwrapHref(wrapHref(href))).toBe(href);
    }
    expect(unwrapHref("https://x.io")).toBe("https://x.io");
  });
});

describe("surelyLong", () => {
  it("folds up front only text far past the limit", () => {
    expect(surelyLong("short note", 10)).toBe(false);
    expect(surelyLong("line\n".repeat(15), 10)).toBe(false);
    expect(surelyLong("line\n".repeat(25), 10)).toBe(true);
    expect(surelyLong("a".repeat(45 * 21), 10)).toBe(true);
  });

  it("keeps a folded message's start, itself surely long, with an open code block closed", () => {
    expect(foldedStart("short note", 10)).toBe("short note");
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    const start = foldedStart(lines.join("\n"), 10);
    expect(start).toBe(lines.slice(0, 21).join("\n"));
    expect(surelyLong(start, 10)).toBe(true);
    const code = ["intro", "```ts", ...lines, "```", "after"].join("\n");
    expect(foldedStart(code, 10)).toBe(["intro", "```ts", ...lines.slice(0, 19), "```"].join("\n"));
  });
});

describe("files", () => {
  it("drops the upload stamp from names", () => {
    expect(displayName("uploads/mvkokmoc16c9-image.png")).toBe("image.png");
    expect(displayName("reports/mvk-summary.md")).toBe("mvk-summary.md");
  });

  it("goes by the extension, falling back to the content type", () => {
    expect(fileKind("uploads/x-photo.png", "image/png")).toBe("image");
    expect(fileKind("uploads/x-photo.JPEG", "")).toBe("image");
    expect(fileKind("shots/screen.png", "application/x-www-form-urlencoded")).toBe("image");
    expect(fileKind("notes.md", "application/octet-stream")).toBe("markdown");
    expect(fileKind("docs/README.MARKDOWN", "text/plain")).toBe("markdown");
    expect(fileKind("notes", "text/markdown")).toBe("markdown");
    expect(fileKind("notes.txt", "text/plain")).toBe("text");
    expect(fileKind("src/app.tsx", "")).toBe("text");
    expect(fileKind("data", "application/json")).toBe("text");
    expect(fileKind("db/0001_init.sql", "application/octet-stream")).toBe("text");
    expect(fileKind("fix.patch", "")).toBe("text");
    expect(fileKind("report.pdf", "application/pdf")).toBe("pdf");
  });

  it("turns base64 into bytes", () => {
    expect([...base64Bytes("UEsFBg==")]).toEqual([0x50, 0x4b, 0x05, 0x06]);
  });

  it("takes the payload of a data URL", () => {
    expect(dataUrlBase64("data:image/png;base64,iVBORw0K")).toBe("iVBORw0K");
    expect(dataUrlBase64("nonsense")).toBe("");
  });
});

describe("appPage", () => {
  it("marks a server page ?app, keeping its own query and fragment", () => {
    expect(appPage("https://myrel.test/devices")).toBe("https://myrel.test/devices?app");
    expect(appPage("https://myrel.test/settings/projects/p1?tab=github")).toBe("https://myrel.test/settings/projects/p1?tab=github&app");
    expect(appPage("https://myrel.test/privacy/#en")).toBe("https://myrel.test/privacy/?app#en");
  });
});

describe("formatWeekday and formatDateTime", () => {
  it("names weekdays from 0 = Sunday, with 7 as Sunday too", () => {
    expect(formatWeekday(0, "en")).toBe("Sunday");
    expect(formatWeekday(1, "en")).toBe("Monday");
    expect(formatWeekday(7, "en")).toBe("Sunday");
    expect(formatWeekday(1, "tr")).toBe("Pazartesi");
  });

  it("writes a local date and time on the 24-hour clock", () => {
    const text = formatDateTime(new Date(2026, 9, 19, 9, 5).toISOString(), "en");
    expect(text).toContain("Oct 19");
    expect(text).toContain("09:05");
  });
});
