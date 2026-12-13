import type { Message, Thread } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { type CoordinatorHost, coordinatorPrompt, coordinatorTools, OBSERVING_REFUSAL, promptSections, type ThreadCandidate } from "../src/agents/coordinator";
import { listedSince } from "../src/agents/project-agent";
import { overlap, stems, ThreadIndex } from "../src/agents/thread-search";

const thread = (id: string, title: string, over: Partial<Thread> = {}) =>
  ({ id, title, status: "idle", rootMessageId: `cmsg_${id}`, resolved: true, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z", ...over }) as unknown as Thread;

const base = {
  projectName: "P",
  names: { u1: "İsmail" },
  chat: [] as Message[],
  routines: [],
  inbox: [],
  knowledge: { instructions: "", memoryIndex: "", memory: [], files: [], moreFiles: 0 },
  now: new Date("2026-12-13T10:00:00Z"),
  defaultTimezone: "UTC",
};

describe("the coordinator's thread lists", () => {
  it("lists finished threads in the order they finished before the chat, and open ones after it", () => {
    const prompt = coordinatorPrompt({
      ...base,
      chat: [{ id: "cmsg_A", threadId: null, authorKind: "user", authorId: "u1", body: "hello", createdAt: "2026-12-13T09:00:00.000Z", seq: 1 } as Message],
      threads: [
        thread("thr_LATE", "Finished second", { createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z" }),
        thread("thr_EARLY", "Finished first", { createdAt: "2026-11-05T00:00:00.000Z", updatedAt: "2026-12-11T00:00:00.000Z" }),
        thread("thr_OPEN", "Still going", { resolved: false, status: "working", statusText: "Step 2 of 3" }),
      ],
    });
    const finished = prompt.indexOf("## Finished threads");
    const chat = prompt.indexOf("## Project chat");
    const open = prompt.indexOf("## Open threads");
    expect(finished).toBeGreaterThan(0);
    expect(chat).toBeGreaterThan(finished);
    expect(open).toBeGreaterThan(chat);
    expect(prompt.indexOf('"Finished first"')).toBeLessThan(prompt.indexOf('"Finished second"'));
    expect(prompt.slice(open)).toContain('"Still going"');
    expect(prompt.slice(open)).toContain("Step 2 of 3");
    expect(prompt.slice(finished, chat)).not.toContain("Still going");
  });

  it("keeps the prompt's start the same when an open thread's status changes", () => {
    const input = { ...base, threads: [thread("thr_D", "Done"), thread("thr_O", "Open", { resolved: false, status: "working" as const })] };
    const a = coordinatorPrompt(input);
    const b = coordinatorPrompt({ ...input, threads: [thread("thr_D", "Done"), thread("thr_O", "Open", { resolved: false, status: "review_ready" as const })] });
    const chat = a.indexOf("## Project chat");
    expect(b.slice(0, chat)).toBe(a.slice(0, chat));
  });

  it("leaves finished threads older than the cut out of the list and says how many", () => {
    const prompt = coordinatorPrompt({
      ...base,
      threads: [thread("thr_OLD", "Old work", { updatedAt: "2026-10-02T00:00:00.000Z" }), thread("thr_NEW", "New work")],
      listedSince: "2026-11-29T00:00:00.000Z",
    });
    expect(prompt).toContain("## Finished threads since 2026-11-29, in the order they finished (1 finished earlier are left out: search_threads");
    expect(prompt).not.toContain("Old work");
    expect(prompt).toContain("New work");
  });

  it("moves the cut once a day", () => {
    expect(listedSince(new Date("2026-12-13T00:00:01Z"))).toBe("2026-11-29T00:00:00.000Z");
    expect(listedSince(new Date("2026-12-13T23:59:59Z"))).toBe("2026-11-29T00:00:00.000Z");
  });

  it("shows earlier threads that may match a new message near the end", () => {
    const old = thread("thr_CALC", "Calculator");
    const prompt = coordinatorPrompt({
      ...base,
      threads: [old],
      inbox: [{ kind: "message", messageId: "cmsg_N" }],
      candidates: { cmsg_N: [{ thread: old, ask: "Build a calculator with big buttons" }] },
    });
    const section = prompt.indexOf("## Earlier threads that may match the new messages");
    expect(section).toBeGreaterThan(prompt.indexOf("## Open threads"));
    expect(prompt.slice(section)).toContain("- For [cmsg_N]:");
    expect(prompt.slice(section)).toContain('[thr_CALC] "Calculator"');
    expect(prompt.slice(section)).toContain("asked: Build a calculator with big buttons");
  });
});

describe("notes already relayed", () => {
  const long = `Routines are done. ${"More detail. ".repeat(40)}`;
  const threads = [thread("thr_A", "Routines", { resolved: false }), thread("thr_B", "Guide", { resolved: false }), thread("thr_C", "Other", { resolved: false })];
  const relays = [{ fromThreadId: "thr_A", toThreadId: "thr_B", note: long, createdAt: "2026-12-13T09:00:00.000Z" }];

  it("shows only the start of notes between threads the turn is not about", () => {
    const prompt = coordinatorPrompt({ ...base, threads, relays, inbox: [{ kind: "thread", threadId: "thr_C", messageId: "cmsg_X" }] });
    const line = prompt.split("\n").find((l) => l.includes('"Routines" → "Guide"'))!;
    expect(line.length).toBeLessThan(260);
    expect(line).toMatch(/…$/);
  });

  it("shows the whole note when the turn is about one of its threads", () => {
    const prompt = coordinatorPrompt({ ...base, threads, relays, inbox: [{ kind: "thread", threadId: "thr_B", messageId: "cmsg_X" }] });
    expect(prompt).toContain(long);
  });
});

describe("finding earlier threads", () => {
  const index = new ThreadIndex([
    { id: "thr_01AAAAAAAAAAAAAAAAAAAAAAAA", title: "Koordinatör promptunu kısaltma", text: "Uzun projelerde koordinatörün promptu büyüyor" },
    { id: "thr_01BBBBBBBBBBBBBBBBBBBBBBBB", title: "Anasayfa kartları", text: "Anasayfadaki kartların yerleşimi" },
    { id: "thr_01CCCCCCCCCCCCCCCCCCCCCCCC", title: "Calculator", text: "Build a calculator with big buttons" },
  ]);

  it("meets Turkish suffixes and English plurals", () => {
    expect(index.search("koordinatörün promptları")[0]?.id).toBe("thr_01AAAAAAAAAAAAAAAAAAAAAAAA");
    expect(index.search("calculator button")[0]?.id).toBe("thr_01CCCCCCCCCCCCCCCCCCCCCCCC");
  });

  it("finds a thread by its id", () => {
    expect(index.search("see [Calc](#thr_01CCCCCCCCCCCCCCCCCCCCCCCC) again", { minShared: 3 })).toEqual([{ id: "thr_01CCCCCCCCCCCCCCCCCCCCCCCC", score: 1 }]);
  });

  it("needs enough shared words, and only looks among the threads it is given", () => {
    expect(index.search("anasayfa", { minShared: 2 })).toEqual([]);
    expect(index.search("anasayfa kartları", { minShared: 2 })[0]?.id).toBe("thr_01BBBBBBBBBBBBBBBBBBBBBBBB");
    expect(index.search("anasayfa kartları", { among: new Set(["thr_01CCCCCCCCCCCCCCCCCCCCCCCC"]) })).toEqual([]);
  });

  it("drops filler words", () => {
    expect([...stems("Bunu lütfen şimdi yapalım, please and thanks")]).toEqual(["thanks"]);
  });

  it("tells the same note from another one", () => {
    expect(overlap("Routines is finished; write its section now.", "Routines finished, write its section now")).toBeGreaterThanOrEqual(0.8);
    expect(overlap("Routines is finished; write its section now.", "The guide needs a screenshot of the settings page.")).toBeLessThan(0.8);
  });
});

describe("start_thread and earlier work", () => {
  const earlier: ThreadCandidate = { thread: thread("thr_CALC", "Calculator"), ask: "Build a calculator" };
  const host = (similar: ThreadCandidate[], opts: Parameters<typeof coordinatorTools>[2] = {}) => {
    const started: string[] = [];
    const h = {
      getMessage: (id: string) => ({ id, threadId: null, authorKind: "user", authorId: "u1", body: "calculator again", createdAt: "", seq: 1 }) as Message,
      threadForRoot: () => null,
      findDuplicate: () => null,
      similarEarlier: () => similar,
      searchThreads: () => similar,
      checkGoalThread: () => {},
      offeredClis: () => [],
      startThread: async (input: { title: string }) => {
        started.push(input.title);
        return thread("thr_NEW", input.title, { resolved: false });
      },
    } as unknown as CoordinatorHost;
    const tools = coordinatorTools(h, {} as never, opts);
    return { started, tools, run: (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input as never) };
  };
  const args = { message_id: "cmsg_N", title: "Calculator", instructions: "Make the calculator", project_ack: "On it." };

  it("names earlier threads that look like the same work before starting", async () => {
    const { started, run } = host([earlier]);
    await expect(Promise.resolve().then(() => run("start_thread", args))).rejects.toThrow(/Earlier threads look like the same work:[\s\S]*thr_CALC[\s\S]*new_work: true/);
    expect(started).toEqual([]);
    await run("start_thread", { ...args, new_work: true });
    expect(started).toEqual(["Calculator"]);
  });

  it("starts at once when nothing earlier matches", async () => {
    const { started, run } = host([]);
    await run("start_thread", args);
    expect(started).toEqual(["Calculator"]);
  });

  it("lists matching threads with search_threads", async () => {
    const { run } = host([earlier]);
    expect(await run("search_threads", { query: "calculator" })).toContain('[thr_CALC] "Calculator" · resolved');
    expect(await host([]).run("search_threads", { query: "nothing" })).toBe("No thread matches those words.");
  });
});

describe("prompt sections", () => {
  it("sizes each part by its heading", () => {
    const sizes = promptSections(coordinatorPrompt({ ...base, threads: [thread("thr_A", "Done")], listedSince: "2026-11-29T00:00:00.000Z" }));
    expect(Object.keys(sizes)).toEqual(expect.arrayContaining(["head", "Project memory", "Finished threads", "Project chat", "Open threads", "tail"]));
    expect(Object.values(sizes).every((n) => n > 0)).toBe(true);
  });
});

describe("the coordinator's tools", () => {
  it("are the same, in the same order, in every kind of turn, so the prompt cache holds across them", () => {
    const names = (opts: Parameters<typeof coordinatorTools>[2]) => coordinatorTools({} as CoordinatorHost, {} as never, opts).map((t) => t.name);
    const all = names({});
    expect(all).toEqual(expect.arrayContaining(["relay_to_thread", "message_thread", "post_message", "start_thread", "search_threads"]));
    expect(names({ onlyThreadUpdates: true })).toEqual(all);
    expect(names({ onlyThreadUpdates: true, stalled: true })).toEqual(all);
  });

  it("refuse what a turn that only looks at thread updates may not do", async () => {
    const started: string[] = [];
    const h = { startThread: async () => started.push("x"), post: () => started.push("post") } as unknown as CoordinatorHost;
    const run = (opts: Parameters<typeof coordinatorTools>[2], name: string, input: unknown) =>
      coordinatorTools(h, {} as never, opts).find((t) => t.name === name)!.run(input as never);
    expect(await run({ onlyThreadUpdates: true }, "post_message", { text: "hi" })).toBe(OBSERVING_REFUSAL);
    expect(await run({ onlyThreadUpdates: true }, "start_thread", { message_id: "cmsg_N", title: "T", instructions: "I" })).toBe(OBSERVING_REFUSAL);
    expect(await run({ onlyThreadUpdates: true }, "message_thread", { thread_id: "thr_1", note: "n" })).toBe(OBSERVING_REFUSAL);
    // A look at idle threads may still answer one that waits on the coordinator.
    await expect(Promise.resolve().then(() => run({ stalled: true }, "message_thread", { thread_id: "thr_1", note: "n" }))).rejects.toThrow();
    expect(started).toEqual([]);
  });
});
