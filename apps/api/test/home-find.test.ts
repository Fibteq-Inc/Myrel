import { type ConversationOutline, type ConversationSearch, HOME_ME, type HomeChat } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api, signUp } from "./fake-agent";

type Add = { authorKind: "user" | "agent" | "system"; body: string; relay?: { projectId: string; projectName: string; threadId: null; threadTitle: null; messageId: string } };

/** A person's home chat with these messages in it, written straight into it (no turns). */
async function homeWith(messages: Add[]) {
  const token = await signUp();
  const me = ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
  const home = await getAgentByName(env.HOME_AGENT, me);
  await runInDurableObject(home as unknown as DurableObjectStub, (instance) => {
    const add = (instance as unknown as { insert(input: Add): void }).insert.bind(instance);
    for (const m of messages) add(m);
  });
  return token;
}

const get = async <T>(token: string, path: string, status = 200) => {
  const res = await api(path, { token });
  expect(res.status).toBe(status);
  return (await res.json()) as T;
};

describe("finding things in the home chat", () => {
  it("pages down to an older message in one go for a jump to it", async () => {
    const token = await homeWith(Array.from({ length: 60 }, (_, i) => ({ authorKind: i % 2 ? "agent" : "user", body: `m${i}` }) as Add));
    const newest = await get<HomeChat & { before: number }>(token, "/api/home");
    expect(newest.messages).toHaveLength(40);
    expect(newest.messages[0]!.body).toBe("m20");
    const seq = (body: string) => newest.messages.find((m) => m.body === body)!.seq!;
    // m4 is 16 messages before m20: one page brings it, with 8 messages before it.
    const target = seq("m20") - 16;
    const page = await get<HomeChat & { before: number }>(token, `/api/home?before=${newest.before}&since=${target}`);
    expect(page.messages.map((m) => m.body)).toEqual(Array.from({ length: 20 }, (_, i) => `m${i}`));
    expect(page.hasEarlier).toBe(false);
  });

  it("outlines and searches the whole home chat, leaving out projects' answers copied into it", async () => {
    const token = await homeWith([
      { authorKind: "user", body: "Runner'ı **güncelle**" },
      { authorKind: "agent", body: "Güncelledim, runner 0.44." },
      { authorKind: "agent", body: "Runner hazır", relay: { projectId: "prj_x", projectName: "X", threadId: null, threadTitle: null, messageId: "msg_x" } },
      { authorKind: "user", body: "İyi" },
    ]);
    const outline = await get<ConversationOutline>(token, "/api/home/outline");
    expect(outline.entries.map((e) => [e.authorId, e.text, e.reply])).toEqual([
      [HOME_ME, "Runner'ı güncelle", "Güncelledim, runner 0.44."],
      [HOME_ME, "İyi", undefined],
    ]);
    const found = await get<ConversationSearch>(token, `/api/home/search?q=${encodeURIComponent("RUNNER")}`);
    expect(found.hits.map((h) => h.count)).toEqual([1, 1]);
    expect(found.hits.map((h) => h.seq)).toEqual([outline.entries[0]!.seq, outline.entries[0]!.seq + 1]);
    await get(token, "/api/home/search?q=a", 400);
  });
});
