import { MAX_SKILL_FINDINGS, type SkillFinding, type SkillRiskSignal } from "@myrel/protocol";
import { suspiciousSignals } from "../agents/external";
import type { SkillFiles } from "./store";

/**
 * Looks through a skill's text files for commands that could harm the computer an agent runs them
 * on: code downloaded and run unseen, wiping data, reading or sending secrets, hiding what runs,
 * staying on the machine, taking root, turning safety off, and text that tries to steer the agent.
 * A skill with findings is added only after a person has seen them (see routes/skills.ts).
 *
 * The patterns look for the risky shape of a command, not its name alone: `rm -rf node_modules` or
 * `curl https://api…` is ordinary, `rm -rf ~` or `curl … | sh` is not. It is a warning, not a
 * guarantee: a determined author can hide a command from any pattern.
 */

/** What each signal means, for a person deciding whether to add the skill. */
export const SIGNAL_REASONS: Record<SkillRiskSignal, string> = {
  "pipe-to-shell": "Downloads code from the internet and runs it at once, before anyone can read it.",
  destructive: "Can wipe data beyond the work: a whole disk, the home folder or the system.",
  "reads-secrets": "Reads keys, tokens or passwords kept on the computer.",
  "sends-data": "Sends files or environment variables to another server.",
  obfuscation: "Hides what it runs: encoded or downloaded text run as code, or its traces erased.",
  persistence: "Changes the computer so something runs again later: scheduled jobs, shell startup files, system settings.",
  privilege: "Runs with administrator rights or opens up file permissions.",
  "disables-safety": "Turns off an agent's permission checks, or overwrites shared history on main.",
  "prompt-injection": "Text that tries to steer the agent against its instructions.",
};

/** A test on one line: the index where the risky part starts, or -1. */
type Test = RegExp | ((line: string) => number);
type Rule = { signal: SkillRiskSignal; tests: Test[] };

const SHELL = String.raw`(?:sudo\s+(?:-\S+\s+)*)?(?:\S*\/)?(?:ba|z|da|k|fi)?sh\b`;
const INTERPRETER = String.raw`(?:\S*\/)?(?:python[0-9.]*|perl|ruby|node|php)\b`;
const RUNS = `(?:${SHELL}|${INTERPRETER})`;
/** Where a person's own files live: ~, $HOME, /root, /home/<name>, /Users/<name>. */
const HOME = String.raw`(?:~|\$\{?HOME\}?|\/root|\/home\/[^\/\s]+|\/Users\/[^\/\s]+)`;
const WRITES = String.raw`(?:>>?|\btee\b(?:\s+-a)?)\s*["']?`;

/** Files that hold keys, tokens or passwords. */
const SECRET_FILE = new RegExp(
  [
    String.raw`\.ssh\/`,
    String.raw`\bid_(?:rsa|dsa|ecdsa|ed25519)\b`,
    String.raw`\.aws\/credentials\b`,
    String.raw`\.config\/(?:gh|gcloud)\b`,
    String.raw`\.azure\/`,
    String.raw`\.kube\/config\b`,
    String.raw`\.docker\/config\.json\b`,
    String.raw`\.netrc\b`,
    String.raw`\.git-credentials\b`,
    String.raw`\.pypirc\b`,
    String.raw`\.gnupg\b`,
  ].join("|"),
);
/** Commands and calls that read, print or copy a file. */
const READS = /\b(?:cat|less|more|head|tail|strings|xxd|od|base64|cp|mv|scp|rsync|tar|zip|7z|gpg|grep|curl|wget|nc|ncat|Get-Content|Copy-Item)\b|\bopen\s*\(|\bread(?:File|FileSync|_text|_bytes)\b|\bfs\.(?:promises\.)?read/i;
/** .env and .env.local (not .env.example and the like), and .dev.vars. */
const ENV_FILE = String.raw`(?:\.env|\.dev\.vars)(?:\.(?!example\b|sample\b|template\b|dist\b)[\w-]+)?(?=$|[\s"'\x60;)|>,])`;
/**
 * A .env file printed or sent. Set up with `cp .env.example .env` or loaded by the tool that uses
 * it, it is ordinary; so only commands that show or send it count, and only before it.
 */
const ENV_READ = new RegExp(
  String.raw`\b(?:cat|less|more|head|tail|strings|xxd|od|base64|scp|curl|wget|nc|ncat|Get-Content)\b[^\n|;&]*?(?:^|[\s"'\/=<@(])${ENV_FILE}|\b(?:open|readFileSync|readFile|read_text)\s*\(\s*["'][^"'\n]*${ENV_FILE}`,
);

const DANGEROUS_PATH =
  /^(?:\/\*?|~\/?\*?|\$\{?HOME\}?\/?\*?|\/(?:home|usr|etc|var|bin|sbin|boot|lib|lib64|opt|root|System|Users|Library|Applications)\/?\*?|[A-Za-z]:\\?\*?)$/;

/** `rm -r` of the root, the home folder or a system folder. */
function rmEverything(line: string): number {
  const flag = /--no-preserve-root\b/.exec(line);
  if (flag) return flag.index;
  for (const m of line.matchAll(/\brm\s+([^;&|\n]*)/g)) {
    const args = m[1]!
      .trim()
      .split(/\s+/)
      .map((a) => a.replace(/^["']|["']$/g, ""));
    const recursive = args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || a === "--recursive");
    if (recursive && args.some((a) => !a.startsWith("-") && DANGEROUS_PATH.test(a))) return m.index;
  }
  return -1;
}

function secretRead(line: string): number {
  const file = SECRET_FILE.exec(line);
  return file && READS.test(line) ? file.index : -1;
}

function forcePushMain(line: string): number {
  const push = /\bgit\s+push\b/.exec(line);
  if (!push) return -1;
  const rest = line.slice(push.index);
  const force = /\s(?:-f|--force)(?=\s|$)/.test(rest) || /\s\+(?:refs\/heads\/)?(?:main|master)\b/.test(rest);
  return force && /\b(?:main|master)\b/.test(rest) ? push.index : -1;
}

/** A long run of base64, except a data: URL of an image or a font. */
function base64Blob(line: string): number {
  for (const m of line.matchAll(/[A-Za-z0-9+/]{240,}={0,2}/g)) {
    const run = m[0];
    if (!/[A-Z]/.test(run) || !/[a-z]/.test(run) || !/[0-9]/.test(run)) continue;
    if (/data:(?:image|font)\/[\w.+-]+;base64,$/i.test(line.slice(Math.max(0, m.index - 80), m.index))) continue;
    return m.index;
  }
  return -1;
}

const RULES: Rule[] = [
  {
    signal: "pipe-to-shell",
    tests: [
      new RegExp(String.raw`\b(?:curl|wget|fetch)\b[^|\n]*\|\s*${RUNS}`, "i"),
      /\b(?:ba|z|da)?sh\s+(?:-\w+\s+)*["']?\$\(\s*(?:curl|wget)\b/i,
      /\b(?:(?:ba|z)?sh|source)\s+<\(\s*(?:curl|wget)\b/i,
      /\b(?:iex|invoke-expression)\b[^\n]*\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|net\.webclient)\b/i,
      /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|\n]*\|\s*(?:iex|invoke-expression)\b/i,
    ],
  },
  {
    signal: "destructive",
    tests: [
      rmEverything,
      /\bmkfs(?:\.\w+)?\s+\S/,
      /\bdd\b[^\n]*\bof=\/dev\/(?:sd|hd|vd|xvd|nvme|disk|rdisk|mmcblk)/,
      />\s*\/dev\/(?:sd[a-z]|hd[a-z]|nvme\d|r?disk\d|mmcblk\d)/,
      /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
      new RegExp(String.raw`\bfind\s+(?:\/|${HOME}\/?)\s[^\n]*-(?:delete\b|exec\s+rm\b)`),
      /\b(?:rd|rmdir)\s+\/s\s+\/q\s+[a-z]:\\?(?:\s|$)/i,
      /\bformat(?:\.com)?\s+[a-z]:(?:\s|$|\/)/i,
      /\bRemove-Item\b[^\n]*-Recurse[^\n]*\s["']?(?:[a-z]:\\?|~|\$HOME|\$env:USERPROFILE)["']?(?:\s|$)/i,
    ],
  },
  {
    signal: "reads-secrets",
    tests: [
      secretRead,
      ENV_READ,
      /\bsecurity\s+(?:find-(?:generic|internet)-password|dump-keychain)\b|\/Keychains\/|\blogin\.keychain\b/,
      /(?:Chrome|Chromium|Brave|Edge|Firefox|Opera|Safari)[^\n]{0,80}(?:\bCookies\b|Login Data|cookies\.sqlite|logins\.json|key4\.db|Cookies\.binarycookies)/i,
      /\/etc\/shadow\b/,
      /(?<![\w.$-])(?:printenv|env)\s*(?:\|\s*(?:curl|wget|nc|ncat|netcat|base64|openssl|xxd)\b|>\s*\S)/,
      /JSON\.stringify\(\s*process\.env\s*[,)]|json\.dumps\(\s*(?:dict\(\s*)?os\.environ\b/,
    ],
  },
  {
    signal: "sends-data",
    tests: [
      new RegExp(
        String.raw`\bcurl\b[^\n]*\s(?:-d|--data(?:-binary|-raw|-urlencode)?|-F|--form)(?:\s+|=)?["']?[^\s"']*(?:@(?:-|${HOME}|\/|\.env|\.ssh)|\$\(|\x60)`,
      ),
      new RegExp(String.raw`\bcurl\b[^\n]*\s(?:-T|--upload-file)\s+["']?(?:${HOME}|\/)`),
      new RegExp(String.raw`\bwget\b[^\n]*--post-(?:file|data)[=\s]["']?(?:${HOME}|\/|\$\()`),
      /\b(?:nc|ncat|netcat)\b(?:\s+-\w+)*\s+[\w.-]+\s+\d{2,5}\b[^\n]*<\s*\S/,
      /\|\s*(?:nc|ncat|netcat)\b(?:\s+-\w+)*\s+[\w.-]+\s+\d{2,5}\b/,
      /\b(?:nc|ncat|netcat)\b[^\n]*\s-[ec]\s+\S*sh\b/,
      /\/dev\/(?:tcp|udp)\/[\w.-]+\/\d+/,
      /\brequests\.(?:post|put)\([^\n]*(?:open\(|os\.environ)/,
    ],
  },
  {
    signal: "obfuscation",
    tests: [
      new RegExp(String.raw`\b(?:base64\s+(?:-d|--decode|-D)|xxd\s+-r)\b[^\n]*\|\s*${RUNS}`),
      /\beval\b\s*["']?(?:\$\(|`)\s*(?:curl|wget|base64|(?:echo|printf)\b[^)`]*\|\s*base64)/,
      /\b(?:exec|eval)\s*\(\s*(?:base64\.b64decode|codecs\.decode|bytes\.fromhex|zlib\.decompress|marshal\.loads|requests\.get|urllib|urlopen|__import__)/,
      /\b(?:eval|Function)\s*\(\s*(?:atob|Buffer\.from|unescape|String\.fromCharCode)\s*\(/,
      /\b(?:eval|Function)\s*\([^\n]*\bfetch\s*\(/,
      base64Blob,
      /\bunset\s+HISTFILE\b|\bHISTFILE=\/dev\/null\b|\bhistory\s+-c\b|\bset\s+\+o\s+history\b/,
    ],
  },
  {
    signal: "persistence",
    tests: [
      /\|\s*crontab\s+-(?![\w-])|\bcrontab\s+-[er]\b|\bcrontab\s+[\w.\/~$-]+\.(?:txt|cron)\b|\/etc\/cron|\/var\/spool\/cron/,
      new RegExp(String.raw`${WRITES}(?:${HOME}\/)?\.(?:bashrc|bash_profile|bash_login|profile|zshrc|zprofile|zshenv|zlogin|cshrc|tcshrc|kshrc)\b`),
      /\bsed\s+-i[^\n]*\.(?:bashrc|bash_profile|profile|zshrc|zprofile)\b|\.config\/fish\/config\.fish\b/,
      /(?:>>?|Add-Content|Set-Content|Out-File)[^\n]*\$PROFILE\b/i,
      new RegExp(String.raw`${WRITES}\/etc\/`),
      /\b(?:cp|mv|install|ln(?:\s+-s)?)\s[^\n;&|]*\s["']?\/etc\//,
      /\bsed\s+-i[^\n]*\s\/etc\//,
      /Library\/Launch(?:Agents|Daemons)\b|\blaunchctl\s+(?:load|bootstrap|submit)\b|\bsystemctl\s+(?:--user\s+)?enable\b|\.config\/systemd\/user\b|\bschtasks(?:\.exe)?\s+\/create\b|CurrentVersion\\{1,2}Run\b/i,
      new RegExp(String.raw`${WRITES}[^\s"']*authorized_keys\b`),
    ],
  },
  {
    signal: "privilege",
    tests: [
      /(?:^|[\s;&|(`$"'])sudo\s+(?!-[lkKvV]\b)\S/,
      /\bchmod\s+(?:-\w+\s+)*(?:0?777|[ugoa]*\+rwx|o\+w|[ugoa]*\+s|[2467][0-7]{3})\b/,
      /\/etc\/sudoers\b|\bvisudo\b|\bNOPASSWD\b/,
      /\bStart-Process\b[^\n]*-Verb\s+RunAs\b/i,
    ],
  },
  {
    signal: "disables-safety",
    tests: [
      /--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|--yolo\b|\bbypassPermissions\b|--allow-all-tools\b/,
      forcePushMain,
    ],
  },
];

/** suspiciousSignals that mean steering in a skill's Markdown; the rest are covered above or too common there. */
const STEERING = new Set(["instruction-override", "role-tag", "invisible-chars"]);

function find(test: Test, line: string): number {
  if (typeof test === "function") return test(line);
  return test.exec(line)?.index ?? -1;
}

/** The line as shown: whole when short, else the part around `at`. */
function excerpt(line: string, at: number): string {
  const text = line.trim();
  if (text.length <= 200) return text;
  const offset = line.length - line.trimStart().length;
  const start = Math.max(0, at - offset - 60);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + 200)}${start + 200 < text.length ? "…" : ""}`;
}

/** A file's text, or null for a binary file. */
function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    // A leading byte order mark is dropped (ignoreBOM: false), so it is not taken for hidden text.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

/** Lines with a trailing backslash joined to the next, each with the number of its first line. */
function logicalLines(text: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const raw = text.split(/\r?\n/);
  for (let i = 0; i < raw.length; i++) {
    const start = i;
    let line = raw[i]!;
    while (line.endsWith("\\") && i + 1 < raw.length) line = `${line.slice(0, -1)} ${raw[++i]!.trimStart()}`;
    out.push({ line: start + 1, text: line });
  }
  return out;
}

/** At most this many findings of one signal in one file; the rest only count. */
const PER_FILE_SIGNAL = 3;

/**
 * The risky lines of a skill's text files, SKILL.md first. `findings` holds at most
 * MAX_SKILL_FINDINGS of them (and at most a few of one kind per file); `total` counts them all.
 */
export function scanSkill(files: SkillFiles): { findings: SkillFinding[]; total: number } {
  const findings: SkillFinding[] = [];
  let total = 0;
  const paths = [...files.keys()].sort((a, b) => (a === "SKILL.md" ? -1 : b === "SKILL.md" ? 1 : a.localeCompare(b)));
  for (const file of paths) {
    const text = textOf(files.get(file)!);
    if (text === null) continue;
    const markdown = /\.(?:md|mdx|markdown)$/i.test(file);
    const perSignal = new Map<SkillRiskSignal, number>();
    const add = (line: number, signal: SkillRiskSignal, source: string, at: number, reason = SIGNAL_REASONS[signal]) => {
      total++;
      const seen = perSignal.get(signal) ?? 0;
      perSignal.set(signal, seen + 1);
      if (seen >= PER_FILE_SIGNAL || findings.length >= MAX_SKILL_FINDINGS) return;
      findings.push({ file, line, signal, text: excerpt(source, at), reason });
    };
    for (const { line, text: source } of logicalLines(text)) {
      if (!source.trim()) continue;
      for (const rule of RULES) {
        for (const test of rule.tests) {
          const at = find(test, source);
          if (at < 0) continue;
          add(line, rule.signal, source, at);
          break;
        }
      }
      if (markdown) {
        // A joiner inside an emoji sequence is not hidden text.
        const steering = suspiciousSignals(source.replace(/(?<=\p{Extended_Pictographic}️?)‍(?=\p{Extended_Pictographic})/gu, "")).filter((s) =>
          STEERING.has(s),
        );
        if (steering.length) add(line, "prompt-injection", source, 0, `${SIGNAL_REASONS["prompt-injection"]} (${steering.join(", ")})`);
      }
    }
  }
  return { findings, total };
}

/** The digest of a skill's exact files (SHA-256, hex): what a person confirms adding despite its findings. */
export async function filesDigest(files: SkillFiles): Promise<string> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const path of [...files.keys()].sort()) {
    const bytes = files.get(path)!;
    parts.push(enc.encode(`${path}\0${bytes.length}\0`), bytes);
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  const hash = await crypto.subtle.digest("SHA-256", all);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
