import {
  type EventSchedule,
  type GithubEventKind,
  type IssueAction,
  nextCronRun,
  type Routine,
  type RoutineScheduleInput,
  type RoutineTarget,
  routineFinished,
  type SecurityAlertSeverity,
  type SecurityAlertSource,
  type UpdateRoutineInputRaw,
} from "@myrel/protocol";

/**
 * The routine form's pieces shared by the web and the mobile app: the form fields a schedule maps to,
 * the schedule the fields make, the first run they lead to and a routine's schedule in a line.
 */

/** How often a routine repeats, as the form offers it; "github" runs on a GitHub event instead. */
export type RoutineRepeat = "daily" | "weekdays" | "weekly" | "hourly" | "custom" | "once" | "github";

/** The choices of the form's Repeat field, in the order it lists them. */
export const ROUTINE_REPEATS: readonly RoutineRepeat[] = ["weekdays", "daily", "weekly", "hourly", "once", "custom", "github"];
export const ROUTINE_EVENT_KINDS: readonly GithubEventKind[] = ["ci_failed", "pull_opened", "comment_mention", "issue", "security_alert"];
export const ROUTINE_ISSUE_ACTIONS: readonly IssueAction[] = ["opened", "assigned", "labeled"];
/** A security alert's severities, lowest first; the form's "and above" filter offers all but the lowest. */
export const ROUTINE_SEVERITIES: readonly SecurityAlertSeverity[] = ["low", "medium", "high", "critical"];
export const ROUTINE_ALERT_SOURCES: readonly SecurityAlertSource[] = ["dependabot", "code_scanning"];
/** The weekdays a weekly routine picks from, Monday first (0 = Sunday, as in cron). */
export const ROUTINE_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

/** The message keys a routine's schedule is described with, so any app's `t` can describe it. */
export type RoutineScheduleKey =
  | "routines.once"
  | "routines.everyDay"
  | "routines.weekdays"
  | "routines.everyWeekday"
  | "routines.everyHour"
  | "routines.cronSchedule"
  | "routines.onlyIfShort"
  | "routines.severityFrom"
  | `routines.event.${GithubEventKind}`
  | `routines.issue.${IssueAction}`
  | `routines.severity.${SecurityAlertSeverity}`
  | `routines.alertSource.${SecurityAlertSource}`;
export type RoutineTranslate = (key: RoutineScheduleKey, params?: Record<string, string | number>) => string;

/** The event fields of the form; empty strings for what is not set. */
export type RoutineEventFields = {
  repo: string;
  event: GithubEventKind;
  branch: string;
  phrase: string;
  issueActions: IssueAction[];
  label: string;
  assignee: string;
  /** security_alert: "" for any severity. */
  minSeverity: SecurityAlertSeverity | "";
  alertSources: SecurityAlertSource[];
  onlyIf: string;
};

/** The schedule fields of the form. `time` is "HH:MM"; `at` is a local "YYYY-MM-DDTHH:MM" (a space may stand for the T). */
export type RoutineScheduleFields = {
  repeat: RoutineRepeat;
  time: string;
  weekday: number;
  cron: string;
  at: string;
  timezone: string;
  event: RoutineEventFields;
};

/** What the form sends to create a routine. */
export type RoutineDraft = {
  name: string;
  prompt: string;
  target: RoutineTarget;
  schedule: RoutineScheduleInput;
};

/** This device's time zone, for new schedules and to leave it out of descriptions. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** A cron's minute and hour as "HH:MM" when it runs once at a fixed time on every day it matches, else null. */
function cronClock(cron: string): { at: string; dow: string } | null {
  const [min, hour, dom, mon, dow] = cron.trim().split(/\s+/);
  if (!/^\d+$/.test(min ?? "") || !/^\d+$/.test(hour ?? "") || dom !== "*" || mon !== "*" || dow === undefined) return null;
  return { at: `${hour!.padStart(2, "0")}:${min!.padStart(2, "0")}`, dow };
}

/** The form fields a schedule maps to: presets when the cron is one of them, else the raw cron. Without a schedule, a new routine's defaults. */
export function routineScheduleFields(s: Routine["schedule"] | undefined, localZone = localTimeZone()): RoutineScheduleFields {
  const event: RoutineEventFields = {
    repo: "",
    event: "ci_failed",
    branch: "",
    phrase: "",
    issueActions: ["opened"],
    label: "",
    assignee: "",
    minSeverity: "",
    alertSources: [...ROUTINE_ALERT_SOURCES],
    onlyIf: "",
  };
  const fields: RoutineScheduleFields = { repeat: "weekdays", time: "09:00", weekday: 1, cron: "0 9 * * 1-5", at: "", timezone: localZone, event };
  if (!s) return fields;
  if (s.kind === "event") {
    return {
      ...fields,
      repeat: "github",
      event: {
        repo: s.repo,
        event: s.event,
        branch: s.branch ?? "",
        phrase: s.phrase ?? "",
        issueActions: s.issueActions ?? ["opened"],
        label: s.label ?? "",
        assignee: s.assignee ?? "",
        minSeverity: s.minSeverity ?? "",
        alertSources: s.alertSources ?? [...ROUTINE_ALERT_SOURCES],
        onlyIf: s.onlyIf ?? "",
      },
    };
  }
  if (s.kind === "once") return { ...fields, repeat: "once", at: toLocalDateTime(s.at) };
  const cron = { ...fields, timezone: s.timezone, cron: s.cron };
  if (s.cron.trim() === "0 * * * *") return { ...cron, repeat: "hourly" };
  const clock = cronClock(s.cron);
  if (!clock) return { ...cron, repeat: "custom" };
  if (clock.dow === "*") return { ...cron, repeat: "daily", time: clock.at };
  if (clock.dow === "1-5") return { ...cron, repeat: "weekdays", time: clock.at };
  if (/^[0-7]$/.test(clock.dow)) return { ...cron, repeat: "weekly", time: clock.at, weekday: Number(clock.dow) % 7 };
  return { ...cron, repeat: "custom" };
}

/** An ISO time as this device's wall clock to the minute, "YYYY-MM-DDTHH:MM" (a datetime-local value); "" when unreadable. */
export function toLocalDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * A local "YYYY-MM-DDTHH:MM" (or with a space, or seconds) as a moment, read on this device's wall
 * clock; null when it is not a real date and time. Read by hand: engines differ on such strings.
 */
export function parseLocalDateTime(value: string): Date | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map((n) => Number(n ?? 0)) as [number, number, number, number, number, number];
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const d = new Date(year, month - 1, day, hour, minute, second);
  // 31 February rolls over into March: not a real date.
  return d.getMonth() === month - 1 && d.getDate() === day ? d : null;
}

/** "HH:MM" (or "H:MM") as an hour and minute; null when it is not a time of day. */
export function parseClock(time: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

/** The schedule the time fields make; null when they are incomplete. GitHub events are buildRoutineEventSchedule's. */
export function buildRoutineSchedule(f: Omit<RoutineScheduleFields, "event">): RoutineScheduleInput | null {
  const clock = parseClock(f.time);
  const hm = clock ? `${clock.minute} ${clock.hour}` : null;
  const cron = (expr: string | null) => (expr ? { kind: "cron" as const, cron: expr, timezone: f.timezone } : null);
  switch (f.repeat) {
    case "daily":
      return cron(hm && `${hm} * * *`);
    case "weekdays":
      return cron(hm && `${hm} * * 1-5`);
    case "weekly":
      return cron(hm && `${hm} * * ${f.weekday}`);
    case "hourly":
      return cron("0 * * * *");
    case "custom":
      return cron(f.cron.trim().replace(/\s+/g, " ") || null);
    case "once": {
      const d = parseLocalDateTime(f.at);
      return d ? { kind: "once", at: d.toISOString() } : null;
    }
    case "github":
      return null;
  }
}

/**
 * The event schedule the event fields make; null until a repository and the event's required fields are
 * set (a mention's words, an issue action, an alert source). Filters left at "all" are left out.
 */
export function buildRoutineEventSchedule(f: RoutineEventFields): EventSchedule | null {
  const phrase = f.phrase.trim();
  if (!f.repo || (f.event === "comment_mention" && !phrase) || (f.event === "issue" && !f.issueActions.length)) return null;
  if (f.event === "security_alert" && !f.alertSources.length) return null;
  const branch = f.branch.trim();
  const label = f.label.trim();
  const assignee = f.assignee.trim().replace(/^@/, "");
  const onlyIf = f.onlyIf.trim();
  return {
    kind: "event",
    source: "github",
    repo: f.repo,
    event: f.event,
    ...((f.event === "ci_failed" || f.event === "pull_opened") && branch && { branch }),
    ...(f.event === "comment_mention" && { phrase }),
    ...(f.event === "issue" && { issueActions: f.issueActions }),
    ...(f.event === "issue" && label && { label }),
    ...(f.event === "issue" && assignee && { assignee }),
    ...(f.event === "security_alert" && f.minSeverity && { minSeverity: f.minSeverity }),
    ...(f.event === "security_alert" && f.alertSources.length < ROUTINE_ALERT_SOURCES.length && { alertSources: f.alertSources }),
    ...(onlyIf && { onlyIf }),
  };
}

/** Turns one issue action on or off, keeping the actions in their usual order. */
export function toggleIssueAction(actions: readonly IssueAction[], action: IssueAction, on: boolean): IssueAction[] {
  return on ? ROUTINE_ISSUE_ACTIONS.filter((a) => a === action || actions.includes(a)) : actions.filter((a) => a !== action);
}

/** Turns one security alert source on or off, keeping the sources in their usual order. */
export function toggleAlertSource(sources: readonly SecurityAlertSource[], source: SecurityAlertSource, on: boolean): SecurityAlertSource[] {
  return on ? ROUTINE_ALERT_SOURCES.filter((a) => a === source || sources.includes(a)) : sources.filter((a) => a !== source);
}

/** When a time schedule runs next after `now`, as an ISO time; null for event schedules and for times that never come. */
export function previewNextRun(s: RoutineScheduleInput | null, now = new Date()): string | null {
  if (!s || s.kind === "event") return null;
  if (s.kind === "once") return Date.parse(s.at) > now.getTime() ? s.at : null;
  try {
    return nextCronRun(s.cron, s.timezone ?? "UTC", now)?.toISOString() ?? null;
  } catch {
    return null;
  }
}

/** Only what an edit changes: the fields of `draft` that differ from `routine`. `schedule` is null while the schedule is untouched. */
export function routinePatch(routine: Routine, draft: Omit<RoutineDraft, "schedule">, schedule: RoutineScheduleInput | null): UpdateRoutineInputRaw {
  const patch: UpdateRoutineInputRaw = {};
  if (draft.name !== routine.name) patch.name = draft.name;
  if (draft.prompt !== routine.prompt) patch.prompt = draft.prompt;
  if (JSON.stringify(draft.target) !== JSON.stringify(routine.target)) patch.target = draft.target;
  if (schedule && JSON.stringify(schedule) !== JSON.stringify(routine.schedule)) patch.schedule = schedule;
  return patch;
}

/** The routines still armed or paused, and the archived one-offs that have run, each in the order given. */
export function splitRoutines(routines: readonly Routine[]): { active: Routine[]; archived: Routine[] } {
  const active: Routine[] = [];
  const archived: Routine[] = [];
  for (const r of routines) (routineFinished(r) ? archived : active).push(r);
  return { active, archived };
}

/** A routine's schedule in a line, e.g. "Weekdays at 09:00"; a time zone other than this device's is named. */
export function describeRoutineSchedule(
  s: Routine["schedule"],
  t: RoutineTranslate,
  format: { dateTime: (iso: string) => string; weekday: (day: number) => string },
  localZone = localTimeZone(),
): string {
  if (s.kind === "once") return t("routines.once", { date: format.dateTime(s.at) });
  if (s.kind === "event") return describeRoutineEventSchedule(s, t);
  const clock = cronClock(s.cron);
  const zone = s.timezone === localZone ? "" : ` (${s.timezone})`;
  if (clock?.dow === "*") return t("routines.everyDay", { time: clock.at }) + zone;
  if (clock?.dow === "1-5") return t("routines.weekdays", { time: clock.at }) + zone;
  if (clock && /^[0-7]$/.test(clock.dow)) return t("routines.everyWeekday", { day: format.weekday(Number(clock.dow) % 7), time: clock.at }) + zone;
  if (s.cron.trim() === "0 * * * *") return t("routines.everyHour");
  return t("routines.cronSchedule", { cron: s.cron }) + zone;
}

/** An event routine's schedule in a line: the event, its filters and the repository. */
export function describeRoutineEventSchedule(s: EventSchedule, t: RoutineTranslate): string {
  const parts = [t(`routines.event.${s.event}`)];
  if (s.branch) parts.push(s.branch);
  if (s.phrase) parts.push(`“${s.phrase}”`);
  if (s.event === "issue") parts.push((s.issueActions ?? ["opened"]).map((a) => t(`routines.issue.${a}`)).join("/"));
  if (s.label) parts.push(`#${s.label}`);
  if (s.assignee) parts.push(`@${s.assignee}`);
  if (s.event === "security_alert") {
    if (s.alertSources?.length === 1) parts.push(t(`routines.alertSource.${s.alertSources[0]!}`));
    if (s.minSeverity) parts.push(t("routines.severityFrom", { severity: t(`routines.severity.${s.minSeverity}`) }));
  }
  const line = `${parts.join(" · ")} · ${s.repo}`;
  return s.onlyIf ? `${line} · ${t("routines.onlyIfShort")}` : line;
}
