import type { Routine } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import {
  buildRoutineEventSchedule,
  buildRoutineSchedule,
  describeRoutineSchedule,
  parseClock,
  parseLocalDateTime,
  previewNextRun,
  type RoutineEventFields,
  routinePatch,
  routineScheduleFields,
  type RoutineTranslate,
  splitRoutines,
  toggleAlertSource,
  toggleIssueAction,
  toLocalDateTime,
} from "../src/routines";

const routine = (patch: Partial<Routine> = {}): Routine => ({
  id: "routine_1",
  projectId: "prj_1",
  name: "Digest",
  prompt: "Summarize",
  target: { kind: "coordinator" },
  schedule: { kind: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Istanbul" },
  paused: false,
  nextRunAt: "2026-12-07T06:00:00.000Z",
  lastRunAt: null,
  runCount: 0,
  createdBy: "usr_1",
  createdAt: "2026-12-01T00:00:00.000Z",
  ...patch,
});

const event: RoutineEventFields = {
  repo: "acme/app",
  event: "ci_failed",
  branch: "",
  phrase: "",
  issueActions: ["opened"],
  label: "",
  assignee: "",
  minSeverity: "",
  alertSources: ["dependabot", "code_scanning"],
  onlyIf: "",
};

/** A `t` that shows the key and its params, to check which message is picked. */
const t: RoutineTranslate = (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key);
const format = { dateTime: (iso: string) => `dt(${iso})`, weekday: (day: number) => `wd(${day})` };

describe("routineScheduleFields", () => {
  it("starts a new routine on weekdays at 9 in this device's zone", () => {
    const f = routineScheduleFields(undefined, "Europe/Istanbul");
    expect(f).toMatchObject({ repeat: "weekdays", time: "09:00", timezone: "Europe/Istanbul" });
    expect(f.event.issueActions).toEqual(["opened"]);
  });

  it("maps preset crons back to their repeat, and keeps the schedule's zone", () => {
    const cron = (expr: string) => routineScheduleFields({ kind: "cron", cron: expr, timezone: "Asia/Tokyo" }, "UTC");
    expect(cron("30 8 * * *")).toMatchObject({ repeat: "daily", time: "08:30", timezone: "Asia/Tokyo" });
    expect(cron("0 9 * * 1-5")).toMatchObject({ repeat: "weekdays", time: "09:00" });
    expect(cron("15 17 * * 7")).toMatchObject({ repeat: "weekly", time: "17:15", weekday: 0 });
    expect(cron("0 * * * *")).toMatchObject({ repeat: "hourly" });
    expect(cron("*/5 * * * *")).toMatchObject({ repeat: "custom", cron: "*/5 * * * *" });
    expect(cron("0 9 1 * *")).toMatchObject({ repeat: "custom" });
    expect(cron("0 9 * * 1,3")).toMatchObject({ repeat: "custom" });
  });

  it("fills the event fields from an event schedule", () => {
    const f = routineScheduleFields({ kind: "event", source: "github", repo: "acme/app", event: "issue", issueActions: ["labeled"], label: "bug" });
    expect(f.repeat).toBe("github");
    expect(f.event).toMatchObject({ repo: "acme/app", event: "issue", issueActions: ["labeled"], label: "bug", branch: "" });
  });

  it("shows a one-off's time on this device's clock", () => {
    const at = new Date(2026, 11, 24, 18, 5).toISOString();
    expect(routineScheduleFields({ kind: "once", at })).toMatchObject({ repeat: "once", at: "2026-12-24T18:05" });
  });
});

describe("parseClock and parseLocalDateTime", () => {
  it("reads times of day and refuses others", () => {
    expect(parseClock("9:05")).toEqual({ hour: 9, minute: 5 });
    expect(parseClock(" 23:59 ")).toEqual({ hour: 23, minute: 59 });
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("12:60")).toBeNull();
    expect(parseClock("noon")).toBeNull();
  });

  it("reads a local date and time with a T or a space, and refuses dates that do not exist", () => {
    expect(parseLocalDateTime("2026-12-24T18:05")).toEqual(new Date(2026, 11, 24, 18, 5));
    expect(parseLocalDateTime("2026-12-24 18:05")).toEqual(new Date(2026, 11, 24, 18, 5));
    expect(parseLocalDateTime("2026-12-24T18:05:30")).toEqual(new Date(2026, 11, 24, 18, 5, 30));
    expect(parseLocalDateTime("2026-02-31 10:00")).toBeNull();
    expect(parseLocalDateTime("2026-13-01 10:00")).toBeNull();
    expect(parseLocalDateTime("2026-12-24")).toBeNull();
    expect(parseLocalDateTime("")).toBeNull();
  });

  it("round-trips with toLocalDateTime", () => {
    const iso = new Date(2027, 0, 2, 7, 30).toISOString();
    expect(parseLocalDateTime(toLocalDateTime(iso))?.toISOString()).toBe(iso);
    expect(toLocalDateTime("nope")).toBe("");
  });
});

describe("buildRoutineSchedule", () => {
  const base = { repeat: "daily" as const, time: "08:30", weekday: 3, cron: "", at: "", timezone: "Europe/Istanbul" };

  it("makes the preset crons in the form's zone", () => {
    expect(buildRoutineSchedule(base)).toEqual({ kind: "cron", cron: "30 8 * * *", timezone: "Europe/Istanbul" });
    expect(buildRoutineSchedule({ ...base, repeat: "weekdays" })).toMatchObject({ cron: "30 8 * * 1-5" });
    expect(buildRoutineSchedule({ ...base, repeat: "weekly" })).toMatchObject({ cron: "30 8 * * 3" });
    expect(buildRoutineSchedule({ ...base, repeat: "hourly", time: "" })).toMatchObject({ cron: "0 * * * *" });
    expect(buildRoutineSchedule({ ...base, repeat: "custom", cron: "  */5  * * * * " })).toMatchObject({ cron: "*/5 * * * *" });
  });

  it("is null while a field is incomplete", () => {
    expect(buildRoutineSchedule({ ...base, time: "" })).toBeNull();
    expect(buildRoutineSchedule({ ...base, time: "25:00" })).toBeNull();
    expect(buildRoutineSchedule({ ...base, repeat: "custom", cron: " " })).toBeNull();
    expect(buildRoutineSchedule({ ...base, repeat: "once", at: "tomorrow" })).toBeNull();
    expect(buildRoutineSchedule({ ...base, repeat: "github" })).toBeNull();
  });

  it("makes a one-off from a local date and time", () => {
    expect(buildRoutineSchedule({ ...base, repeat: "once", at: "2026-12-24 18:05" })).toEqual({ kind: "once", at: new Date(2026, 11, 24, 18, 5).toISOString() });
  });
});

describe("buildRoutineEventSchedule", () => {
  it("needs a repository, a mention's words and at least one issue action", () => {
    expect(buildRoutineEventSchedule({ ...event, repo: "" })).toBeNull();
    expect(buildRoutineEventSchedule({ ...event, event: "comment_mention", phrase: "  " })).toBeNull();
    expect(buildRoutineEventSchedule({ ...event, event: "issue", issueActions: [] })).toBeNull();
  });

  it("keeps only the filters the event has, trimmed", () => {
    expect(buildRoutineEventSchedule({ ...event, branch: " main ", label: "bug", onlyIf: " " })).toEqual({
      kind: "event",
      source: "github",
      repo: "acme/app",
      event: "ci_failed",
      branch: "main",
    });
    expect(buildRoutineEventSchedule({ ...event, event: "issue", branch: "main", issueActions: ["opened", "labeled"], label: " bug ", assignee: "@octo", onlyIf: "about mobile" })).toEqual({
      kind: "event",
      source: "github",
      repo: "acme/app",
      event: "issue",
      issueActions: ["opened", "labeled"],
      label: "bug",
      assignee: "octo",
      onlyIf: "about mobile",
    });
    expect(buildRoutineEventSchedule({ ...event, event: "comment_mention", phrase: " /myrel " })).toMatchObject({ phrase: "/myrel" });
  });

  it("needs a security alert source, and leaves out filters set to all", () => {
    const security = { ...event, event: "security_alert" as const };
    expect(buildRoutineEventSchedule({ ...security, alertSources: [] })).toBeNull();
    expect(buildRoutineEventSchedule({ ...security, branch: "main", label: "bug" })).toEqual({ kind: "event", source: "github", repo: "acme/app", event: "security_alert" });
    expect(buildRoutineEventSchedule({ ...security, minSeverity: "high", alertSources: ["code_scanning"] })).toEqual({
      kind: "event",
      source: "github",
      repo: "acme/app",
      event: "security_alert",
      minSeverity: "high",
      alertSources: ["code_scanning"],
    });
    // The severity and sources belong to security alerts only.
    expect(buildRoutineEventSchedule({ ...event, minSeverity: "high", alertSources: ["dependabot"] })).toEqual({ kind: "event", source: "github", repo: "acme/app", event: "ci_failed" });
  });

  it("round-trips a security alert schedule through the form fields", () => {
    const schedule = { kind: "event" as const, source: "github" as const, repo: "acme/app", event: "security_alert" as const, minSeverity: "critical" as const, alertSources: ["dependabot" as const] };
    const f = routineScheduleFields(schedule);
    expect(f.event).toMatchObject({ event: "security_alert", minSeverity: "critical", alertSources: ["dependabot"] });
    expect(buildRoutineEventSchedule(f.event)).toEqual(schedule);
    expect(routineScheduleFields(undefined).event).toMatchObject({ minSeverity: "", alertSources: ["dependabot", "code_scanning"] });
  });
});

describe("toggleIssueAction and toggleAlertSource", () => {
  it("keeps the usual order when turning one on", () => {
    expect(toggleIssueAction(["labeled"], "opened", true)).toEqual(["opened", "labeled"]);
    expect(toggleIssueAction(["opened", "labeled"], "opened", false)).toEqual(["labeled"]);
    expect(toggleAlertSource(["code_scanning"], "dependabot", true)).toEqual(["dependabot", "code_scanning"]);
    expect(toggleAlertSource(["dependabot", "code_scanning"], "dependabot", false)).toEqual(["code_scanning"]);
  });
});

describe("previewNextRun", () => {
  const now = new Date("2026-12-04T10:00:00Z");

  it("finds a cron's next run in its zone", () => {
    expect(previewNextRun({ kind: "cron", cron: "0 9 * * *", timezone: "UTC" }, now)).toBe("2026-12-05T09:00:00.000Z");
    expect(previewNextRun({ kind: "cron", cron: "0 9 * * *", timezone: "Europe/Istanbul" }, now)).toBe("2026-12-05T06:00:00.000Z");
  });

  it("is null for a past one-off, an event, nothing, or an unreadable cron", () => {
    expect(previewNextRun({ kind: "once", at: "2026-12-05T00:00:00.000Z" }, now)).toBe("2026-12-05T00:00:00.000Z");
    expect(previewNextRun({ kind: "once", at: "2026-12-03T00:00:00.000Z" }, now)).toBeNull();
    expect(previewNextRun({ kind: "event", repo: "acme/app", event: "ci_failed" }, now)).toBeNull();
    expect(previewNextRun(null, now)).toBeNull();
    expect(previewNextRun({ kind: "cron", cron: "nonsense" }, now)).toBeNull();
  });
});

describe("routinePatch", () => {
  it("sends only what changed", () => {
    const r = routine();
    expect(routinePatch(r, { name: "Digest", prompt: "Summarize", target: { kind: "coordinator" } }, null)).toEqual({});
    expect(routinePatch(r, { name: "Daily", prompt: "Summarize", target: { kind: "thread", threadId: "thr_1" } }, r.schedule)).toEqual({
      name: "Daily",
      target: { kind: "thread", threadId: "thr_1" },
    });
    const schedule = { kind: "cron" as const, cron: "0 8 * * 1-5", timezone: "Europe/Istanbul" };
    expect(routinePatch(r, { name: "Digest", prompt: "Summarize", target: { kind: "coordinator" } }, schedule)).toEqual({ schedule });
  });
});

describe("splitRoutines", () => {
  it("archives one-offs that have run, not paused or repeating ones", () => {
    const done = routine({ id: "routine_2", schedule: { kind: "once", at: "2026-12-01T00:00:00.000Z" }, nextRunAt: null });
    const paused = routine({ id: "routine_3", schedule: { kind: "once", at: "2026-12-01T00:00:00.000Z" }, nextRunAt: null, paused: true });
    const { active, archived } = splitRoutines([routine(), done, paused]);
    expect(active.map((r) => r.id)).toEqual(["routine_1", "routine_3"]);
    expect(archived.map((r) => r.id)).toEqual(["routine_2"]);
  });
});

describe("describeRoutineSchedule", () => {
  it("names presets, and the zone only when it is not this device's", () => {
    const cron = (expr: string, timezone = "UTC") => describeRoutineSchedule({ kind: "cron", cron: expr, timezone }, t, format, "UTC");
    expect(cron("0 9 * * *")).toBe('routines.everyDay {"time":"09:00"}');
    expect(cron("0 9 * * 1-5", "Asia/Tokyo")).toBe('routines.weekdays {"time":"09:00"} (Asia/Tokyo)');
    expect(cron("5 7 * * 2")).toBe('routines.everyWeekday {"day":"wd(2)","time":"07:05"}');
    expect(cron("0 * * * *")).toBe("routines.everyHour");
    expect(cron("*/5 * * * *")).toBe('routines.cronSchedule {"cron":"*/5 * * * *"}');
    expect(describeRoutineSchedule({ kind: "once", at: "2026-12-24T15:00:00.000Z" }, t, format, "UTC")).toBe('routines.once {"date":"dt(2026-12-24T15:00:00.000Z)"}');
  });

  it("lines up an event's filters and repository", () => {
    expect(
      describeRoutineSchedule(
        { kind: "event", source: "github", repo: "acme/app", event: "issue", issueActions: ["opened", "assigned"], label: "bug", assignee: "octo", onlyIf: "x" },
        t,
        format,
      ),
    ).toBe("routines.event.issue · routines.issue.opened/routines.issue.assigned · #bug · @octo · acme/app · routines.onlyIfShort");
    expect(describeRoutineSchedule({ kind: "event", source: "github", repo: "acme/app", event: "comment_mention", phrase: "/myrel" }, t, format)).toBe(
      "routines.event.comment_mention · “/myrel” · acme/app",
    );
  });

  it("names a security alert's one source and its lowest severity", () => {
    expect(describeRoutineSchedule({ kind: "event", source: "github", repo: "acme/app", event: "security_alert" }, t, format)).toBe(
      "routines.event.security_alert · acme/app",
    );
    expect(
      describeRoutineSchedule({ kind: "event", source: "github", repo: "acme/app", event: "security_alert", alertSources: ["dependabot"], minSeverity: "high" }, t, format),
    ).toBe('routines.event.security_alert · routines.alertSource.dependabot · routines.severityFrom {"severity":"routines.severity.high"} · acme/app');
  });
});
