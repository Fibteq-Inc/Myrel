import { describe, expect, it } from "vitest";
import { MAX_THREAD_CLIS, toggleCli } from "../src";

describe("toggleCli", () => {
  it("takes a CLI on and off", () => {
    expect(toggleCli(["claude"], "codex")).toEqual(["claude", "codex"]);
    expect(toggleCli(["claude", "codex"], "claude")).toEqual(["codex"]);
  });

  it("stops at the most an ask or goal may offer, and still lets one off", () => {
    const full = Array.from({ length: MAX_THREAD_CLIS }, (_, i) => `cli${i}`);
    // One more would make the server refuse the whole message or goal.
    expect(toggleCli(full, "minimax")).toEqual(full);
    expect(toggleCli(full, "cli0")).toHaveLength(MAX_THREAD_CLIS - 1);
  });
});
