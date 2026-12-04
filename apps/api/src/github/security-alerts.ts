import { SecurityAlertSeverity, type SecurityAlertSource } from "@myrel/protocol";
import { wrapExternal } from "../agents/external";
import { GithubError, type GithubEnv, githubFetch } from "./app";
import { projectRepoToken } from "./store";

/**
 * The thread agent's repo_security_alerts tool: a connected repository's open Dependabot and code
 * scanning alerts, read with tokens made for the one call on the server (vulnerability_alerts or
 * security_events, read only), never the turn's token, which keeps neither permission. Alerts are not
 * public even on a public repository, so this is the only way an agent sees them.
 *
 * Secret scanning is left out on purpose: its API returns each leaked secret in plain text, which
 * would reach the prompt, the logs and the model's provider.
 *
 * What reaches the agent is GitHub's data (advisory titles, rule descriptions, alert messages about
 * the default branch's code), so it comes as an <external trust="github"> block: data, marking the
 * thread only when it looks like it tries to steer. Advisory descriptions are not passed on; the
 * agent opens the alert's page when it needs more.
 */

type AlertsEnv = GithubEnv & { DB: D1Database };

const ALERT_SEVERITIES = SecurityAlertSeverity.options;
type AlertSeverity = SecurityAlertSeverity;
type AlertSource = SecurityAlertSource;

/** The fields of a Dependabot alert Myrel reads; the webhook's `alert` has the same shape. */
export type DependabotAlert = {
  number: number;
  state?: string;
  html_url: string;
  created_at: string;
  dependency?: {
    package?: { ecosystem?: string; name?: string };
    manifest_path?: string;
    scope?: string | null;
    relationship?: string | null;
  };
  security_advisory?: { ghsa_id?: string; cve_id?: string | null; summary?: string; severity?: string };
  security_vulnerability?: {
    severity?: string;
    vulnerable_version_range?: string;
    first_patched_version?: { identifier?: string } | null;
  };
};

/** The fields of a code scanning alert Myrel reads; the webhook's `alert` has the same shape. */
export type CodeScanningAlert = {
  number: number;
  state?: string;
  html_url: string;
  created_at: string;
  rule?: { id?: string; name?: string; description?: string; severity?: string | null; security_severity_level?: string | null };
  tool?: { name?: string };
  most_recent_instance?: { ref?: string; location?: { path?: string; start_line?: number }; message?: { text?: string } };
};

const PERMISSION: Record<AlertSource, { key: "vulnerability_alerts" | "security_events"; label: string; what: string }> = {
  dependabot: { key: "vulnerability_alerts", label: "Dependabot alerts", what: "Dependabot alerts" },
  code_scanning: { key: "security_events", label: "Code scanning alerts", what: "code scanning alerts" },
};

const MAX_TEXT = 300;

function cut(text: string | undefined | null, max = MAX_TEXT): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** Severity of a code scanning alert: its security level when the rule has one, else from error/warning/note. */
export function codeScanningSeverity(a: Pick<CodeScanningAlert, "rule">): AlertSeverity {
  const level = a.rule?.security_severity_level;
  if (level && (ALERT_SEVERITIES as readonly string[]).includes(level)) return level as AlertSeverity;
  return a.rule?.severity === "error" ? "medium" : "low";
}

export function dependabotSeverity(a: Pick<DependabotAlert, "security_vulnerability" | "security_advisory">): AlertSeverity {
  const s = (a.security_vulnerability?.severity ?? a.security_advisory?.severity ?? "low").toLowerCase();
  return s === "moderate" ? "medium" : (ALERT_SEVERITIES as readonly string[]).includes(s) ? (s as AlertSeverity) : "low";
}

export function atLeast(severity: AlertSeverity, min?: AlertSeverity): boolean {
  return !min || ALERT_SEVERITIES.indexOf(severity) >= ALERT_SEVERITIES.indexOf(min);
}

export function dependabotLine(a: DependabotAlert): string {
  const dep = a.dependency ?? {};
  const vuln = a.security_vulnerability ?? {};
  const adv = a.security_advisory ?? {};
  const how = [dep.package?.ecosystem, dep.relationship, dep.scope].filter(Boolean).join(", ");
  const ids = [adv.ghsa_id, adv.cve_id].filter(Boolean).join(" / ");
  return [
    `Dependabot #${a.number} ${dependabotSeverity(a)}`,
    `${dep.package?.name ?? "?"}${how ? ` (${how})` : ""}`,
    dep.manifest_path ?? "?",
    `vulnerable ${vuln.vulnerable_version_range ?? "?"}`,
    vuln.first_patched_version?.identifier ? `first fixed in ${vuln.first_patched_version.identifier}` : "no fixed version yet",
    ids,
    `"${cut(adv.summary, 200)}"`,
    `opened ${a.created_at.slice(0, 10)}`,
    a.html_url,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function codeScanningLine(a: CodeScanningAlert): string {
  const at = a.most_recent_instance?.location;
  return [
    `Code scanning #${a.number} ${codeScanningSeverity(a)}`,
    `${a.tool?.name ?? "?"} ${a.rule?.id ?? "?"}`,
    at?.path ? `${at.path}${at.start_line ? `:${at.start_line}` : ""}` : "",
    `"${cut(a.rule?.description, 200)}"`,
    a.most_recent_instance?.message?.text ? `message: "${cut(a.most_recent_instance.message.text)}"` : "",
    `opened ${a.created_at.slice(0, 10)}`,
    a.html_url,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Why one kind of alert could not be read, in words the agent can pass on. */
function unreadable(source: AlertSource, repo: string, err: unknown): string {
  const p = PERMISSION[source];
  if (err instanceof GithubError && err.status === 422) {
    return `Could not read ${p.what}: Myrel's GitHub App has no "${p.label}: Read" permission on ${repo}. The app's owner adds it under Permissions & events on GitHub and the installation's owner accepts the change.`;
  }
  if (err instanceof GithubError && (err.status === 403 || err.status === 404)) {
    const off = /disabled|not enabled|no analysis|advanced security/i.test(err.message);
    return off
      ? `Could not read ${p.what}: they are turned off for ${repo} (Settings › Code security on GitHub).`
      : `Could not read ${p.what} of ${repo}: GitHub refused (${err.status}). The installation may not have accepted the "${p.label}: Read" permission yet.`;
  }
  console.warn("reading security alerts failed", source, repo, err);
  return `Could not read ${p.what} of ${repo}: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}.`;
}

export type SecurityAlertsOpts = { source?: AlertSource | "all"; minSeverity?: AlertSeverity; limit?: number };
export type SecurityAlertsRead = { text: string; external: string | null };

async function read<T>(env: AlertsEnv, projectId: string, repo: string, source: AlertSource, path: string) {
  const { token, repo: r } = await projectRepoToken(env, projectId, repo, { [PERMISSION[source].key]: "read", metadata: "read" });
  return { r, alerts: await githubFetch<T[]>(token, `/repos/${r.fullName}/${path}`) };
}

/** For the agent: open alerts, most severe first, as one <external trust="github"> block. */
export async function readSecurityAlerts(env: AlertsEnv, projectId: string, repo: string, opts: SecurityAlertsOpts = {}): Promise<SecurityAlertsRead> {
  const source = opts.source ?? "all";
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 100);
  let fullName = repo;
  const items: { severity: AlertSeverity; line: string }[] = [];
  const problems: string[] = [];
  const counts: string[] = [];

  if (source !== "code_scanning") {
    try {
      const { r, alerts } = await read<DependabotAlert>(env, projectId, repo, "dependabot", `dependabot/alerts?state=open&per_page=${limit}`);
      fullName = r.fullName;
      const shown = alerts.filter((a) => atLeast(dependabotSeverity(a), opts.minSeverity));
      counts.push(`${shown.length} Dependabot`);
      items.push(...shown.map((a) => ({ severity: dependabotSeverity(a), line: dependabotLine(a) })));
    } catch (err) {
      if (err instanceof Error && err.message.includes("is not connected to this project")) throw err;
      problems.push(unreadable("dependabot", repo, err));
    }
  }
  if (source !== "dependabot") {
    try {
      const { r, alerts } = await read<CodeScanningAlert>(env, projectId, repo, "code_scanning", `code-scanning/alerts?state=open&per_page=${limit}`);
      fullName = r.fullName;
      const shown = alerts.filter((a) => atLeast(codeScanningSeverity(a), opts.minSeverity));
      counts.push(`${shown.length} code scanning`);
      items.push(...shown.map((a) => ({ severity: codeScanningSeverity(a), line: codeScanningLine(a) })));
    } catch (err) {
      if (err instanceof Error && err.message.includes("is not connected to this project")) throw err;
      problems.push(unreadable("code_scanning", repo, err));
    }
  }

  items.sort((a, b) => ALERT_SEVERITIES.indexOf(b.severity) - ALERT_SEVERITIES.indexOf(a.severity));
  const filter = opts.minSeverity ? ` at ${opts.minSeverity} or above` : "";
  const parts: string[] = [];
  if (counts.length) parts.push(`Open alerts in ${fullName}${filter}: ${counts.join(", ")}.`);
  let external: string | null = null;
  if (items.length) {
    const wrapped = wrapExternal({ source: "github-security-alerts", ref: fullName, trust: "github" }, items.map((i) => i.line).join("\n"));
    parts.push(wrapped.text);
    if (wrapped.taints) external = `github-security-alerts:${fullName}`;
    parts.push(
      "Fix by moving each package to at least its first fixed version (a lockfile refresh, the parent package's update or a pnpm override), not to the newest release, and add no new packages. Alerts that cannot be fixed on this side: say why; a person dismisses them on GitHub.",
    );
  }
  parts.push(...problems);
  return { text: parts.join("\n\n"), external };
}
