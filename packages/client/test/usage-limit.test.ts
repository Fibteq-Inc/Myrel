import { describe, expect, it } from "vitest";
import { limitResumesAt, resumeTime } from "../src/usage-limit";

describe("limitResumesAt", () => {
  const resumesAt = "2026-12-25T13:00:00.000Z";
  it("counts only for an open thread still marked at work", () => {
    expect(limitResumesAt({ status: "working", resolved: false, resumesAt })).toBe(resumesAt);
    expect(limitResumesAt({ status: "working", resolved: true, resumesAt })).toBeNull();
    expect(limitResumesAt({ status: "review_ready", resolved: false, resumesAt })).toBeNull();
    expect(limitResumesAt({ status: "working", resolved: false, resumesAt: null })).toBeNull();
  });
});

describe("resumeTime", () => {
  it("adds the day only when it is not today", () => {
    const at = new Date(2026, 11, 25, 17, 30);
    const today = resumeTime(at.toISOString(), new Date(2026, 11, 25, 9));
    const later = resumeTime(at.toISOString(), new Date(2026, 11, 23, 9));
    expect(today).toContain("30");
    expect(today).not.toContain("25");
    expect(later).toContain("25");
  });
});
