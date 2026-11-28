import { describe, expect, it } from "vitest";
import { createId, formatDecision, formatPlan, summarizeThread } from "../src";

const message = (body: string, authorKind: "agent" | "user" = "agent") => ({ id: createId("message"), authorKind, body });

describe("summarizeThread", () => {
  it("counts replies without plan cards and notes, and points at the newest plan card", () => {
    const first = message(formatPlan("Work\n✱ one"));
    const second = message(formatPlan("Work again\n✱ two"));
    const summary = summarizeThread([first, message("hi", "user"), message("done"), second]);
    expect(summary).toEqual({ replies: 2, usage: null, planMessageId: second.id, waiting: 0 });
  });

  it("counts the messages whose cards still wait for people", () => {
    const ask = (question: string) => message(formatDecision({ question, options: [{ label: "Yes" }, { label: "No" }] }));
    const first = ask("Ship it?");
    expect(summarizeThread([first, ask("Merge it?")]).waiting).toBe(2);
    expect(summarizeThread([first, ask("Merge it?"), { ...message("Yes", "user"), pick: { messageId: first.id, card: 0 } }]).waiting).toBe(1);
  });

  it("leaves a plan-looking message from a person out of the plan card", () => {
    const fromPerson = message(formatPlan("Work\n✱ one"), "user");
    expect(summarizeThread([fromPerson]).planMessageId).toBeNull();
  });
});
