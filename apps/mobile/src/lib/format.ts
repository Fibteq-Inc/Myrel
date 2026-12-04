import { dateFormat, type Locale, type Translate } from "@myrel/i18n";
import type { RunnerStats } from "@myrel/protocol";

/**
 * One formatter per language and options, made once: building an Intl formatter costs far more than
 * using one (on Android, Hermes goes through Java for it), and a thread draws figures for every
 * message and every terminal line.
 */
const formatters = new Map<string, Intl.NumberFormat>();
function number(locale: Locale, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}${JSON.stringify(options ?? {})}`;
  let formatter = formatters.get(key);
  if (!formatter) formatters.set(key, (formatter = new Intl.NumberFormat(locale, options)));
  return formatter;
}
const compact = (locale: Locale) => number(locale, { notation: "compact", maximumFractionDigits: 1 });

export function formatTokens(n: number, locale: Locale) {
  return n < 10_000 ? number(locale).format(n) : compact(locale).format(n);
}

export function formatNumber(n: number, locale: Locale) {
  return number(locale).format(n);
}

export function formatPercent(share: number, locale: Locale) {
  return number(locale, { style: "percent", maximumFractionDigits: 0 }).format(share);
}

/** Tokens per second in words, a decimal only below 10; a dash when there is nothing to show. */
export function formatSpeed(perSecond: number | null, t: Translate, locale: Locale) {
  if (perSecond === null) return "–";
  return t("usage.speedValue", { value: number(locale, { maximumFractionDigits: perSecond < 10 ? 1 : 0 }).format(perSecond) });
}

/** A YYYY-MM-DD day as "Nov 3"; `month`: its month and year. */
export function formatDay(day: string, locale: Locale, month = false) {
  const options: Intl.DateTimeFormatOptions = month ? { month: "long", year: "numeric" } : { month: "short", day: "numeric" };
  return dateFormat(locale, { ...options, timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}

/** Micro-dollars as US dollars: cents precision, more for sub-cent amounts. */
export function formatCost(micros: number, locale: Locale) {
  const usd = micros / 1_000_000;
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${number(locale, { maximumFractionDigits: 4 }).format(usd)}`;
  if (usd >= 10_000) return `$${compact(locale).format(usd)}`;
  return `$${number(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd)}`;
}

export function formatDuration(ms: number, t: Translate, locale: Locale) {
  const s = ms / 1000;
  if (s < 60) return t("duration.seconds", { value: number(locale, { maximumFractionDigits: s < 10 ? 1 : 0 }).format(s) });
  const total = Math.round(s);
  if (total < 3600) return t("duration.minutes", { minutes: Math.floor(total / 60), seconds: total % 60 });
  return t("duration.hours", { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60) });
}

export function formatBytes(n: number, locale: Locale) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${number(locale, { maximumFractionDigits: 1 }).format(n / 1024)} KB`;
  return `${number(locale, { maximumFractionDigits: 1 }).format(n / 1024 / 1024)} MB`;
}

/**
 * Two byte figures with one unit, "9.1/16 GB": for a used-of-total summary. `compact` rounds figures
 * of 10 and more to whole numbers ("14/24 GB"), for a pill.
 */
export function formatBytesOf(used: number, total: number, locale: Locale, compact = false) {
  const GB = 1024 ** 3;
  const unit = total >= GB ? GB : 1024 ** 2;
  const digits = (n: number) => (n >= 100 || (compact && n >= 10) ? 0 : 1);
  const f = (n: number) => number(locale, { maximumFractionDigits: digits(n / unit) }).format(n / unit);
  return `${f(used)}/${f(total)} ${unit === GB ? "GB" : "MB"}`;
}

/**
 * "CPU 41% · RAM 11.2/12 GB": a computer's latest sample in one line, as on the web. `compact` drops
 * the words and rounds, "41% · 11/12 GB", for a pill next to a long computer name.
 */
export function usageSummary(stats: RunnerStats, t: Translate, locale: Locale, compact = false): string {
  return t(compact ? "runners.usage.summaryShort" : "runners.usage.summary", {
    cpu: stats.cpu.percent === undefined ? "–" : t("runners.usage.percent", { percent: Math.round(stats.cpu.percent) }),
    memory: formatBytesOf(stats.memory.total - stats.memory.available, stats.memory.total, locale, compact),
  });
}

/** Whether the latest sample says memory is nearly full (90 % or more used), as on the web. */
export function memoryLow(stats: RunnerStats): boolean {
  return stats.memory.total > 0 && (stats.memory.total - stats.memory.available) / stats.memory.total >= 0.9;
}

/** "accounts/fireworks/models/kimi-k2p6" reads as "kimi-k2p6". */
export function modelName(model: string) {
  return model.replace(/^accounts\/[^/]+\/models\//, "");
}

/** A local date and time, e.g. "Mon, Oct 20, 09:00": for when a routine runs. */
export function formatDateTime(iso: string, locale: Locale) {
  return dateFormat(locale, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

/** A weekday's name, 0 = Sunday. */
export function formatWeekday(day: number, locale: Locale) {
  // 2026-10-18 was a Sunday.
  return dateFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 9, 18 + (day % 7))));
}
