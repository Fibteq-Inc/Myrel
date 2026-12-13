import type { Translate } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import { CLI_NAMES, type CliLimits, type CliLimitWindow, cliLogins, isNewerRunner, type Runner, type RunnerCli, type RunnerPairingCode, type RunnerStats, VISUAL_CHECK_DEPS_COMMAND } from "@myrel/protocol";
import { Check, Copy, Laptop, Monitor } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useFormat } from "../lib/format";
import { CliMark, cn } from "../lib/ui";

/** Green when connected, grey when not. */
export function OnlineDot({ online, className = "" }: { online: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-2 flex-none rounded-full ${online ? "bg-ok shadow-[0_0_0_3px_rgba(79,203,141,0.15)]" : "bg-offline"} ${className}`}
    />
  );
}

export function RunnerIcon({ runner, size = 18 }: { runner: Pick<Runner, "platform">; size?: number }) {
  // Laptops and desktops look alike to us; macOS gets the laptop, everything else the monitor.
  const Icon = runner.platform === "darwin" ? Laptop : Monitor;
  return <Icon size={size} aria-hidden="true" />;
}

export function lastSeen(runner: Runner, t: Translate): string {
  if (runner.online) return t("runners.online");
  if (!runner.lastSeenAt) return t("runners.neverConnected");
  const minutes = Math.round((Date.now() - new Date(runner.lastSeenAt).getTime()) / 60_000);
  if (minutes < 1) return t("runners.seenJustNow");
  if (minutes < 60) return t("runners.seenMinutesAgo", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t("runners.seenHoursAgo", { count: hours });
  return t("runners.offlineSince", { date: new Date(runner.lastSeenAt).toLocaleDateString() });
}

/** The CLIs the runner found, one row each with its logins and version; or why there are none. */
/**
 * The computer's CLIs with their versions. `extra`: more of a CLI's row (its update button and how
 * the update goes), laid out on the row's grid: a fourth column, and a second line under the name.
 */
export function CliList({ runner, extra }: { runner: Runner; extra?: (cli: RunnerCli) => ReactNode }) {
  const t = useT();
  if (runner.clis.length === 0) {
    return <p className="text-[13px] text-subtle">{runner.version ? t("runners.noCli") : t("runners.notConnectedYet")}</p>;
  }
  return (
    <ul className="flex flex-col divide-y divide-line">
      {runner.clis.map((c) => {
        return (
          <li
            key={c.id}
            className={cn(
              "grid items-center gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0",
              // The update buttons' column keeps one width, so the versions line up.
              extra ? "grid-cols-[auto_minmax(0,1fr)_auto_minmax(5.5rem,auto)]" : "grid-cols-[auto_minmax(0,1fr)_auto]",
            )}
          >
            <CliMark cli={c.id} size={26} tile />
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium">{CLI_NAMES[c.id]}</span>
            </span>
            <span className="flex-none font-mono text-xs text-subtle" title={c.version ?? undefined}>
              {cliVersion(c)}
            </span>
            {extra?.(c)}
          </li>
        );
      })}
    </ul>
  );
}

/** "2.1.308 (Claude Code)" or "codex-cli 0.163.0" → "2.1.308", "0.163.0". */
export function cliVersion(cli: RunnerCli): string | null {
  return cli.version?.match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)?.[0] ?? cli.version;
}

/** Windows the web app knows how to name; others are skipped. */
const LIMIT_KINDS = ["session", "weekly", "weekly_opus", "weekly_sonnet"] as const;
type LimitKind = (typeof LIMIT_KINDS)[number];
const isKnown = (w: CliLimitWindow): w is CliLimitWindow & { kind: LimitKind } =>
  (LIMIT_KINDS as readonly string[]).includes(w.kind);

/** CLIs that report subscription limits (Antigravity CLI does not). */
const LIMITED_CLIS = new Set<RunnerCli["id"]>(["claude", "codex"]);

/** A window's use now: one that has reset since the CLI reported it starts again from zero. */
function usedNow(w: CliLimitWindow): number | null {
  return w.resetsAt !== null && Date.parse(w.resetsAt) <= Date.now() ? 0 : w.usedPercent;
}

type LimitRow = { key: string; name: string; limits: CliLimits | undefined };

/** One row per login of each CLI that reports limits; a CLI with several logins names each one. */
function limitRows(runner: Runner, t: Translate): LimitRow[] {
  return runner.clis
    .filter((c) => LIMITED_CLIS.has(c.id))
    .flatMap((c) => {
      const logins = cliLogins(c);
      return logins.map((l) => ({
        key: `${c.id}@${l.account ?? ""}`,
        name: logins.length > 1 ? `${CLI_NAMES[c.id]} · ${l.name ?? t("cliPicker.ownLogin")}` : CLI_NAMES[c.id],
        limits: l.limits,
      }));
    });
}

/**
 * The subscription limits of the computer's CLIs, as each CLI last reported them (Claude Code during
 * runs from Myrel, Codex whenever it is used): one row per login, its windows side by side, when each
 * resets on hover. A CLI with several logins on the computer (`myrel-runner claude add`) shows each one's.
 */
export function CliLimitsList({ runner }: { runner: Runner }) {
  const t = useT();
  const format = useFormat();
  const rows = limitRows(runner, t);
  if (rows.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={t("runners.limitsTitle")}>
      <h3 className="text-xs text-subtle">{t("runners.limitsTitle")}</h3>
      <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-panel">
        {rows.map((c) => {
          const windows = (c.limits?.windows ?? []).filter(isKnown);
          return (
            <li key={c.key} className="grid gap-x-4 gap-y-2 px-3 py-2.5 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] sm:items-center">
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium" title={c.name}>
                  {c.name}
                </span>
                <span className="block truncate text-[11px] text-subtle">
                  {c.limits?.status === "limited" ? (
                    <span className="text-bad">{t("runners.limitReached")}</span>
                  ) : c.limits?.status === "warning" ? (
                    <span className="text-warn">{t("runners.limitWarning")}</span>
                  ) : c.limits ? (
                    <span title={format.dateTime(c.limits.at)}>{t("runners.limitsUpdated", { time: format.relative(c.limits.at) })}</span>
                  ) : null}
                </span>
              </span>
              {windows.length === 0 ? (
                <span className="text-xs text-subtle">{t("runners.limitsPending")}</span>
              ) : (
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-x-4 gap-y-2">
                  {windows.map((w) => (
                    <LimitCell key={w.kind} window={w} label={t(`runners.limit.${w.kind}`)} />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Memory this full is shown red, and a note says why it matters. */
export const MEMORY_LOW_PERCENT = 90;

/**
 * "CPU 41% · RAM 11.2/12 GB": the computer's latest sample in one line, for lists. `compact` drops
 * the words and rounds, "41% · 11/12 GB", for a pill next to a long computer name.
 */
export function usageSummary(stats: RunnerStats, t: Translate, format: ReturnType<typeof useFormat>, compact = false): string {
  return t(compact ? "runners.usage.summaryShort" : "runners.usage.summary", {
    cpu: stats.cpu.percent === undefined ? "–" : t("runners.usage.percent", { percent: Math.round(stats.cpu.percent) }),
    memory: format.bytesOf(stats.memory.total - stats.memory.available, stats.memory.total, compact),
  });
}

/** Whether the latest sample says memory is nearly full (shown in the warning colour). */
export function memoryLow(stats: RunnerStats): boolean {
  return stats.memory.total > 0 && (stats.memory.total - stats.memory.available) / stats.memory.total >= MEMORY_LOW_PERCENT / 100;
}

/**
 * How busy the computer is, as its runner measured it with its last ping (feature "stats", runner
 * 0.29.0): CPU, memory, swap and disk side by side, only while it is online, since a figure from
 * before it went away would mislead.
 */
export function RunnerUsage({ runner }: { runner: Runner }) {
  const t = useT();
  const format = useFormat();
  const stats = runner.online ? runner.stats : undefined;
  if (!stats) return null;
  const memoryUsed = stats.memory.total - stats.memory.available;
  const memoryPercent = percentOf(memoryUsed, stats.memory.total);
  const noSwap = stats.swap?.total === 0;
  return (
    <section className="flex flex-col gap-2" aria-label={t("runners.usageTitle")}>
      <h3 className="flex flex-wrap items-center gap-x-1.5 text-xs text-subtle">
        {t("runners.usageTitle")}
        <span aria-hidden="true">·</span>
        <span className="text-muted">{stats.tasks > 0 ? t("runners.usage.tasks", { count: stats.tasks }) : t("runners.usage.idle")}</span>
        <span className="ml-auto font-normal" title={format.dateTime(stats.at)}>
          {t("runners.usage.updated", { time: format.relative(stats.at) })}
        </span>
      </h3>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-2.5">
        <UsageTile
          label={t("runners.usage.cpu")}
          value={t("runners.usage.cores", { count: stats.cpu.cores })}
          percent={stats.cpu.percent ?? null}
        />
        <UsageTile
          label={t("runners.usage.memory")}
          value={t("runners.usage.ofTotal", { used: format.bytes(memoryUsed), total: format.bytes(stats.memory.total) })}
          percent={memoryPercent}
          note={memoryPercent !== null && memoryPercent >= MEMORY_LOW_PERCENT ? t("runners.usage.memoryLow") : noSwap && memoryPercent !== null && memoryPercent >= 70 ? t("runners.usage.noSwap") : undefined}
        />
        {stats.swap && stats.swap.total > 0 && (
          <UsageTile
            label={t("runners.usage.swap")}
            value={t("runners.usage.ofTotal", { used: format.bytes(stats.swap.used), total: format.bytes(stats.swap.total) })}
            percent={percentOf(stats.swap.used, stats.swap.total)}
          />
        )}
        {stats.disk && (
          <UsageTile
            label={t("runners.usage.disk")}
            value={t("runners.usage.free", { amount: format.bytes(stats.disk.free) })}
            percent={percentOf(stats.disk.total - stats.disk.free, stats.disk.total)}
            // A disk is usually quite full; only a nearly full one is worth a colour.
            warnAt={90}
            badAt={97}
          />
        )}
      </ul>
    </section>
  );
}

function percentOf(part: number, whole: number): number | null {
  return whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : null;
}

function barTone(percent: number | null, warnAt = 70, badAt = 90) {
  return percent === null ? "bg-edge" : percent >= badAt ? "bg-bad" : percent >= warnAt ? "bg-warn" : "bg-ok";
}

function Meter({ label, percent, tone }: { label: string; percent: number | null; tone: string }) {
  return (
    <span className="block h-1.5 overflow-hidden rounded-full bg-line" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
      <span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
    </span>
  );
}

function UsageTile({ label, value, percent, note, warnAt = 70, badAt = 90 }: { label: string; value: string; percent: number | null; note?: string; warnAt?: number; badAt?: number }) {
  const t = useT();
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-line bg-panel px-3 py-2.5 text-xs">
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate text-muted">{label}</span>
        <span className="flex-none tabular-nums text-fg">{percent === null ? "–" : t("runners.usage.percent", { percent: Math.round(percent) })}</span>
      </span>
      <Meter label={label} percent={percent} tone={barTone(percent, warnAt, badAt)} />
      <span className="truncate tabular-nums text-subtle">{value}</span>
      {note && <span className={`text-[11px] ${percent !== null && percent >= badAt ? "text-bad" : "text-warn"}`}>{note}</span>}
    </li>
  );
}

function LimitCell({ window: w, label }: { window: CliLimitWindow; label: string }) {
  const t = useT();
  const format = useFormat();
  const used = usedNow(w);
  const resets = w.resetsAt && Date.parse(w.resetsAt) > Date.now() ? t("runners.limitResets", { time: format.relative(w.resetsAt) }) : undefined;
  return (
    <li className="flex min-w-0 flex-col gap-1 text-xs" title={resets ? `${label} · ${resets}` : label}>
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate text-muted">{label}</span>
        <span className="flex-none tabular-nums text-fg">{used === null ? "–" : t("runners.usage.percent", { percent: Math.round(used) })}</span>
      </span>
      <Meter label={label} percent={used} tone={barTone(used)} />
    </li>
  );
}

/** Something about a computer worth a look, as a short label for the computer list. */
export type RunnerFlag = { key: string; tone: "accent" | "warn" | "bad"; text: string };

/**
 * What needs a look on this computer, worst first: a CLI login out of (or close to) its limit, memory
 * nearly full, a visual check's browser that cannot start, a newer myrel-runner.
 */
export function runnerFlags(runner: Runner, latest: string | null, t: Translate): RunnerFlag[] {
  const flags: RunnerFlag[] = [];
  if (runner.online) {
    for (const row of limitRows(runner, t)) {
      const top = Math.max(-1, ...(row.limits?.windows ?? []).filter(isKnown).map((w) => usedNow(w) ?? -1));
      if (row.limits?.status === "limited") flags.push({ key: row.key, tone: "bad", text: t("devices.flag.limitReached", { name: row.name }) });
      else if (top >= 90 || row.limits?.status === "warning") flags.push({ key: row.key, tone: "warn", text: t("devices.flag.limitNear", { name: row.name, percent: Math.round(Math.max(top, 0)) }) });
    }
    if (runner.stats && memoryLow(runner.stats)) {
      const used = percentOf(runner.stats.memory.total - runner.stats.memory.available, runner.stats.memory.total) ?? 0;
      flags.push({ key: "memory", tone: "bad", text: t("devices.flag.memory", { percent: Math.round(used) }) });
    }
  }
  if (runner.browser?.status === "missing-libs") flags.push({ key: "browser", tone: "warn", text: t("devices.flag.browser") });
  const state = runner.update?.state;
  if (state === "waiting" || state === "downloading" || state === "restarting") {
    flags.push({ key: "update", tone: "accent", text: t("devices.flag.updating") });
  } else if (latest && runner.version && isNewerRunner(latest, runner.version)) {
    flags.push({ key: "update", tone: state === "failed" || state === "rolled-back" ? "bad" : "accent", text: t("devices.flag.update", { version: latest }) });
  }
  return flags;
}

const FLAG_TONES: Record<RunnerFlag["tone"], string> = {
  accent: "border-accent-line bg-accent-soft text-accent",
  warn: "border-warn-line bg-warn-soft text-warn",
  bad: "border-bad-line bg-bad-soft text-bad",
};

export function FlagPill({ flag }: { flag: RunnerFlag }) {
  return (
    <span className={`inline-flex h-5 max-w-full items-center truncate rounded-full border px-2 text-[11px] ${FLAG_TONES[flag.tone]}`}>{flag.text}</span>
  );
}

/**
 * A computer whose runner said a visual check's browser cannot start there (Linux without
 * Chromium's system libraries): the one command its owner runs, with sudo, once.
 */
export function BrowserNotice({ runner }: { runner: Runner }) {
  const t = useT();
  if (runner.browser?.status !== "missing-libs") return null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2.5 text-[13px] text-body">
      <p>{t("devices.browserMissing")}</p>
      <Command>{VISUAL_CHECK_DEPS_COMMAND}</Command>
    </div>
  );
}

/** A shell command with a copy button. */
export function Command({ children }: { children: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-edge bg-rail py-1.5 pl-3 pr-1.5 font-mono text-[12.5px]">
      <span className="select-none text-subtle">$</span>
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-fg">{children}</code>
      <button
        type="button"
        aria-label={t("runners.copyCommand")}
        title={t("common.copy")}
        onClick={async () => {
          await navigator.clipboard?.writeText(children);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        className="flex size-7 flex-none items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
      >
        {copied ? <Check size={14} className="text-ok" /> : <Copy size={14} />}
      </button>
    </div>
  );
}

/** The steps to connect a computer, with the pairing code filled in. */
export function PairingSteps({ pairing, server }: { pairing: RunnerPairingCode; server: string }) {
  const t = useT();
  const left = useCountdown(pairing.expiresAt);
  const expiry = (
    <p className="text-xs text-subtle">
      {left > 0 ? t("runners.codeExpiresIn", { time: formatSeconds(left) }) : t("runners.codeExpired")}
    </p>
  );
  return (
    <ol className="flex flex-col gap-4">
      <Step n={1} title={t("runners.installStep")}>
        <Command>{`curl -fsSL ${server}/install.sh | sh -s -- ${pairing.code} --server ${server}`}</Command>
        {expiry}
        <p className="text-xs text-subtle">{t("runners.installBody")}</p>
        <details className="text-[13px]">
          <summary className="cursor-pointer select-none text-muted hover:text-fg">{t("runners.otherWays")}</summary>
          <div className="mt-3 flex flex-col gap-2">
            <span className="text-muted">{t("runners.step1")}</span>
            <Command>{`npx myrel-runner pair ${pairing.code} --server ${server}`}</Command>
            <span className="text-muted">{t("runners.step2")}</span>
            <Command>npx myrel-runner service install</Command>
            <p className="text-xs text-subtle">{t("runners.step2Body")}</p>
          </div>
        </details>
      </Step>
      <Step n={2} title={t("runners.step3")}>
        <p className="text-[13px] text-muted">
          {t("runners.step3Body")}
        </p>
      </Step>
    </ol>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 flex-none items-center justify-center rounded-full border border-edge bg-panel text-xs font-semibold text-muted">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="pt-0.5 font-medium">{title}</span>
        {children}
      </div>
    </li>
  );
}

function useCountdown(until: string) {
  const [left, setLeft] = useState(() => Math.max(0, Math.round((new Date(until).getTime() - Date.now()) / 1000)));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, Math.round((new Date(until).getTime() - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [until]);
  return left;
}

function formatSeconds(s: number) {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
