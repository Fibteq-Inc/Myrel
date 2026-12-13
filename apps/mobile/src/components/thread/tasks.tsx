import { newestFirst, type SubagentSummary, taskHeadline, taskSubagents } from "@myrel/client";
import { clockTime, dayLabel, localDay, relativeTime } from "@myrel/i18n";
import { useI18n, useT } from "@myrel/i18n/react";
import { type Task, type TerminalLine, unwrapShell } from "@myrel/protocol";
import {
  Bot,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  ExternalLink,
  FoldVertical,
  GitCompareArrows,
  GitPullRequest,
  RotateCcw,
  Square,
  SquareTerminal,
} from "lucide-react-native";
import { type ComponentRef, memo, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { formatDuration, formatTokens } from "../../lib/format";
import { useSession } from "../../lib/session";
import { makeStyles, mono, radius, useColors } from "../../theme";
import { Empty } from "../project/empty";
import { harnessName } from "../message-stats";
import { CliMark, errorMessage, Spinner } from "../ui";

/**
 * Every task the thread's agent ran, newest first under a heading for its day. The running one and,
 * once all are done, the latest open by themselves; the rest stay folded. A working thread brings
 * new lines about once a second: only the task they belong to draws again, and only its new lines.
 */
export function TerminalTab({ projectId, tasks, output }: { projectId: string; tasks: Task[]; output: Record<string, TerminalLine[]> }) {
  const colors = useColors();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const [limit, setLimit] = useState(TASKS_SHOWN);
  if (tasks.length === 0) {
    return (
      <Empty
        icon={<SquareTerminal size={22} color={colors.subtle} />}
        title={t("workspace.terminalEmpty")}
        body={t("workspace.terminalEmptyBody")}
      />
    );
  }
  const sorted = newestFirst(tasks);
  const busy = tasks.some((task) => task.status === "running");
  const days: { day: string; tasks: Task[] }[] = [];
  for (const task of sorted.slice(0, limit)) {
    const day = localDay(task.createdAt);
    if (days.at(-1)?.day === day) days.at(-1)!.tasks.push(task);
    else days.push({ day, tasks: [task] });
  }
  return (
    <ScrollView contentContainerStyle={styles.page}>
      {days.map(({ day, tasks: dayTasks }, i) => (
        <View key={day} style={[styles.day, i > 0 && { marginTop: 8 }]}>
          <Text style={styles.dayLabel} accessibilityRole="header">
            {dayLabel(t, locale, dayTasks[0]!.createdAt)}
          </Text>
          {dayTasks.map((task) => (
            <TaskRow
              key={task.id}
              projectId={projectId}
              task={task}
              lines={output[task.id]}
              latest={task.id === sorted[0]!.id}
              busy={busy}
              newer={newerThan(sorted, task.checkpoint?.restoredAt)}
            />
          ))}
        </View>
      ))}
      <EarlierTasks hidden={sorted.length - limit} onShow={() => setLimit(limit + TASKS_SHOWN)} />
    </ScrollView>
  );
}

/**
 * How many tasks a tab draws at first, newest first; a long thread has hundreds of turns, and this
 * is no virtualized list.
 */
const TASKS_SHOWN = 30;

function EarlierTasks({ hidden, onShow }: { hidden: number; onShow: () => void }) {
  const styles = useStyles();
  const t = useT();
  if (hidden <= 0) return null;
  return (
    <Pressable accessibilityRole="button" onPress={onShow} hitSlop={6} style={styles.earlier}>
      <Text style={styles.link}>{t("tasks.earlierTasks", { count: Math.min(hidden, TASKS_SHOWN) })}</Text>
    </Pressable>
  );
}

/** What each finished run changed: its summary and the pull request it opened. */
export function ChangesTab({ tasks }: { tasks: Task[] }) {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const [limit, setLimit] = useState(TASKS_SHOWN);
  if (tasks.length === 0) {
    return (
      <Empty
        icon={<GitCompareArrows size={22} color={colors.subtle} />}
        title={t("workspace.changesEmpty")}
        body={t("workspace.changesEmptyBody")}
      />
    );
  }
  const finished = tasks.filter((task) => task.status !== "running");
  if (finished.length === 0) {
    return (
      <Empty
        icon={<GitPullRequest size={22} color={colors.subtle} />}
        title={t("tasks.inProgressTitle")}
        body={t("tasks.inProgressBody")}
      />
    );
  }
  return (
    <ScrollView contentContainerStyle={styles.page}>
      {[...finished].reverse().slice(0, limit).map((task) => (
        <View key={task.id} style={styles.card}>
          <View style={styles.head}>
            <StatusIcon status={task.status} />
            <Text style={styles.title} numberOfLines={1}>
              {task.title}
            </Text>
            {task.prUrl && <PullRequestLink url={task.prUrl} />}
          </View>
          {!!task.summary && (
            <Text style={styles.summary} numberOfLines={8}>
              {task.summary}
            </Text>
          )}
        </View>
      ))}
      <EarlierTasks hidden={finished.length - limit} onShow={() => setLimit(limit + TASKS_SHOWN)} />
    </ScrollView>
  );
}

function PullRequestLink({ url }: { url: string }) {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => void Linking.openURL(url).catch(() => {})}
      hitSlop={6}
      style={styles.action}
    >
      <Text style={styles.link}>{t("tasks.pullRequest")}</Text>
      <ExternalLink size={12} color={colors.accent} />
    </Pressable>
  );
}

const NO_LINES: TerminalLine[] = [];

/**
 * A task's output fetched the first time it is opened: the task list brings only the open tasks'
 * output (the running ones and the newest), since a long thread's turns together run to tens of MB.
 */
function useTaskLog(projectId: string, task: Task, wanted: boolean): TerminalLine[] | null {
  const { api } = useSession();
  const [log, setLog] = useState<TerminalLine[] | null>(null);
  useEffect(() => {
    if (!wanted || log) return;
    let current = true;
    api.taskLog(projectId, task.threadId, task.id).then(
      (lines) => current && setLog(lines),
      () => current && setLog(NO_LINES),
    );
    return () => {
      current = false;
    };
  }, [wanted, log, api, projectId, task.threadId, task.id]);
  return log;
}

/** `lines`: the task's output held in the project's state; absent when it was not fetched yet. */
/** Whether any task started after `at` (a restore, which a later turn makes final). */
function newerThan(tasks: Task[], at: string | null | undefined): boolean {
  return !!at && tasks.some((task) => task.createdAt > at);
}

/**
 * For the person whose computer a turn ran on: puts the thread's worktree files back to how they were
 * before it, and undoes that until the next turn starts. Hidden while a turn runs.
 */
function RestoreButton({ projectId, task, busy, newer }: { projectId: string; task: Task; busy: boolean; newer: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const { api, user } = useSession();
  const [working, setWorking] = useState(false);
  const checkpoint = task.checkpoint;
  if (!checkpoint || !user || checkpoint.ownerId !== user.id || busy) return null;
  const undo = !!checkpoint.restoredAt && checkpoint.undo && !newer;
  const go = () =>
    Alert.alert(undo ? t("tasks.undoRestoreTitle") : t("tasks.restoreTitle"), undo ? t("tasks.undoRestoreBody") : t("tasks.restoreBody"), [
      { text: t("mobile.cancel"), style: "cancel" },
      {
        text: undo ? t("tasks.undoRestore") : t("tasks.restoreAction"),
        style: "destructive",
        onPress: () => {
          setWorking(true);
          api
            .restoreTask(projectId, task.threadId, task.id, undo)
            .catch((err: unknown) => Alert.alert(t("tasks.restoreFailed"), errorMessage(err, t("common.error"))))
            .finally(() => setWorking(false));
        },
      },
    ]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={undo ? t("tasks.undoRestore") : t("tasks.restore")}
      disabled={working}
      hitSlop={6}
      onPress={go}
      style={[styles.action, working && { opacity: 0.5 }]}
    >
      <RotateCcw size={11} color={colors.muted} />
      {undo && <Text style={styles.stop}>{t("tasks.undoRestore")}</Text>}
    </Pressable>
  );
}

const TaskRow = memo(function TaskRow({
  projectId,
  task,
  lines: held,
  latest,
  busy,
  newer,
}: {
  projectId: string;
  task: Task;
  lines?: TerminalLine[];
  latest: boolean;
  /** A turn of the thread is running: its files cannot be put back now. */
  busy: boolean;
  /** A turn started after this one's files were put back, so that can no longer be undone. */
  newer: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const { api } = useSession();
  const running = task.status === "running";
  const [open, setOpen] = useState(running || latest);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const now = useNow(running);
  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);
  const fetched = useTaskLog(projectId, task, open && !held);
  const lines = held ?? fetched ?? NO_LINES;
  const started = Date.parse(task.createdAt);
  const total = (task.finishedAt ? Date.parse(task.finishedAt) : now) - started;
  const lastAt = lines.findLast((l) => l.at !== undefined)?.at ?? started;
  const quietMs = running ? now - lastAt : 0;
  const dur = (ms: number) => formatDuration(ms, t, locale);
  const headline = taskHeadline(task.summary);
  const clock = clockTime(locale, task.createdAt);
  const subagents = useMemo(() => taskSubagents(lines, running), [lines, running]);
  // A subagent picked in the list: the terminal shows only its lines.
  const [focus, setFocus] = useState<string | null>(null);
  const focused = subagents.find((a) => a.id === focus);
  const shown = focused ? lines.filter((l) => l.agent?.id === focused.id) : lines;

  return (
    <View style={{ gap: 8 }}>
      <View style={styles.head}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          style={styles.toggle}
        >
          <ChevronRight size={14} color={colors.subtle} style={open ? { transform: [{ rotate: "90deg" }] } : undefined} />
          <StatusIcon status={task.status} />
          <Text style={styles.title} numberOfLines={1}>
            {task.title}
          </Text>
          <CliMark cli={task.harness} size={14} color={colors.subtle} />
          <Text style={styles.meta}>{harnessName(task.harness)}</Text>
        </Pressable>
        <Text
          style={styles.meta}
          accessibilityLabel={`${t("tasks.startedAt", { time: `${clock}, ${relativeTime(t, locale, task.createdAt)}` })}. ${t("tasks.totalTime")}: ${dur(Math.max(0, total))}`}
        >
          {clock} · {dur(Math.max(0, total))}
        </Text>
        {task.prUrl && <PullRequestLink url={task.prUrl} />}
        <RestoreButton projectId={projectId} task={task} busy={busy} newer={newer} />
        {running && (
          <Pressable
            accessibilityRole="button"
            disabled={stopping}
            hitSlop={6}
            onPress={async () => {
              setStopping(true);
              setStopError(null);
              try {
                await api.cancelTask(projectId, task.threadId, task.id);
              } catch (err) {
                setStopError(errorMessage(err, t("tasks.stopFailed")));
              } finally {
                setStopping(false);
              }
            }}
            style={[styles.action, stopping && { opacity: 0.5 }]}
          >
            <Square size={11} color={colors.muted} />
            <Text style={styles.stop}>{t("tasks.stop")}</Text>
          </Pressable>
        )}
      </View>
      {headline && (
        <Text style={styles.headline} numberOfLines={1}>
          {headline}
        </Text>
      )}
      {stopError && running && <Text style={[styles.note, { color: colors.bad }]}>{stopError}</Text>}
      {open && subagents.length > 0 && (
        <Subagents agents={subagents} focus={focused?.id ?? null} onFocus={(id) => setFocus(id === focus ? null : id)} now={now} />
      )}
      {open && focused && (
        <View style={styles.filter}>
          <Text style={styles.filterText}>{t("tasks.subagentFilter", { name: focused.label })}</Text>
          <Pressable accessibilityRole="button" onPress={() => setFocus(null)} hitSlop={6}>
            <Text style={styles.link}>{t("tasks.showAllLines")}</Text>
          </Pressable>
        </View>
      )}
      {open && <Terminal lines={shown} loading={!held && !fetched} end={task.finishedAt ? Date.parse(task.finishedAt) : now} />}
      {quietMs > QUIET_MS && <Text style={styles.note}>{t("tasks.quiet", { time: dur(quietMs) })}</Text>}
    </View>
  );
});

/** Past this long without a new line, a running task says it may be stuck. */
const QUIET_MS = 3 * 60_000;

/** The current time, ticking every second while `live`. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return now;
}

/**
 * How long each line's step took: what the runner reported, or for a tool call reported when it
 * started, until the next tool call of the same agent (subagents run alongside it) or the end of the task.
 */
function stepTimes(lines: TerminalLine[], end: number): (number | undefined)[] {
  const next = new Map<string, number>();
  const times: (number | undefined)[] = new Array(lines.length);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const who = l.agent?.id ?? "";
    if (l.ms !== undefined) times[i] = l.ms;
    else if (l.tool && l.at !== undefined) times[i] = Math.max(0, (next.get(who) ?? end) - l.at);
    if (l.tool && l.at !== undefined) next.set(who, l.at);
  }
  return times;
}

/**
 * A terminal draws its newest lines and more on request: a task keeps up to a thousand, and drawing
 * them all at once (this is no virtualized list) held the phone up for seconds.
 */
const TERMINAL_LINES = 150;

function Terminal({ lines, loading, end }: { lines: TerminalLine[]; loading: boolean; end: number }) {
  const colors = useColors();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const [limit, setLimit] = useState(TERMINAL_LINES);
  const from = Math.max(0, lines.length - limit);
  const times = stepTimes(lines, end);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Follows new output while the reader is at the bottom; scrolling up stops that.
  const pinned = useRef(true);
  return (
    <ScrollView
      ref={scroll}
      nestedScrollEnabled
      accessibilityLabel={t("tasks.terminalOutput")}
      style={styles.terminal}
      contentContainerStyle={styles.terminalBody}
      onScroll={(e) => {
        const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
        pinned.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
      }}
      scrollEventThrottle={100}
      onContentSizeChange={() => pinned.current && scroll.current?.scrollToEnd({ animated: false })}
    >
      {lines.length === 0 && (
        <Text style={[styles.out, { color: colors.subtle }]}>{loading ? `${t("common.loading")}…` : t("tasks.waiting")}</Text>
      )}
      {from > 0 && (
        <Pressable accessibilityRole="button" onPress={() => setLimit(limit + TERMINAL_LINES)} hitSlop={6} style={styles.earlier}>
          <Text style={styles.more}>{t("tasks.earlierLines", { count: Math.min(from, TERMINAL_LINES) })}</Text>
        </Pressable>
      )}
      {lines.slice(from).map((l, i) => (
        <TerminalRow
          key={from + i}
          line={l}
          first={from + i === 0}
          time={times[from + i] === undefined ? undefined : formatDuration(times[from + i]!, t, locale)}
        />
      ))}
    </ScrollView>
  );
}

const SUBAGENT_STATUS = {
  running: "tasks.subagentStatusRunning",
  done: "tasks.subagentStatusDone",
  failed: "tasks.subagentStatusFailed",
  stopped: "tasks.subagentStatusStopped",
} as const;

/**
 * The task's subagents, one card each: what it is for, how it is doing and what it used. Picking
 * one opens it (its answer, or its latest step while it runs) and narrows the terminal to its lines.
 */
function Subagents({ agents, focus, onFocus, now }: { agents: SubagentSummary[]; focus: string | null; onFocus: (id: string) => void; now: number }) {
  const colors = useColors();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const running = agents.filter((a) => a.status === "running").length;
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.head}>
        <Bot size={13} color={colors.muted} />
        <Text style={styles.agentsTitle}>
          {t("tasks.subagents", { count: agents.length })}
          {running > 0 && <Text style={{ color: colors.accent, fontWeight: "400" }}> · {t("tasks.subagentsRunning", { count: running })}</Text>}
        </Text>
      </View>
      {agents.map((a) => {
        const open = a.id === focus;
        const ms = a.ms ?? (a.status === "running" && a.startedAt !== undefined ? Math.max(0, now - a.startedAt) : undefined);
        const meta = [
          a.model,
          ms !== undefined ? formatDuration(ms, t, locale) : null,
          a.steps ? t("tasks.subagentSteps", { count: a.steps }) : null,
          a.tokens ? t("tasks.subagentTokens", { count: formatTokens(a.tokens, locale) }) : null,
        ].filter(Boolean);
        const detail = a.status === "running" ? (a.lastStep ? t("tasks.subagentNow", { step: a.lastStep }) : "") : a.answer;
        return (
          <Pressable
            key={a.id}
            accessibilityRole="button"
            accessibilityState={{ selected: open }}
            accessibilityLabel={`${a.label}, ${t(SUBAGENT_STATUS[a.status])}. ${a.purpose}`}
            onPress={() => onFocus(a.id)}
            style={[styles.agent, open && { borderColor: colors.accentLine, backgroundColor: colors.accentSoft }]}
          >
            <View style={styles.head}>
              <SubagentStatus status={a.status} />
              <Text style={styles.agentName}>{a.label}</Text>
              <Text style={[styles.agentPurpose, !a.purpose && { fontStyle: "italic", color: colors.subtle }]} numberOfLines={open ? undefined : 1}>
                {a.purpose || t("tasks.subagentNoPurpose")}
              </Text>
            </View>
            {meta.length > 0 && <Text style={[styles.meta, { paddingLeft: 21 }]}>{meta.join(" · ")}</Text>}
            {open && !!detail && <Text style={styles.agentDetail}>{detail}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

function SubagentStatus({ status }: { status: SubagentSummary["status"] }) {
  const colors = useColors();
  if (status === "running") return <Spinner size={13} color={colors.accent} />;
  if (status === "done") return <CircleCheck size={13} color={colors.ok} />;
  if (status === "stopped") return <CircleSlash size={13} color={colors.subtle} />;
  return <CircleAlert size={13} color={colors.bad} />;
}

/** Past this many characters or lines, a step shows folded with a toggle. */
const FOLD_CHARS = 280;
const FOLD_LINES = 3;

/**
 * One terminal line. A command shows after a prompt, without the shell wrapper the CLI ran it in;
 * an agent's step or message reads as prose; output stays monospace under its command.
 */
const TerminalRow = memo(function TerminalRow({ line, first, time }: { line: TerminalLine; first: boolean; time?: string }) {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const [open, setOpen] = useState(false);
  if (line.agent?.state) return <AgentRow line={line} first={first} time={time} />;
  if (line.compacted) return <CompactionRow line={line} first={first} />;
  const agent = line.agent;
  const step = line.tool ? line.text.replace(/^→ /, "") : null;
  const command = step?.startsWith("$ ") ? unwrapShell(step.slice(2)) : null;
  const text = command ?? step ?? line.text;
  const long = !!step && (text.length > FOLD_CHARS || text.split("\n").length > FOLD_LINES);
  const tone = line.stream === "stderr" ? colors.bad : step ? colors.fg : line.stream === "system" ? colors.subtle : colors.muted;
  return (
    <View
      style={[styles.line, step && !first ? { marginTop: 8 } : null, agent ? styles.sub : null]}
      accessibilityLabel={agent && step ? `${t("tasks.agentStep", { name: agent.label })}: ${text}` : undefined}
    >
      <Text style={[styles.out, styles.prompt, { color: command ? colors.accent : colors.subtle }]}>
        {command ? "$" : step ? "›" : " "}
      </Text>
      <View style={{ flex: 1, minWidth: 0 }}>
        {agent && step && <Text style={styles.agentLabel}>{agent.label}</Text>}
        <Text
          style={[step && !command ? styles.prose : styles.out, { color: tone }]}
          numberOfLines={long && !open ? FOLD_LINES : undefined}
        >
          {text}
        </Text>
        {long && (
          <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} hitSlop={6}>
            <Text style={styles.more}>{open ? t("tasks.showLess") : t("tasks.showMore")}</Text>
          </Pressable>
        )}
      </View>
      {time && <Text style={[styles.out, { color: colors.subtle }]}>{time}</Text>}
    </View>
  );
});

/** The CLI compacted its context: one quiet line, with the size it started from when known. */
function CompactionRow({ line, first }: { line: TerminalLine; first: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const { locale } = useI18n();
  const tokens = line.compacted?.tokens;
  const text = tokens ? t("tasks.compactedFrom", { tokens: formatTokens(tokens, locale) }) : t("tasks.compacted");
  return (
    <View style={[styles.line, { alignItems: "center" }, first ? null : { marginTop: 8 }]} accessibilityLabel={`${text}. ${t("tasks.compactedHint")}`}>
      <View style={styles.compactIcon}>
        <FoldVertical size={12} color={colors.subtle} />
      </View>
      <Text style={styles.compacted}>{text}</Text>
    </View>
  );
}

/** A subagent starting (with what it is for) or ending (with its answer, folded when long). */
function AgentRow({ line, first, time }: { line: TerminalLine; first: boolean; time?: string }) {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const [open, setOpen] = useState(false);
  const agent = line.agent!;
  const key = agent.state === "started" ? "tasks.agentStarted" : agent.state === "done" ? "tasks.agentDone" : "tasks.agentFailed";
  const text = line.text.trim();
  const long = text.length > FOLD_CHARS || text.split("\n").length > FOLD_LINES;
  const tone = agent.state === "failed" ? colors.bad : agent.state === "done" ? colors.ok : colors.accent;
  return (
    <View style={[styles.line, first ? null : { marginTop: 8 }]}>
      <View style={styles.agentIcon}>
        <Bot size={13} color={tone} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.prose, { color: agent.state === "failed" ? colors.bad : colors.fg, fontWeight: "500" }]}>
          {t(key, { name: agent.label })}
        </Text>
        {!!text && (
          <Text style={[styles.prose, { color: colors.muted }]} numberOfLines={long && !open ? FOLD_LINES : undefined}>
            {text}
          </Text>
        )}
        {long && (
          <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} hitSlop={6}>
            <Text style={styles.more}>{open ? t("tasks.showLess") : t("tasks.showMore")}</Text>
          </Pressable>
        )}
      </View>
      {time && <Text style={[styles.out, { color: colors.subtle }]}>{time}</Text>}
    </View>
  );
}

function StatusIcon({ status }: { status: Task["status"] }) {
  const colors = useColors();
  if (status === "running") return <Spinner size={14} color={colors.accent} />;
  if (status === "done") return <CircleCheck size={14} color={colors.ok} />;
  if (status === "cancelled") return <CircleSlash size={14} color={colors.subtle} />;
  return <CircleAlert size={14} color={colors.bad} />;
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    page: { padding: 16, gap: 14 },
    card: {
      gap: 8,
      padding: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
    },
    head: { flexDirection: "row", alignItems: "center", gap: 8 },
    toggle: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
    title: { flexShrink: 1, color: colors.fg, fontSize: 14, fontWeight: "600" },
    meta: { color: colors.subtle, fontSize: 12, fontVariant: ["tabular-nums"] },
    summary: { color: colors.muted, fontSize: 13, lineHeight: 19 },
    action: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 2 },
    link: { color: colors.accent, fontSize: 12, fontWeight: "500" },
    stop: { color: colors.muted, fontSize: 12 },
    note: { color: colors.muted, fontSize: 12, paddingLeft: 22 },
    terminal: {
      maxHeight: 420,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.console,
    },
    terminalBody: { paddingHorizontal: 10, paddingVertical: 8 },
    day: { gap: 14 },
    dayLabel: { color: colors.subtle, fontSize: 12, fontWeight: "500" },
    headline: { color: colors.muted, fontSize: 12.5, paddingLeft: 22 },
    line: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
    prompt: { width: 8 },
    agentsTitle: { color: colors.muted, fontSize: 12, fontWeight: "500" },
    agent: {
      gap: 2,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
    },
    agentName: { color: colors.fg, fontSize: 13, fontWeight: "600" },
    agentPurpose: { flex: 1, minWidth: 0, color: colors.muted, fontSize: 13 },
    agentDetail: {
      marginTop: 4,
      paddingTop: 6,
      paddingLeft: 21,
      borderTopWidth: 1,
      borderTopColor: colors.line,
      color: colors.fg,
      fontSize: 13,
      lineHeight: 19,
    },
    filter: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
    filterText: { color: colors.muted, fontSize: 12 },
    sub: { marginLeft: 6, paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: colors.line },
    agentLabel: { color: colors.accent, fontSize: 11, lineHeight: 15 },
    agentIcon: { width: 13, paddingTop: 3 },
    compactIcon: { width: 13 },
    compacted: { flex: 1, minWidth: 0, color: colors.subtle, fontSize: 12, lineHeight: 17 },
    out: { fontFamily: mono, fontSize: 11.5, lineHeight: 18, color: colors.muted },
    prose: { fontSize: 13, lineHeight: 19 },
    more: { color: colors.accent, fontSize: 12, marginTop: 2 },
    earlier: { alignSelf: "flex-start", marginBottom: 8 },
  }),
);
