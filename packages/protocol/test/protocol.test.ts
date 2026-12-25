import { describe, expect, it } from "vitest";
import {
  ClientEvent,
  decisionIndex,
  decisionPicks,
  decisionsIn,
  decisionState,
  openCards,
  waitingMessages,
  withoutDecisions,
  CreateConnectorInput,
  CreateRoutineInput,
  CronExpression,
  createId,
  formatConnectorSuggestion,
  formatDecision,
  Message,
  nextCronRun,
  parseCron,
  parseDecision,
  Project,
  routineFinished,
  ServerEvent,
} from "../src";

const message = {
  id: createId("message"),
  projectId: createId("project"),
  threadId: null,
  authorKind: "user",
  authorId: "user_1",
  body: "hello",
  seq: 1,
  createdAt: new Date().toISOString(),
} as const;

describe("ids", () => {
  it("prefixes ULIDs by kind", () => {
    expect(createId("message")).toMatch(/^cmsg_[0-9A-Z]{26}$/);
    expect(createId("project")).toMatch(/^proj_/);
  });
});

describe("Message", () => {
  it("accepts a valid message", () => {
    expect(Message.parse(message)).toEqual(message);
  });

  it("rejects wrong id prefix, bad author kind and non-positive seq", () => {
    expect(Message.safeParse({ ...message, id: createId("thread") }).success).toBe(false);
    expect(Message.safeParse({ ...message, authorKind: "bot" }).success).toBe(false);
    expect(Message.safeParse({ ...message, seq: 0 }).success).toBe(false);
  });
});

describe("Project", () => {
  it("requires a role", () => {
    const p = { id: createId("project"), name: "Myrel", createdAt: new Date().toISOString() };
    expect(Project.safeParse(p).success).toBe(false);
    expect(Project.safeParse({ ...p, role: "owner" }).success).toBe(true);
  });
});

describe("ClientEvent", () => {
  it("defaults threadId to null and trims body", () => {
    expect(ClientEvent.parse({ type: "message.send", body: "  hi " })).toEqual({
      type: "message.send",
      threadId: null,
      attachments: [],
      body: "hi",
    });
  });

  it("rejects empty messages and negative sync cursors", () => {
    expect(ClientEvent.safeParse({ type: "message.send", body: "   " }).success).toBe(false);
    expect(ClientEvent.safeParse({ type: "sync", afterSeq: -1 }).success).toBe(false);
    expect(ClientEvent.safeParse({ type: "nope" }).success).toBe(false);
  });

  it("accepts a message that only carries attachments, with safe paths", () => {
    const ok = { type: "message.send", body: "", attachments: ["uploads/abc-report.pdf"] };
    expect(ClientEvent.safeParse(ok).success).toBe(true);
    expect(ClientEvent.safeParse({ ...ok, attachments: ["../secret"] }).success).toBe(false);
    expect(ClientEvent.safeParse({ ...ok, attachments: ["/abs/path"] }).success).toBe(false);
  });
});

describe("ServerEvent", () => {
  it("parses message.created and sync.result", () => {
    expect(ServerEvent.parse({ type: "message.created", message }).type).toBe("message.created");
    const sync = ServerEvent.parse({ type: "sync.result", messages: [message], hasMore: false });
    // Older servers send no threads or reactions.
    expect(sync).toMatchObject({ type: "sync.result", threads: [], reactions: [] });
  });

  it("parses thread updates and agent activity", () => {
    const now = new Date().toISOString();
    const thread = {
      id: createId("thread"),
      projectId: message.projectId,
      rootMessageId: message.id,
      title: "Research",
      status: "working",
      statusText: null,
      resolved: false,
      label: null,
      createdAt: now,
      updatedAt: now,
    };
    expect(ServerEvent.parse({ type: "thread.updated", thread }).type).toBe("thread.updated");
    expect(ServerEvent.safeParse({ type: "thread.updated", thread: { ...thread, status: "sleeping" } }).success).toBe(false);
    expect(ServerEvent.parse({ type: "agent.activity", threadId: null, active: true }).type).toBe("agent.activity");
  });
});

describe("ServerInfo", () => {
  it("accepts a Myrel server and rejects other apps", async () => {
    const { API_VERSION, ServerInfo } = await import("../src/server");
    const info = { app: "myrel", apiVersion: API_VERSION, name: "Myrel", auth: { emailPassword: true } };
    // Servers that predate the sign-up switch always allowed sign-up, none sold plans, verified email or asked for a captcha.
    expect(ServerInfo.parse(info)).toEqual({ ...info, auth: { emailPassword: true, signUp: true, emailVerification: false, captcha: null, passwordReset: false, twoFactor: false, passkey: false }, billing: false, legal: null });
    expect(ServerInfo.safeParse({ ...info, app: "other" }).success).toBe(false);
  });
});

describe("decision blocks", () => {
  it("round-trips through a fenced block", () => {
    const block = formatDecision({
      question: "Which currency?",
      options: [{ label: "TRY", consequence: "Local buyers" }, { label: "USD" }],
      recommended: 0,
    });
    expect(block.startsWith("```decision\n")).toBe(true);
    const json = block.slice("```decision\n".length, -"\n```".length);
    expect(parseDecision(json)).toEqual({
      question: "Which currency?",
      options: [
        { label: "TRY", consequence: "Local buyers" },
        { label: "USD", consequence: "" },
      ],
      recommended: 0,
    });
  });

  it("rejects malformed blocks", () => {
    expect(parseDecision("not json")).toBeNull();
    expect(parseDecision(JSON.stringify({ question: "Q", options: [{ label: "only one" }] }))).toBeNull();
  });
});

describe("cron", () => {
  const at = (iso: string) => new Date(iso);

  it("finds the next weekday morning in a time zone", () => {
    // Friday 2026-10-16 10:00 in Istanbul (UTC+3) → Monday 09:00 local = 06:00 UTC.
    expect(nextCronRun("0 9 * * 1-5", "Europe/Istanbul", at("2026-10-16T07:00:00Z"))?.toISOString()).toBe(
      "2026-10-19T06:00:00.000Z",
    );
  });

  it("handles steps, lists and either-day matching", () => {
    expect(nextCronRun("*/15 * * * *", "UTC", at("2026-10-19T12:07:30Z"))?.toISOString()).toBe(
      "2026-10-19T12:15:00.000Z",
    );
    expect(nextCronRun("30 8 1,15 * *", "UTC", at("2026-10-19T00:00:00Z"))?.toISOString()).toBe(
      "2026-11-01T08:30:00.000Z",
    );
    // Day 1 of the month OR a Sunday: Sunday 2026-10-25 comes first.
    expect(nextCronRun("0 0 1 * 0", "UTC", at("2026-10-19T00:00:00Z"))?.toISOString()).toBe(
      "2026-10-25T00:00:00.000Z",
    );
    expect(nextCronRun("0 0 29 2 *", "UTC", at("2026-10-19T00:00:00Z"))?.toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
  });

  it("follows daylight saving time", () => {
    // New York leaves DST on 2026-11-01: 09:00 local is 13:00 UTC before, 14:00 UTC after.
    expect(nextCronRun("0 9 * * *", "America/New_York", at("2026-10-31T14:00:00Z"))?.toISOString()).toBe(
      "2026-11-01T14:00:00.000Z",
    );
  });

  it("rejects invalid expressions", () => {
    expect(() => parseCron("61 * * * *")).toThrow();
    expect(() => parseCron("* * *")).toThrow();
    expect(CronExpression.safeParse("0 9 * * 1-5").success).toBe(true);
    expect(CronExpression.safeParse("every day").success).toBe(false);
  });
});

describe("Routine inputs", () => {
  it("defaults the target to the coordinator and the time zone to UTC", () => {
    const input = CreateRoutineInput.parse({ name: "Digest", prompt: "Summarize", schedule: { kind: "cron", cron: "0 9 * * *" } });
    expect(input.target).toEqual({ kind: "coordinator" });
    expect(input.schedule).toEqual({ kind: "cron", cron: "0 9 * * *", timezone: "UTC" });
    expect(CreateRoutineInput.safeParse({ ...input, schedule: { kind: "cron", cron: "0 9 * * *", timezone: "Mars/Base" } }).success).toBe(false);
  });
});

describe("routineFinished", () => {
  const once = { schedule: { kind: "once" as const, at: "2026-01-01T09:00:00.000Z" } };
  const cron = { schedule: { kind: "cron" as const, cron: "0 9 * * *", timezone: "UTC" } };
  it("is true only for an unpaused one-off with no next run", () => {
    expect(routineFinished({ ...once, paused: false, nextRunAt: null })).toBe(true);
    expect(routineFinished({ ...once, paused: false, nextRunAt: "2026-01-01T09:00:00.000Z" })).toBe(false);
    expect(routineFinished({ ...once, paused: true, nextRunAt: null })).toBe(false);
    expect(routineFinished({ ...cron, paused: false, nextRunAt: null })).toBe(false);
    expect(routineFinished({ ...cron, paused: false, nextRunAt: "2026-01-02T09:00:00.000Z" })).toBe(false);
  });
});

describe("connector suggestion cards", () => {
  it("round-trips through a message body and rejects anything else", async () => {
    const { formatConnectorSuggestion, parseConnectorSuggestion } = await import("../src/connector-suggestion");
    const body = formatConnectorSuggestion({
      id: "sug_1",
      reason: "DNS kaydını eklemek için",
      offers: [{ id: "com.cloudflare.mcp/mcp", name: "Cloudflare", url: "https://mcp.cloudflare.com/mcp", auth: "oauth" }],
    });
    expect(parseConnectorSuggestion(body)).toMatchObject({ state: "open", offers: [{ name: "Cloudflare", headerHint: null, featured: false }] });
    expect(parseConnectorSuggestion("```connectors\n{}\n```")).toBeNull();
    expect(parseConnectorSuggestion(`Look:\n${body}`)).toBeNull();
  });
});

describe("decision picks", () => {
  const card = formatDecision({ question: "Run it?", options: [{ label: "Çalıştır" }, { label: "Çalıştırma" }] });
  it("leaves out a person's message that only picks an option on the card above it", () => {
    const messages = [
      { id: "a", authorKind: "agent", body: `Waiting.\n\n${card}` },
      { id: "b", authorKind: "user", body: " çalıştır " },
      { id: "c", authorKind: "user", body: "Çalıştırma" },
      { id: "d", authorKind: "agent", body: card },
      { id: "e", authorKind: "user", body: "Not now, explain first" },
      { id: "f", authorKind: "agent", body: card },
      { id: "g", authorKind: "user", body: "Çalıştır", attachments: [{}] },
    ];
    expect([...decisionPicks(messages)]).toEqual(["b"]);
    expect(decisionsIn(`${card}\n\n${card}`)).toHaveLength(2);
  });
});

describe("decision answers", () => {
  const ask = (question: string, labels: string[]) => formatDecision({ question, options: labels.map((label) => ({ label })) });
  const color = ask("Color?", ["Blue", "Red"]);
  const size = ask("Size?", ["Small", "Large"]);
  const ship = ask("Ship it?", ["Yes", "No"]);
  const cards = [
    { id: "msg_1", authorKind: "agent", body: color },
    { id: "msg_2", authorKind: "agent", body: size },
    { id: "msg_3", authorKind: "agent", body: ship },
  ];

  it("gives a tap on one of several cards to that card alone", () => {
    const { answers, picks } = decisionState([...cards, { id: "u1", authorKind: "user", body: "Large", pick: { messageId: "msg_2", card: 0 } }]);
    expect(answers.get("msg_1")).toEqual([undefined]);
    expect(answers.get("msg_2")).toEqual(["Large"]);
    expect(answers.get("msg_3")).toEqual([undefined]);
    expect([...picks]).toEqual(["u1"]);
  });

  it("answers each card in turn, and a second tap on an answered card changes nothing", () => {
    const { answers, picks } = decisionState([
      ...cards,
      { id: "u1", authorKind: "user", body: "No", pick: { messageId: "msg_3", card: 0 } },
      { id: "u2", authorKind: "user", body: "Blue", pick: { messageId: "msg_1", card: 0 } },
      { id: "u3", authorKind: "user", body: "Yes", pick: { messageId: "msg_3", card: 0 } },
    ]);
    expect([answers.get("msg_1"), answers.get("msg_2"), answers.get("msg_3")]).toEqual([["Blue"], [undefined], ["No"]]);
    expect([...picks]).toEqual(["u1", "u2", "u3"]);
  });

  it("matches a tap from a client without picks to the oldest open card with that option", () => {
    const yesNo = ask("Deploy?", ["Yes", "No"]);
    const { answers, picks } = decisionState([
      ...cards,
      { id: "msg_4", authorKind: "agent", body: yesNo },
      { id: "u1", authorKind: "user", body: "red" },
      { id: "u2", authorKind: "user", body: "Yes" },
    ]);
    expect([answers.get("msg_1"), answers.get("msg_2"), answers.get("msg_3"), answers.get("msg_4")]).toEqual([
      ["red"],
      [undefined],
      ["Yes"],
      [undefined],
    ]);
    expect([...picks]).toEqual(["u1", "u2"]);
  });

  it("closes the open cards on a message of the person's own, naming it as the answer only for a single card", () => {
    const several = decisionState([...cards, { id: "u1", authorKind: "user", body: "Let's talk first" }]);
    expect([several.answers.get("msg_1"), several.answers.get("msg_3")]).toEqual([[null], [null]]);
    expect(several.picks.size).toBe(0);
    const single = decisionState([cards[0]!, { id: "u1", authorKind: "user", body: "Green" }, cards[1]!]);
    expect([single.answers.get("msg_1"), single.answers.get("msg_2")]).toEqual([["Green"], [undefined]]);
  });

  it("keeps the cards of one message apart, and finds which block a card is", () => {
    const body = `Two questions.\n\n${color}\n\n${size}`;
    const { answers } = decisionState([
      { id: "msg_1", authorKind: "agent", body },
      { id: "u1", authorKind: "user", body: "Small", pick: { messageId: "msg_1", card: 1 } },
    ]);
    expect(answers.get("msg_1")).toEqual([undefined, "Small"]);
    expect(decisionIndex(body, decisionsIn(size)[0]!)).toBe(1);
    expect(decisionIndex(body, decisionsIn(ship)[0]!)).toBe(-1);
    // The text around them, for clients that draw questions asked together as one card.
    expect(withoutDecisions(body)).toBe("Two questions.");
    expect(withoutDecisions(`${color}\n\n${size}`)).toBe("");
    expect(withoutDecisions("```decision\nnot json\n```")).toBe("```decision\nnot json\n```");
  });

  it("lets a later tap or the person's own words change the answer to an agent's question", () => {
    const asked = formatDecision({ question: "Color?", options: [{ label: "Blue" }, { label: "Red" }], fromAgent: true });
    const { answers, picks } = decisionState([
      { id: "msg_1", authorKind: "agent", body: asked },
      cards[2]!,
      { id: "u1", authorKind: "user", body: "Blue", pick: { messageId: "msg_1", card: 0 } },
      { id: "u2", authorKind: "user", body: "Red", pick: { messageId: "msg_1", card: 0 } },
      { id: "u3", authorKind: "user", body: "Green, like the logo", pick: { messageId: "msg_1", card: 0 } },
    ]);
    expect(answers.get("msg_1")).toEqual(["Green, like the logo"]);
    // The other card stays open, and every tap shows on the card rather than as a bubble.
    expect(answers.get("msg_3")).toEqual([undefined]);
    expect(openCards(answers)).toEqual([{ messageId: "msg_3", card: 0 }]);
    expect([...picks]).toEqual(["u1", "u2", "u3"]);
  });

  it("lists the messages whose cards still wait for people, connector cards among them", () => {
    const connectors = (state: "open" | "connected") =>
      formatConnectorSuggestion({ id: "sug_1", reason: "Linear", offers: [{ id: "o1", name: "Linear", url: "https://mcp.linear.app/mcp", auth: "oauth" }], state });
    const messages = [
      ...cards,
      { id: "msg_4", authorKind: "agent", threadId: "thr_1", body: connectors("open") },
      { id: "msg_5", authorKind: "agent", threadId: "thr_1", body: connectors("connected") },
      { id: "u1", authorKind: "user", body: "Large", pick: { messageId: "msg_2", card: 0 } },
    ];
    expect(waitingMessages(messages, decisionState(messages).answers)).toEqual(["msg_1", "msg_3", "msg_4"]);
  });

  it("shows a tap whose card is not loaded as a bubble", () => {
    const { picks } = decisionState([{ id: "u1", authorKind: "user", body: "Blue", pick: { messageId: "msg_9", card: 0 } }]);
    expect(picks.size).toBe(0);
  });
});

describe("connector inputs", () => {
  const http = (headers: Record<string, string>) => CreateConnectorInput.safeParse({ transport: "http", name: "PlayFlow", url: "https://mcp.example.com/mcp", headers });

  it("takes header names like api-key and says which name is wrong", () => {
    expect(http({ "api-key": "abc", "x-api-key": "abc", Authorization: "Bearer abc" }).success).toBe(true);
    const bad = http({ "api-key: abc": "" });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.message).toBe(
      'Header name "api-key: abc" is not valid: use only letters, digits, - and _, with no spaces or ":". Put the value in its own field.',
    );
    const env = CreateConnectorInput.safeParse({ transport: "stdio", name: "x", command: "npx", env: { "api-key": "abc" } });
    expect(env.error!.issues[0]!.message).toMatch(/^Variable name "api-key" is not valid/);
  });
});

describe("suggested thread cards", () => {
  it("round-trips through a message body, reads as text and rejects anything else", async () => {
    const { formatThreadSuggestions, parseThreadSuggestions, threadSuggestionsText } = await import("../src/thread-suggestions");
    const body = formatThreadSuggestions({ intro: "Sırada ne var?", threads: [{ title: "Rapor", brief: "Raporu yaz.\n```\nkod\n```" }, { title: "Test", brief: "Testleri düzelt." }] });
    expect(parseThreadSuggestions(body)).toMatchObject({ state: "open", threads: [{ title: "Rapor", brief: "Raporu yaz.\n```\nkod\n```" }, { title: "Test" }] });
    expect(threadSuggestionsText(body)).toBe("Sırada ne var?\n1. Rapor\n2. Test");
    expect(parseThreadSuggestions(`Look:\n${body}`)).toBeNull();
    expect(threadSuggestionsText("Merhaba")).toBeNull();
  });
});
