import { describe, expect, it } from "vitest";
import { decideResume, LIMIT_RESET_MARGIN_MS, limitResetsAt, limitWaitMessage, MAX_AUTO_RESUMES, resumeNote, resumingMessage } from "../src/agents/auto-resume";

describe("decideResume", () => {
  it("continues with growing waits until the budget is used", () => {
    let state = null;
    const delays: number[] = [];
    for (let i = 0; i < MAX_AUTO_RESUMES; i++) {
      const d = decideResume({ state, progressed: true, flapping: false, agent: true });
      if (!d.resume) throw new Error("expected a continue");
      delays.push(d.delaySec);
      state = d.state;
    }
    expect(delays).toEqual([30, 120, 480]);
    expect(decideResume({ state, progressed: true, flapping: false, agent: true })).toEqual({ resume: false, reason: "limit" });
  });

  it("counts a run without progress twice and never continues a flapping runner or a plain task", () => {
    const once = decideResume({ state: null, progressed: false, flapping: false, agent: true });
    expect(once).toMatchObject({ resume: true, state: { resumes: 1, cost: 2 } });
    if (!once.resume) return;
    expect(decideResume({ state: once.state, progressed: false, flapping: false, agent: true })).toMatchObject({ resume: false, reason: "limit" });
    expect(decideResume({ state: null, progressed: true, flapping: true, agent: true })).toEqual({ resume: false, reason: "flapping" });
    expect(decideResume({ state: null, progressed: true, flapping: false, agent: false })).toEqual({ resume: false, reason: "not-agent" });
  });

  it("says where the run was cut off", () => {
    expect(resumingMessage(false, 1, 30)).toContain("the runner went away");
    expect(resumingMessage(false, 1, 30, "sandbox")).toContain("its cloud sandbox stopped");
    expect(resumingMessage(true, 2, 120, "sandbox")).toBe("Bulut sandbox'ı durduğu için görev kesildi; 2 dk içinde kaldığı yerden devam ediyor (2/3).");
    expect(resumeNote({ resumes: 1, lastStep: null })).toContain("The runner on the person's computer went away");
    expect(resumeNote({ resumes: 1, lastStep: "pnpm test", where: "sandbox" })).toContain("Your cloud sandbox stopped");
  });
});

describe("limitResetsAt", () => {
  const now = Date.parse("2026-12-25T10:00:00.000Z");
  const at = "2026-12-25T10:00:00.000Z";
  const w = (kind: string, usedPercent: number | null, resetsAt: string | null) => ({ kind, usedPercent, resetsAt });
  const after = (iso: string) => new Date(Date.parse(iso) + LIMIT_RESET_MARGIN_MS).toISOString();
  const session = "2026-12-25T13:00:00.000Z";
  const weekly = "2026-12-28T09:00:00.000Z";

  it("takes the full window's reset, the later one when several are full", () => {
    expect(limitResetsAt({ status: "limited", at, windows: [w("session", 100, session), w("weekly", 40, weekly)] }, now)).toBe(after(session));
    expect(limitResetsAt({ status: "limited", at, windows: [w("session", 100, session), w("weekly", 100, weekly)] }, now)).toBe(after(weekly));
    // One model's own week being full does not hold back a turn stopped by the session.
    expect(limitResetsAt({ status: "limited", at, windows: [w("session", 100, session), w("weekly_opus", 100, weekly)] }, now)).toBe(after(session));
    expect(limitResetsAt({ status: "limited", at, windows: [w("weekly_opus", 100, weekly)] }, now)).toBe(after(weekly));
  });

  it("tries the first reset when no window says it is full, and gives up without one ahead", () => {
    expect(limitResetsAt({ status: "limited", at, windows: [w("session", null, session), w("weekly", null, weekly)] }, now)).toBe(after(session));
    expect(limitResetsAt({ status: "limited", at, windows: [w("session", 100, "2026-12-25T09:00:00.000Z"), w("weekly", 100, null)] }, now)).toBeNull();
    expect(limitResetsAt({ status: "warning", at, windows: [w("session", 100, session)] }, now)).toBeNull();
    expect(limitResetsAt(undefined, now)).toBeNull();
  });

  it("says the time in the person's time zone", () => {
    expect(limitWaitMessage(false, "Claude Code", session, "Europe/Istanbul")).toContain("25 December");
    expect(limitWaitMessage(false, "Claude Code", session, "Europe/Istanbul")).toContain("16:00");
    expect(limitWaitMessage(true, "Claude Code", session, "Not/AZone")).toContain("13:00");
  });
});
