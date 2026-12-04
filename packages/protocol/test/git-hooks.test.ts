import { describe, expect, it } from "vitest";
import { threadPageUrl } from "../src/git-hooks";

describe("threadPageUrl", () => {
  it("joins the origin and the thread, with or without trailing slashes", () => {
    expect(threadPageUrl("https://myrel.example", "p_1", "thr_1")).toBe("https://myrel.example/projects/p_1/threads/thr_1");
    expect(threadPageUrl("https://myrel.example///", "p_1", "thr_1")).toBe("https://myrel.example/projects/p_1/threads/thr_1");
  });

  it("stays fast on a long run of slashes", () => {
    const start = performance.now();
    threadPageUrl(`https://a${"/".repeat(100_000)}x`, "p", "t");
    expect(performance.now() - start).toBeLessThan(200);
  });
});
