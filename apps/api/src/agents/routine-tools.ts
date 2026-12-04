import {
  CronExpression,
  type EventSchedule,
  GithubEventKind,
  IssueAction,
  RepoFullName,
  ROUTINE_EVENTS_PER_HOUR,
  type Routine,
  SecurityAlertSeverity,
  SecurityAlertSource,
  type RoutineSchedule,
  type RoutineTarget,
  TimeZone,
  Timestamp,
  type UpdateRoutineInput,
} from "@myrel/protocol";
import { z } from "zod";
import { type Tool, tool } from "../llm";

/** The routine operations agents' tools act through (backed by the ProjectAgent). */
export type RoutineHost = {
  listRoutines(): Promise<Routine[]> | Routine[];
  createRoutine(input: {
    name: string;
    prompt: string;
    target: RoutineTarget;
    schedule: RoutineSchedule;
  }): Promise<Routine>;
  /** Changes the given fields; a new schedule may switch between cron and once. */
  updateRoutine(id: string, patch: UpdateRoutineInput): Promise<Routine | null>;
  setPaused(id: string, paused: boolean): Promise<Routine | null>;
  deleteRoutine(id: string): Promise<boolean>;
  defaultTimezone: string;
  /** The thread whose agent holds these tools; null for the coordinator. */
  threadId: string | null;
};

export const ROUTINE_GUIDE = `Routines are scheduled wake-ups. Use create_routine when someone asks for something recurring ("every morning", "each Monday") or for later ("tomorrow at 10", "in two hours"). Pass a five-field cron with an IANA time zone for repeats, or an ISO time for a single run. Use the time zone the person mentioned or implied; otherwise the default. A routine can also run on a GitHub event in a connected repository (on_github): CI failing on a branch, a person opening a pull request, a comment containing a phrase such as /myrel, an issue opened, assigned or labelled, or a new security alert (Dependabot or code scanning, from GitHub itself); only people with a hand in the repository set one off, never bots or Myrel's own pull requests. When a routine runs, its prompt reaches its target as a new task. Tell the person in one line what you scheduled and when it first runs. To change one, use update_routine rather than deleting and recreating it. Once the work a routine waking your own thread was checking on is done, delete it yourself; delete other routines only when a person asks.`;

const OnGithub = z
  .object({
    repo: RepoFullName.describe("owner/name of a repository connected to the project."),
    event: GithubEventKind.describe(
      "ci_failed: a check run failed on a commit of the branch. pull_opened: a person opened a pull request. comment_mention: a comment on an issue or pull request contains phrase. issue: an issue was opened, assigned or labelled. security_alert: GitHub opened a Dependabot alert, or a code scanning alert on the default branch; alerts arriving together run it once, after ten minutes.",
    ),
    branch: z.string().min(1).max(255).optional().describe("ci_failed: the branch to watch (default: the repository's default branch). pull_opened: only pull requests into it."),
    phrase: z.string().min(1).max(100).optional().describe("comment_mention (required): the words to look for, e.g. '/myrel'."),
    issue_actions: z.array(IssueAction).min(1).max(3).optional().describe("issue: which changes count. Default ['opened']."),
    label: z.string().min(1).max(100).optional().describe("issue: only issues with this label (for labeled: when this label is added)."),
    assignee: z.string().min(1).max(39).optional().describe("issue: only issues assigned to this GitHub login."),
    min_severity: SecurityAlertSeverity.optional().describe("security_alert: only alerts at this severity or above (default: all)."),
    alert_sources: z.array(SecurityAlertSource).min(1).max(2).optional().describe("security_alert: which alerts count (default: both)."),
    only_if: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe("A condition in plain words; the server's model reads each event and the routine runs only when it holds."),
  })
  .describe(`Run on a GitHub event instead of a time. At most ${ROUTINE_EVENTS_PER_HOUR} runs an hour; past that the routine pauses.`);

function eventSchedule(on: z.infer<typeof OnGithub>): EventSchedule {
  if (on.event === "comment_mention" && !on.phrase) throw new Error("A comment_mention routine needs phrase, e.g. '/myrel'.");
  return {
    kind: "event",
    source: "github",
    repo: on.repo,
    event: on.event,
    ...(on.branch && { branch: on.branch }),
    ...(on.phrase && { phrase: on.phrase }),
    ...(on.issue_actions && { issueActions: on.issue_actions }),
    ...(on.label && { label: on.label }),
    ...(on.assignee && { assignee: on.assignee }),
    ...(on.min_severity && { minSeverity: on.min_severity }),
    ...(on.alert_sources && { alertSources: on.alert_sources }),
    ...(on.only_if && { onlyIf: on.only_if }),
  };
}

export function routineTools(host: RoutineHost): Tool[] {
  const targetChoices = host.threadId ? (["this_thread", "project_chat"] as const) : (["project_chat"] as const);
  const targetFor = (target: string): RoutineTarget =>
    host.threadId && target === "this_thread" ? { kind: "thread", threadId: host.threadId } : { kind: "coordinator" };
  return [
    tool({
      name: "create_routine",
      description:
        "Schedule a routine: a prompt that wakes an agent on a cron schedule, once at a given time, or on a GitHub event (on_github)." +
        (host.threadId
          ? " By default it wakes you in this thread; project_chat makes each run a new ask the coordinator routes."
          : " Each run posts its prompt in the project chat as a new ask for you to route."),
      input: z.object({
        name: z.string().min(1).max(120).describe("A few words naming the routine."),
        prompt: z.string().min(1).max(8000).describe("What the woken agent should do on each run."),
        cron: CronExpression.optional().describe("Five-field cron for repeats, e.g. '0 9 * * 1-5'."),
        timezone: TimeZone.optional().describe(`IANA time zone for cron. Default ${host.defaultTimezone}.`),
        at: Timestamp.optional().describe("ISO-8601 time for a one-off run, instead of cron."),
        on_github: OnGithub.optional(),
        target: z.enum(targetChoices).optional(),
      }),
      run: async ({ name, prompt, cron, timezone, at, on_github, target }) => {
        if ([cron, at, on_github].filter(Boolean).length !== 1) {
          throw new Error("Give exactly one of cron (repeating), at (one-off) or on_github (a GitHub event).");
        }
        const schedule: RoutineSchedule = on_github
          ? eventSchedule(on_github)
          : cron
            ? { kind: "cron", cron, timezone: timezone ?? host.defaultTimezone }
            : { kind: "once", at: at! };
        const r = await host.createRoutine({ name, prompt, target: targetFor(target ?? "this_thread"), schedule });
        return r.schedule.kind === "event"
          ? `Created routine ${r.id}. It runs ${describeEvent(r.schedule)}.`
          : `Created routine ${r.id}. Next run: ${r.nextRunAt ?? "none"}.`;
      },
    }),
    tool({
      name: "update_routine",
      description:
        "Change a routine: its name, prompt, target or schedule. Pass only what changes. A new cron, at or on_github replaces the whole schedule, so a routine can switch between repeating, one-off and GitHub event; the next run follows the new schedule.",
      input: z.object({
        routine_id: z.string(),
        name: z.string().min(1).max(120).optional(),
        prompt: z.string().min(1).max(8000).optional(),
        cron: CronExpression.optional().describe("New five-field cron; makes the routine repeating."),
        timezone: TimeZone.optional().describe("IANA time zone for the cron; alone, it moves the current cron."),
        at: Timestamp.optional().describe("New ISO-8601 time; makes the routine a one-off."),
        on_github: OnGithub.optional().describe("A whole new GitHub event schedule; makes the routine run on that event."),
        target: z.enum(targetChoices).optional(),
      }),
      run: async ({ routine_id, name, prompt, cron, timezone, at, on_github, target }) => {
        if ([cron, at, on_github].filter(Boolean).length > 1) throw new Error("Give one of cron, at or on_github, not several.");
        const current = (await host.listRoutines()).find((r) => r.id === routine_id);
        if (!current) throw new Error(`No routine ${routine_id}.`);
        const patch: UpdateRoutineInput = {};
        if (name !== undefined) patch.name = name;
        if (prompt !== undefined) patch.prompt = prompt;
        if (on_github) patch.schedule = eventSchedule(on_github);
        else if (at) patch.schedule = { kind: "once", at };
        else if (cron || timezone) {
          const base = current.schedule.kind === "cron" ? current.schedule : null;
          const expr = cron ?? base?.cron;
          if (!expr) throw new Error("This routine runs once; give a cron to make it repeating.");
          patch.schedule = { kind: "cron", cron: expr, timezone: timezone ?? base?.timezone ?? host.defaultTimezone };
        }
        if (target) patch.target = targetFor(target);
        const r = await host.updateRoutine(routine_id, patch);
        if (!r) throw new Error(`No routine ${routine_id}.`);
        return `Updated. ${renderRoutine(r).slice(2)}`;
      },
    }),
    tool({
      name: "list_routines",
      description: "List this project's routines with their schedules and next runs.",
      input: z.object({}),
      run: async () => {
        const all = await host.listRoutines();
        return all.length ? all.map(renderRoutine).join("\n") : "No routines.";
      },
    }),
    tool({
      name: "set_routine_paused",
      description: "Pause or resume a routine.",
      input: z.object({ routine_id: z.string(), paused: z.boolean() }),
      run: async ({ routine_id, paused }) => {
        const r = await host.setPaused(routine_id, paused);
        if (!r) throw new Error(`No routine ${routine_id}.`);
        return paused ? "Paused." : `Resumed. Next run: ${r.nextRunAt ?? "none"}.`;
      },
    }),
    tool({
      name: "delete_routine",
      description:
        "Delete a routine for good. Delete one that wakes your own thread yourself once the work it checks on is done; any other only when a person asked for it.",
      input: z.object({ routine_id: z.string() }),
      run: async ({ routine_id }) => {
        if (!(await host.deleteRoutine(routine_id))) throw new Error(`No routine ${routine_id}.`);
        return "Deleted.";
      },
    }),
  ];
}

/** An event routine's schedule in words, for agents. */
export function describeEvent(s: EventSchedule): string {
  const what =
    s.event === "ci_failed"
      ? `when CI fails on ${s.branch ?? "the default branch"}`
      : s.event === "pull_opened"
        ? `when a person opens a pull request${s.branch ? ` into ${s.branch}` : ""}`
        : s.event === "comment_mention"
          ? `when a comment says "${s.phrase}"`
          : s.event === "security_alert"
            ? `when a new ${(s.alertSources ?? ["dependabot", "code_scanning"]).join(" or ").replace("_", " ")} alert${s.minSeverity ? ` at ${s.minSeverity} or above` : ""} opens`
            : `when an issue is ${(s.issueActions ?? ["opened"]).join("/")}${s.label ? ` with label "${s.label}"` : ""}${s.assignee ? ` for ${s.assignee}` : ""}`;
  return `on GitHub ${s.repo} ${what}${s.onlyIf ? `, only if: ${s.onlyIf}` : ""}`;
}

export function renderRoutine(r: Routine): string {
  const s = r.schedule;
  const when = s.kind === "cron" ? `cron "${s.cron}" (${s.timezone})` : s.kind === "once" ? `once at ${s.at}` : describeEvent(s);
  const target = r.target.kind === "thread" ? `thread [${r.target.threadId}]` : "project chat";
  const state = r.paused ? "paused" : s.kind === "event" ? `ran ${r.runCount} times` : r.nextRunAt ? `next ${r.nextRunAt}` : "finished";
  return `- [${r.id}] "${r.name}" · ${when} · wakes ${target} · ${state}`;
}
