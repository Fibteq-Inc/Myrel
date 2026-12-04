import {
  buildRoutineEventSchedule,
  buildRoutineSchedule,
  compareIso,
  describeRoutineSchedule,
  previewNextRun,
  ROUTINE_ALERT_SOURCES,
  ROUTINE_EVENT_KINDS,
  ROUTINE_ISSUE_ACTIONS,
  ROUTINE_REPEATS,
  ROUTINE_SEVERITIES,
  ROUTINE_WEEKDAYS,
  type RoutineDraft,
  type RoutineEventFields,
  type RoutineRepeat,
  routinePatch,
  routineScheduleFields,
  toggleAlertSource,
  toggleIssueAction,
  toLocalDateTime,
} from "@myrel/client";
import type { Translate } from "@myrel/i18n";
import { useI18n, useT } from "@myrel/i18n/react";
import { type Routine, ROUTINE_EVENTS_PER_HOUR, type Thread } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Pause, Play } from "lucide-react-native";
import { memo, type ReactNode, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { formatDateTime, formatWeekday } from "../lib/format";
import { useSession } from "../lib/session";
import { makeStyles, mono, radius, useColors } from "../theme";
import { Option, Sheet } from "./cli-picker";
import { Notice, ValueRow } from "./settings-section";
import { Button, errorMessage, Input, useRelativeTime } from "./ui";

/** The Repeat choices' labels. */
const REPEAT_LABELS = {
  weekdays: "routines.repeatWeekdays",
  daily: "routines.repeatDaily",
  weekly: "routines.repeatWeekly",
  hourly: "routines.repeatHourly",
  once: "routines.repeatOnce",
  custom: "routines.repeatCustom",
  github: "routines.repeatGithub",
} as const satisfies Record<RoutineRepeat, string>;

type RoutineFormat = { dateTime: (iso: string) => string; weekday: (day: number) => string };

/** Dates and weekdays in the app's language, through the cached formatters. */
export function useRoutineFormat(): RoutineFormat {
  const { locale } = useI18n();
  return useMemo(() => ({ dateTime: (iso) => formatDateTime(iso, locale), weekday: (day) => formatWeekday(day, locale) }), [locale]);
}

/** Where a routine runs, in words: a thread by its title, or the project chat. */
export function routineWhere(r: Routine, titles: Record<string, string>, t: Translate): string {
  return r.target.kind === "thread" ? t("routines.inThread", { title: titles[r.target.threadId] ?? t("routines.aThread") }) : t("routines.inChat");
}

/** A routine's state in a line: paused, when it runs next or how often it ran, and when it last ran. */
export function routineStatus(r: Routine, t: Translate, format: RoutineFormat): string {
  const main = r.paused
    ? t("routines.paused")
    : r.schedule.kind === "event"
      ? t("routines.eventRuns", { count: r.runCount })
      : r.nextRunAt
        ? t("routines.nextRunAt", { date: format.dateTime(r.nextRunAt) })
        : t("routines.finished");
  return r.lastRunAt ? `${main} · ${t("routines.lastRanAt", { date: format.dateTime(r.lastRunAt) })}` : main;
}

/**
 * One routine in the list: its name, schedule, where it runs and its state. A tap opens it; the
 * button pauses or resumes it in place. Archived one-offs cannot be paused.
 */
export const RoutineRow = memo(function RoutineRow({
  routine: r,
  where,
  finished,
  first,
  onOpen,
  onTogglePause,
}: {
  routine: Routine;
  where: string;
  finished: boolean;
  first: boolean;
  onOpen: (id: string) => void;
  onTogglePause: (r: Routine) => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const format = useRoutineFormat();
  const dim = r.paused || finished;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("routines.edit")}: ${r.name}`}
      onPress={() => onOpen(r.id)}
      style={({ pressed }) => [styles.row, !first && styles.divider, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={[styles.name, dim && { color: colors.muted }]} numberOfLines={1}>
          {r.name}
        </Text>
        <Text style={styles.meta} numberOfLines={2}>
          {`${describeRoutineSchedule(r.schedule, t, format)} · ${where}`}
        </Text>
        <Text style={styles.status} numberOfLines={1}>
          {routineStatus(r, t, format)}
        </Text>
      </View>
      {!finished && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${r.paused ? t("routines.resume") : t("routines.pause")}: ${r.name}`}
          hitSlop={8}
          onPress={() => onTogglePause(r)}
          style={({ pressed }) => [styles.iconButton, pressed && { backgroundColor: colors.hover }]}
        >
          {r.paused ? <Play size={16} color={colors.muted} /> : <Pause size={16} color={colors.muted} />}
        </Pressable>
      )}
      <ChevronRight size={16} color={colors.subtle} />
    </Pressable>
  );
});

type SheetKind = "repeat" | "event" | "day" | "repo" | "severity" | "where";

/** Tomorrow at 09:00 on this device's clock, as the one-off field shows it: a start to edit. */
function tomorrowMorning(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return toLocalDateTime(d.toISOString()).replace("T", " ");
}

/**
 * Creates a routine, or edits one when `routine` is given, with the web form's fields and checks: its
 * fields start from the routine's values and saving sends only what changed. An edit keeps its
 * schedule (and time zone) until one of the schedule fields is touched.
 */
export function RoutineForm({
  projectId,
  routine,
  threads,
  onSaved,
}: {
  projectId: string;
  routine?: Routine;
  threads: Thread[];
  onSaved: () => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const format = useRoutineFormat();
  const { api, server } = useSession();
  const [initial] = useState(() => routineScheduleFields(routine?.schedule));
  const [name, setName] = useState(routine?.name ?? "");
  const [prompt, setPrompt] = useState(routine?.prompt ?? "");
  const [repeat, setRepeat] = useState<RoutineRepeat>(initial.repeat);
  const [time, setTime] = useState(initial.time);
  const [weekday, setWeekday] = useState(initial.weekday);
  const [cron, setCron] = useState(initial.cron);
  const [at, setAt] = useState(initial.at.replace("T", " "));
  const [target, setTarget] = useState(routine?.target.kind === "thread" ? routine.target.threadId : "");
  const [ev, setEv] = useState<RoutineEventFields>(initial.event);
  const [scheduleTouched, setScheduleTouched] = useState(!routine);
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const repos = useQuery({
    queryKey: ["projects", server, projectId, "repos"],
    queryFn: () => api.listProjectRepos(projectId),
    enabled: repeat === "github",
  }).data;

  const touch =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setScheduleTouched(true);
    };
  const setEvent = (patch: Partial<RoutineEventFields>) => {
    setEv((f) => ({ ...f, ...patch }));
    setScheduleTouched(true);
  };
  const pickRepeat = (next: RoutineRepeat) => {
    touch(setRepeat)(next);
    if (next === "once" && !at.trim()) setAt(tomorrowMorning());
    setSheet(null);
  };

  // A repository picked before the list loaded, or the project's only one.
  const repo = ev.repo || (repos?.length === 1 ? repos[0]!.fullName : "");
  const schedule = scheduleTouched
    ? repeat === "github"
      ? buildRoutineEventSchedule({ ...ev, repo })
      : buildRoutineSchedule({ repeat, time, weekday, cron, at, timezone: initial.timezone })
    : null;
  const preview = scheduleTouched && schedule?.kind !== "event" ? previewNextRun(schedule) : (routine?.nextRunAt ?? null);
  const ready = !scheduleTouched || (repeat === "github" ? !!schedule : !!preview);
  const filled = !!name.trim() && !!prompt.trim();

  const hint =
    repeat === "github"
      ? `${t("routines.eventHint", { count: ROUTINE_EVENTS_PER_HOUR })}${ev.event === "security_alert" ? ` ${t("routines.securityHint")}` : ""}`
      : routine && !scheduleTouched
        ? routine.paused
          ? t("routines.paused")
          : preview
            ? t("routines.nextRunAt", { date: format.dateTime(preview) })
            : t("routines.finished")
        : preview
          ? t(routine ? "routines.nextRunZone" : "routines.firstRun", { date: format.dateTime(preview), zone: initial.timezone })
          : t("routines.never");

  const titles = useMemo(() => Object.fromEntries(threads.map((th) => [th.id, th.title])), [threads]);
  const where = target ? t("routines.targetThread", { title: titles[target] ?? t("routines.aThread") }) : t("routines.targetChat");

  async function submit() {
    if (scheduleTouched && !schedule) return setError(t(repeat === "github" ? "routines.eventIncomplete" : "routines.pickTime"));
    const draft: RoutineDraft = {
      name: name.trim(),
      prompt: prompt.trim(),
      target: target ? { kind: "thread", threadId: target } : { kind: "coordinator" },
      schedule: schedule ?? routine!.schedule,
    };
    setBusy(true);
    setError(null);
    try {
      if (routine) {
        const patch = routinePatch(routine, draft, schedule);
        if (Object.keys(patch).length) await api.updateRoutine(projectId, routine.id, patch);
      } else {
        await api.createRoutine(projectId, draft);
      }
      onSaved();
    } catch (err) {
      setError(errorMessage(err, t("common.error")));
    } finally {
      setBusy(false);
    }
  }

  const repoOptions = repos?.map((r) => r.fullName) ?? [];
  if (repo && !repoOptions.includes(repo)) repoOptions.unshift(repo);

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 10 }}>
        <Input
          placeholder={t("routines.namePlaceholder")}
          accessibilityLabel={t("routines.namePlaceholder")}
          value={name}
          onChangeText={setName}
          maxLength={120}
          autoCapitalize="sentences"
          autoCorrect
        />
        <Input
          placeholder={t("routines.promptPlaceholder")}
          accessibilityLabel={t("routines.promptPlaceholder")}
          value={prompt}
          onChangeText={setPrompt}
          maxLength={8000}
          multiline
          autoCapitalize="sentences"
          autoCorrect
          style={styles.prompt}
        />
      </View>

      <View style={{ gap: 8 }}>
        <View style={styles.card}>
          <ValueRow label={t("routines.repeat")} value={t(REPEAT_LABELS[repeat])} onPress={() => setSheet("repeat")} />
          {repeat === "github" && <ValueRow label={t("routines.event")} value={t(`routines.event.${ev.event}`)} onPress={() => setSheet("event")} />}
          {repeat === "weekly" && <ValueRow label={t("routines.day")} value={format.weekday(weekday)} onPress={() => setSheet("day")} />}
          {(repeat === "daily" || repeat === "weekdays" || repeat === "weekly") && (
            <Field label={t("routines.time")}>
              <Input
                accessibilityLabel={t("routines.time")}
                value={time}
                onChangeText={touch(setTime)}
                placeholder="09:00"
                keyboardType="numbers-and-punctuation"
                maxLength={5}
              />
            </Field>
          )}
          {repeat === "once" && (
            <Field label={t("routines.dateTime")} hint={t("routines.dateTimeHint")}>
              <Input
                accessibilityLabel={t("routines.dateTime")}
                value={at}
                onChangeText={touch(setAt)}
                placeholder="2026-12-31 09:00"
                keyboardType="numbers-and-punctuation"
                maxLength={19}
              />
            </Field>
          )}
          {repeat === "custom" && (
            <Field label={t("routines.cron")}>
              <Input accessibilityLabel={t("routines.cron")} value={cron} onChangeText={touch(setCron)} placeholder="0 9 * * 1-5" style={{ fontFamily: mono }} />
            </Field>
          )}
          {repeat === "github" && (
            <>
              {repos?.length === 0 && !repo ? (
                <Notice>{t("routines.noRepos")}</Notice>
              ) : (
                <ValueRow label={t("routines.repo")} value={repo || t("routines.pickRepo")} onPress={() => setSheet("repo")} />
              )}
              {(ev.event === "ci_failed" || ev.event === "pull_opened") && (
                <Field label={t("routines.branch")}>
                  <Input
                    accessibilityLabel={t("routines.branch")}
                    placeholder={t(ev.event === "ci_failed" ? "routines.branchCi" : "routines.branchPull")}
                    value={ev.branch}
                    onChangeText={(branch) => setEvent({ branch })}
                    maxLength={255}
                  />
                </Field>
              )}
              {ev.event === "comment_mention" && (
                <Field label={t("routines.phrase")}>
                  <Input
                    accessibilityLabel={t("routines.phrase")}
                    placeholder={t("routines.phrasePlaceholder")}
                    value={ev.phrase}
                    onChangeText={(phrase) => setEvent({ phrase })}
                    maxLength={100}
                  />
                </Field>
              )}
              {ev.event === "issue" && (
                <>
                  <Field label={t("routines.issueActions")}>
                    <View style={styles.chips}>
                      {ROUTINE_ISSUE_ACTIONS.map((a) => {
                        const on = ev.issueActions.includes(a);
                        return (
                          <Pressable
                            key={a}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: on }}
                            onPress={() => setEvent({ issueActions: toggleIssueAction(ev.issueActions, a, !on) })}
                            style={[styles.chip, on && styles.chipOn]}
                          >
                            <Text style={[styles.chipText, on && { color: colors.fg }]}>{t(`routines.issue.${a}`)}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </Field>
                  <Field label={t("routines.label")}>
                    <Input
                      accessibilityLabel={t("routines.label")}
                      placeholder={t("routines.labelPlaceholder")}
                      value={ev.label}
                      onChangeText={(label) => setEvent({ label })}
                      maxLength={100}
                    />
                  </Field>
                  <Field label={t("routines.assignee")}>
                    <Input
                      accessibilityLabel={t("routines.assignee")}
                      placeholder={t("routines.assigneePlaceholder")}
                      value={ev.assignee}
                      onChangeText={(assignee) => setEvent({ assignee })}
                      maxLength={39}
                    />
                  </Field>
                </>
              )}
              {ev.event === "security_alert" && (
                <>
                  <ValueRow
                    label={t("routines.severity")}
                    value={ev.minSeverity ? t("routines.severityFrom", { severity: t(`routines.severity.${ev.minSeverity}`) }) : t("routines.severityAll")}
                    onPress={() => setSheet("severity")}
                  />
                  <Field label={t("routines.alertSources")}>
                    <View style={styles.chips}>
                      {ROUTINE_ALERT_SOURCES.map((a) => {
                        const on = ev.alertSources.includes(a);
                        return (
                          <Pressable
                            key={a}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: on }}
                            onPress={() => setEvent({ alertSources: toggleAlertSource(ev.alertSources, a, !on) })}
                            style={[styles.chip, on && styles.chipOn]}
                          >
                            <Text style={[styles.chipText, on && { color: colors.fg }]}>{t(`routines.alertSource.${a}`)}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </Field>
                </>
              )}
              <Field label={t("routines.onlyIf")}>
                <Input
                  accessibilityLabel={t("routines.onlyIf")}
                  placeholder={t("routines.onlyIfPlaceholder")}
                  value={ev.onlyIf}
                  onChangeText={(onlyIf) => setEvent({ onlyIf })}
                  maxLength={500}
                  autoCapitalize="sentences"
                />
              </Field>
            </>
          )}
        </View>
        <Text style={styles.hint}>{hint}</Text>
      </View>

      <View style={styles.card}>
        <ValueRow label={t("routines.where")} value={where} onPress={() => setSheet("where")} />
      </View>

      {error && <Notice tone="bad">{error}</Notice>}
      <Button pending={busy} disabled={!filled || !ready} onPress={() => void submit()}>
        {routine ? t("routines.save") : t("routines.create")}
      </Button>

      <Sheet open={sheet === "repeat"} onClose={() => setSheet(null)} title={t("routines.repeat")}>
        {ROUTINE_REPEATS.map((r) => (
          <Option key={r} kind="radio" checked={repeat === r} title={t(REPEAT_LABELS[r])} onPress={() => pickRepeat(r)} />
        ))}
      </Sheet>
      <Sheet open={sheet === "event"} onClose={() => setSheet(null)} title={t("routines.event")}>
        {ROUTINE_EVENT_KINDS.map((k) => (
          <Option
            key={k}
            kind="radio"
            checked={ev.event === k}
            title={t(`routines.event.${k}`)}
            onPress={() => {
              setEvent({ event: k });
              setSheet(null);
            }}
          />
        ))}
      </Sheet>
      <Sheet open={sheet === "day"} onClose={() => setSheet(null)} title={t("routines.day")}>
        {ROUTINE_WEEKDAYS.map((d) => (
          <Option
            key={d}
            kind="radio"
            checked={weekday === d}
            title={format.weekday(d)}
            onPress={() => {
              touch(setWeekday)(d);
              setSheet(null);
            }}
          />
        ))}
      </Sheet>
      <Sheet open={sheet === "severity"} onClose={() => setSheet(null)} title={t("routines.severity")}>
        {(["", ...ROUTINE_SEVERITIES.slice(1)] as const).map((s) => (
          <Option
            key={s || "all"}
            kind="radio"
            checked={ev.minSeverity === s}
            title={s ? t("routines.severityFrom", { severity: t(`routines.severity.${s}`) }) : t("routines.severityAll")}
            onPress={() => {
              setEvent({ minSeverity: s });
              setSheet(null);
            }}
          />
        ))}
      </Sheet>
      <Sheet open={sheet === "repo"} onClose={() => setSheet(null)} title={t("routines.repo")}>
        <ScrollView style={{ flexShrink: 1 }}>
          {repoOptions.map((r) => (
            <Option
              key={r}
              kind="radio"
              checked={repo === r}
              title={r}
              onPress={() => {
                setEvent({ repo: r });
                setSheet(null);
              }}
            />
          ))}
        </ScrollView>
      </Sheet>
      <ThreadSheet
        open={sheet === "where"}
        threads={threads}
        value={target}
        onChange={(id) => {
          setTarget(id);
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
      />
    </View>
  );
}

/** A labelled field inside the form's card, with an optional hint under it. */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {children}
      {hint && <Text style={styles.hint}>{hint}</Text>}
    </View>
  );
}

/**
 * Picks where a routine runs, as the web's thread picker: the project chat ("") or one of the
 * project's threads, most recently active first, with a search box.
 */
function ThreadSheet({
  open,
  threads,
  value,
  onChange,
  onClose,
}: {
  open: boolean;
  threads: Thread[];
  value: string;
  onChange: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const styles = useStyles();
  const relativeTime = useRelativeTime();
  const [query, setQuery] = useState("");
  const options = useMemo(() => {
    if (!open) return [];
    const q = query.trim().toLocaleLowerCase();
    return threads.filter((th) => !q || th.title.toLocaleLowerCase().includes(q)).sort((a, b) => compareIso(b.updatedAt, a.updatedAt));
  }, [open, threads, query]);
  const close = () => {
    setQuery("");
    onClose();
  };
  const pick = (id: string) => {
    setQuery("");
    onChange(id);
  };
  return (
    <Sheet open={open} onClose={close} title={t("routines.where")}>
      <Input placeholder={t("routines.searchThreads")} accessibilityLabel={t("routines.searchThreads")} value={query} onChangeText={setQuery} />
      <ScrollView style={styles.threadList} keyboardShouldPersistTaps="handled">
        {!query.trim() && <Option kind="radio" wrap checked={!value} title={t("routines.targetChat")} onPress={() => pick("")} />}
        {options.map((th) => (
          <Option key={th.id} kind="radio" checked={value === th.id} title={th.title} note={relativeTime(th.updatedAt)} onPress={() => pick(th.id)} />
        ))}
        {query.trim() && !options.length && <Text style={styles.empty}>{t("routines.noThreadMatch")}</Text>}
      </ScrollView>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
    divider: { borderTopWidth: 1, borderTopColor: colors.line },
    name: { color: colors.fg, fontSize: 15, fontWeight: "500" },
    meta: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    status: { color: colors.subtle, fontSize: 12 },
    iconButton: { width: 34, height: 34, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
    card: { gap: 4, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, paddingHorizontal: 14, paddingVertical: 6 },
    field: { gap: 6, paddingVertical: 8 },
    label: { color: colors.subtle, fontSize: 13 },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    prompt: { minHeight: 110, paddingTop: 12, paddingBottom: 12, textAlignVertical: "top" },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.edge, backgroundColor: colors.panel, paddingHorizontal: 12, paddingVertical: 8, minHeight: 40, justifyContent: "center" },
    chipOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
    chipText: { color: colors.body, fontSize: 14 },
    threadList: { maxHeight: 360, flexGrow: 0 },
    empty: { color: colors.subtle, fontSize: 14, paddingHorizontal: 8, paddingVertical: 12 },
  }),
);
