import { z } from "zod";
import { idPattern } from "./ids";
import { ProjectId, ThreadId, Timestamp } from "./models";

export const RoutineId = z.string().regex(idPattern("routine"));

/** Five-field cron: minute hour day-of-month month day-of-week. */
const CRON_FIELD = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/;
export const CronExpression = z
  .string()
  .trim()
  .refine((s) => {
    const parts = s.split(/\s+/);
    return parts.length === 5 && parts.every((p) => CRON_FIELD.test(p));
  }, "Expected a five-field cron expression, e.g. 0 9 * * 1-5");

/** IANA time zone name, e.g. Europe/Istanbul. */
export const TimeZone = z
  .string()
  .min(1)
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown time zone");

/**
 * The GitHub events a routine can run on:
 * - ci_failed: a check run failed on a commit of a branch (the repository's default branch unless
 *   `branch` says otherwise), once per commit.
 * - pull_opened: a person opened a pull request (or marked a draft ready), optionally only into `branch`.
 * - comment_mention: a comment on an issue or pull request contains `phrase` (e.g. "/myrel").
 * - issue: an issue was opened, assigned or labelled (`issueActions`), optionally only with `label`
 *   or for `assignee`.
 * - security_alert: GitHub opened (or reopened) a Dependabot alert, or a code scanning alert on the
 *   default branch, at `minSeverity` or above, from `alertSources`. Alerts arriving close together run
 *   the routine once, a few minutes after the first (SECURITY_ALERT_BATCH_SEC).
 * Only people with a hand in the repository (owner, member, collaborator) trigger one; bots and
 * events on pull requests Myrel's own threads opened never do. Security alerts come from GitHub itself.
 */
export const GithubEventKind = z.enum(["ci_failed", "pull_opened", "comment_mention", "issue", "security_alert"]);
export type GithubEventKind = z.infer<typeof GithubEventKind>;

export const IssueAction = z.enum(["opened", "assigned", "labeled"]);
export type IssueAction = z.infer<typeof IssueAction>;

/** Severity of a security alert, lowest first. Dependabot's "moderate" is "medium". */
export const SecurityAlertSeverity = z.enum(["low", "medium", "high", "critical"]);
export type SecurityAlertSeverity = z.infer<typeof SecurityAlertSeverity>;

export const SecurityAlertSource = z.enum(["dependabot", "code_scanning"]);
export type SecurityAlertSource = z.infer<typeof SecurityAlertSource>;

/** How long a security alert routine waits after the first alert, gathering the ones GitHub opens with it. */
export const SECURITY_ALERT_BATCH_SEC = 600;

/** owner/name of a GitHub repository. */
export const RepoFullName = z
  .string()
  .trim()
  .regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/name");

/** A routine runs at most this many times an hour on events; past it, it pauses and says so. */
export const ROUTINE_EVENTS_PER_HOUR = 6;

export const EventSchedule = z.object({
  kind: z.literal("event"),
  source: z.literal("github").default("github"),
  repo: RepoFullName,
  event: GithubEventKind,
  /** ci_failed: the branch CI is watched on (default: the repository's default branch). pull_opened: only pull requests into it. */
  branch: z.string().trim().min(1).max(255).optional(),
  /** comment_mention: the words a comment has to contain, matched without regard to case. */
  phrase: z.string().trim().min(1).max(100).optional(),
  /** issue: which changes count (default: opened). */
  issueActions: z.array(IssueAction).min(1).max(3).optional(),
  /** issue: only issues with this label (labeled: only when this label is added). */
  label: z.string().trim().min(1).max(100).optional(),
  /** issue: only issues assigned to this GitHub login (assigned: only when they are). */
  assignee: z.string().trim().min(1).max(39).optional(),
  /** security_alert: only alerts at this severity or above (default: all). */
  minSeverity: SecurityAlertSeverity.optional(),
  /** security_alert: which alerts count (default: both). */
  alertSources: z.array(SecurityAlertSource).min(1).max(2).optional(),
  /** "Only if": the server's model reads the event and the routine runs only when it says this holds. */
  onlyIf: z.string().trim().min(1).max(500).optional(),
});
export type EventSchedule = z.infer<typeof EventSchedule>;

/** When a routine runs: on a cron schedule in a time zone, once at a moment, or on a GitHub event. */
export const RoutineSchedule = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("cron"), cron: CronExpression, timezone: TimeZone.default("UTC") }),
    z.object({ kind: z.literal("once"), at: Timestamp }),
    EventSchedule,
  ])
  .superRefine((s, ctx) => {
    if (s.kind !== "event") return;
    if (s.event === "comment_mention" && !s.phrase) {
      ctx.addIssue({ code: "custom", path: ["phrase"], message: "A mention routine needs the words to look for, e.g. /myrel" });
    }
  });
export type RoutineSchedule = z.infer<typeof RoutineSchedule>;
export type RoutineScheduleInput = z.input<typeof RoutineSchedule>;

/** Who a routine wakes: the coordinator (a post in the project chat it routes) or one thread's agent. */
export const RoutineTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("coordinator") }),
  z.object({ kind: z.literal("thread"), threadId: ThreadId }),
]);
export type RoutineTarget = z.infer<typeof RoutineTarget>;

export const Routine = z.object({
  id: RoutineId,
  projectId: ProjectId,
  name: z.string(),
  /** What the woken agent is asked to do on each run. */
  prompt: z.string(),
  target: RoutineTarget,
  schedule: RoutineSchedule,
  paused: z.boolean(),
  /** null when paused, or when a one-shot routine already ran. */
  nextRunAt: Timestamp.nullable(),
  lastRunAt: Timestamp.nullable(),
  runCount: z.number().int().nonnegative(),
  /** A member's user id, or "agent" when Myrel created it. */
  createdBy: z.string(),
  createdAt: Timestamp,
});
export type Routine = z.infer<typeof Routine>;

/**
 * A one-off routine that will not run again: its time passed and it ran (or was missed), and it is not
 * paused. Finished routines are archived: left out of the main list and its count, shown under an
 * archive. Repeating routines, one-offs still waiting for their time and paused ones never finish.
 */
export function routineFinished(r: Pick<Routine, "schedule" | "paused" | "nextRunAt">): boolean {
  return r.schedule.kind === "once" && !r.paused && r.nextRunAt === null;
}

export const CreateRoutineInput = z.object({
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(8000),
  target: RoutineTarget.default({ kind: "coordinator" }),
  schedule: RoutineSchedule,
});
export type CreateRoutineInput = z.infer<typeof CreateRoutineInput>;
export type CreateRoutineInputRaw = z.input<typeof CreateRoutineInput>;

export const UpdateRoutineInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(8000),
    target: RoutineTarget,
    /** A whole new schedule; it may switch kind (cron <-> once). */
    schedule: RoutineSchedule,
    paused: z.boolean(),
  })
  .partial();
export type UpdateRoutineInput = z.infer<typeof UpdateRoutineInput>;
export type UpdateRoutineInputRaw = z.input<typeof UpdateRoutineInput>;
