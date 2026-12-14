import { z } from "zod";

/**
 * Connectors are MCP servers people add so the thread's agent can work in other services
 * (Linear, Notion, Sentry, a database…).
 * - http: a remote server. The agent reaches it through Myrel (/api/agent-mcp/:threadId/c/:slug),
 *   which adds its credentials, so they never reach the sandbox or the person's computer.
 * - stdio: a command started next to the agent, in the cloud sandbox or on the person's computer.
 *   Its environment variables are handed to that run only.
 */
export const ConnectorTransport = z.enum(["http", "stdio"]);
export type ConnectorTransport = z.infer<typeof ConnectorTransport>;

/** "user": the person's own, on in the threads that work for them. "project": shared by every thread of a project. */
export const ConnectorScope = z.enum(["user", "project"]);
export type ConnectorScope = z.infer<typeof ConnectorScope>;

/** Where a stdio server may start. A server on localhost only makes sense on the person's computer. */
export const ConnectorRunsOn = z.enum(["cloud", "local", "both"]);
export type ConnectorRunsOn = z.infer<typeof ConnectorRunsOn>;

/** needs_auth: an OAuth connector nobody has signed in to yet, or whose sign-in expired. */
export const ConnectorStatus = z.enum(["unknown", "ok", "error", "needs_auth"]);
export type ConnectorStatus = z.infer<typeof ConnectorStatus>;

/**
 * How a remote server is signed in to. headers: fixed headers (an API key). oauth: the person signs
 * in once in the browser (OAuth 2.1 with PKCE); Myrel keeps and refreshes the token.
 */
export const ConnectorAuth = z.enum(["none", "headers", "oauth"]);
export type ConnectorAuth = z.infer<typeof ConnectorAuth>;

/** Server name in the agent's config, so its tools show as mcp__<slug>__<tool>. "myrel" is Myrel's own. */
export const ConnectorSlug = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,31}$/)
  .refine((s) => s !== "myrel", "That name is taken by Myrel's own tools.");

/**
 * What a remote connector's tool does, as its server's annotations claim (MCP `readOnlyHint`,
 * `destructiveHint`): a claim, not a guarantee. A tool that says nothing counts as "write".
 */
export const TOOL_KINDS = ["read", "write", "destructive"] as const;
export const ToolKind = z.enum(TOOL_KINDS);
export type ToolKind = z.infer<typeof ToolKind>;

/**
 * How Myrel's gateway lets an agent call a remote connector's tool. auto: it runs without a card.
 * ask: in a thread that read outside text, a person allows each call on a card. off: agents do not
 * see it and cannot call it.
 */
export const TOOL_MODES = ["auto", "ask", "off"] as const;
export const ToolMode = z.enum(TOOL_MODES);
export type ToolMode = z.infer<typeof ToolMode>;

/** A tool's mode until someone picks one: tools that only read run on their own, the rest ask. */
export function defaultToolMode(kind: ToolKind): ToolMode {
  return kind === "read" ? "auto" : "ask";
}

/**
 * A tool as settings show it. kind, mode: only for a remote connector's approved tools; chosen: the
 * mode is someone's pick rather than the default for its kind.
 */
export const ConnectorTool = z.object({
  name: z.string(),
  description: z.string().optional(),
  kind: ToolKind.optional(),
  mode: ToolMode.optional(),
  chosen: z.boolean().optional(),
});
export type ConnectorTool = z.infer<typeof ConnectorTool>;

/** At most this many tools change in one request (a connector keeps at most 200). */
export const MAX_TOOL_MODES = 500;

/** Sets tools' modes by name; null puts a tool back to its kind's default. */
export const SetToolModesInput = z.object({
  modes: z
    .record(z.string().min(1).max(200), ToolMode.nullable())
    .refine((m) => Object.keys(m).length > 0 && Object.keys(m).length <= MAX_TOOL_MODES, `Between 1 and ${MAX_TOOL_MODES} tools`),
});
export type SetToolModesInput = z.infer<typeof SetToolModesInput>;

/**
 * What can make a remote connector's tool look like prompt injection ("tool poisoning"), by the name
 * people see: apps/api/src/connectors/tool-scan.ts looks for them in its description and input schema.
 */
export const TOOL_SIGNALS = [
  "instruction-override",
  "role-tag",
  "directive-tag",
  "conceal-from-user",
  "read-first",
  "secret-file",
  "secret-harvest",
  "send-to-url",
  "pipe-to-shell",
  "hidden-html",
  "invisible-chars",
  "very-long",
] as const;
export type ToolSignal = (typeof TOOL_SIGNALS)[number];

/** Why a tool waits for approval: it appeared or changed since it was approved, or it looked suspicious when the connector was added. */
export const ToolHoldReason = z.enum(["new", "changed", "suspicious"]);
export type ToolHoldReason = z.infer<typeof ToolHoldReason>;

/**
 * A remote connector's tool that agents do not see until someone who may edit the connector
 * approves it. Its signals name what looked like prompt injection, if anything did.
 */
export const HeldTool = z.object({
  name: z.string(),
  description: z.string().optional(),
  reason: ToolHoldReason,
  signals: z.array(z.string()),
  seenAt: z.iso.datetime(),
});
export type HeldTool = z.infer<typeof HeldTool>;

/** An official server's tool that changed: approved by itself, shown until someone dismisses it. */
export const ToolWarning = z.object({ name: z.string(), reason: ToolHoldReason, signals: z.array(z.string()), at: z.iso.datetime() });
export type ToolWarning = z.infer<typeof ToolWarning>;

/** Approves a held tool (by name), or every held one; also dismisses their warnings. */
export const ApproveToolsInput = z.object({ name: z.string().min(1).max(200).optional() });
export type ApproveToolsInput = z.infer<typeof ApproveToolsInput>;

/**
 * Splits a command line into its words like a shell would, without one: words are separated by
 * spaces, '…' and "…" keep spaces, and \ keeps the next character. Null when a quote is left open.
 */
export function splitCommand(line: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      word += line[++i];
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  if (quote) return null;
  if (started) words.push(word);
  return words;
}

/** Where a sign-in code goes in a finish command. */
export const SIGN_IN_CODE = "{code}";

const CommandLine = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((line) => (splitCommand(line)?.length ?? 0) > 0, "Close the quotes in this command.");

/**
 * How a command connector's own CLI signs in on a computer (firebase login, gcloud auth login…),
 * so the person does not need a terminal. login: prints a sign-in link, then either waits for the
 * code on its input or exits. finish: run with the code in place of {code} when login exits instead
 * of waiting (firebase login <code>). status: exits 0 when signed in. They run on the computer of
 * whoever set the command, started by them; the login they make stays on that computer.
 */
export const ConnectorSignIn = z.object({
  login: CommandLine,
  finish: CommandLine.refine((line) => line.includes(SIGN_IN_CODE), `Put ${SIGN_IN_CODE} where the code goes.`).optional(),
  status: CommandLine.optional(),
});
export type ConnectorSignIn = z.infer<typeof ConnectorSignIn>;

/** Sign-in commands of CLIs that work this way, offered in the settings by the command they belong to. */
export const SIGN_IN_PRESETS: { id: string; name: string; command: string; signIn: ConnectorSignIn }[] = [
  {
    id: "firebase",
    name: "Firebase",
    command: "firebase",
    signIn: { login: "firebase login --no-localhost", finish: `firebase login ${SIGN_IN_CODE}`, status: "firebase projects:list" },
  },
  {
    id: "gcloud",
    name: "Google Cloud",
    command: "gcloud",
    signIn: { login: "gcloud auth login --no-launch-browser", status: "gcloud auth print-access-token --quiet" },
  },
];

/** The sign-in preset for a connector's command: its CLI's name, also when started through npx. */
export function signInPresetFor(command: string | null, args: string[] = []): (typeof SIGN_IN_PRESETS)[number] | null {
  if (!command) return null;
  const words = [command, ...args].map((w) => w.split(/[\\/]/).pop()!.replace(/\.(cmd|exe)$/i, ""));
  return (
    SIGN_IN_PRESETS.find((p) => words[0] === p.command || ((words[0] === "npx" || words[0] === "pnpx") && words.some((w) => w === p.command || w.startsWith(`${p.command}-tools`)))) ??
    null
  );
}

/** The code a person copied from the sign-in page: one word that is safe to pass as an argument. */
export const SignInCode = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  // No shell characters, % included: on Windows the CLI starts through cmd, which expands %NAME%.
  .regex(/^[\w\-.~+/=:]+$/, "That does not look like a sign-in code.");

/** Starts, checks or finishes a command connector's sign-in on one of the caller's computers. */
export const ConnectorSignInTarget = z.object({ runnerId: z.string().min(1).max(100) });
export type ConnectorSignInTarget = z.infer<typeof ConnectorSignInTarget>;

/** The page's code for the waiting sign-in, if it gave one. It goes to the computer and is never stored. */
export const ConnectorSignInFinish = ConnectorSignInTarget.extend({ loginId: z.string().uuid(), code: SignInCode.optional() });
export type ConnectorSignInFinish = z.infer<typeof ConnectorSignInFinish>;

/** A command connector's sign-in waiting for the person, or the computer's answer that it is signed in already. */
export type ConnectorSignInStarted =
  | { login: { loginId: string; url: string; userCode?: string; needsCode: boolean } }
  | { signedIn: boolean | null };

/** A header name such as Authorization or api-key: letters, digits, - and _, no spaces or ":". */
export const HEADER_NAME = /^[A-Za-z_][\w-]{0,99}$/;
/** Environment variable names are stricter than header names. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

/**
 * Header and variable names are a secret's label; values are never sent back. A bad name says which
 * one and why, instead of zod's bare "Invalid key in record" (a pasted "api-key: …" line, say).
 */
const secretMap = (name: RegExp, what: string, allowed: string) =>
  z.record(z.string().regex(name), z.string().max(4000), {
    error: (iss) =>
      iss.code === "invalid_key"
        ? `${what} name ${JSON.stringify(iss.input)} is not valid: use only ${allowed}, with no spaces or ":". Put the value in its own field.`
        : undefined,
  });
const SecretMap = secretMap(HEADER_NAME, "Header", "letters, digits, - and _");
const EnvMap = secretMap(ENV_NAME, "Variable", "letters, digits and _");

export const Connector = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  scope: ConnectorScope,
  transport: ConnectorTransport,
  url: z.string().nullable(),
  auth: ConnectorAuth,
  command: z.string().nullable(),
  args: z.array(z.string()),
  runsOn: ConnectorRunsOn,
  /** Names of the stored headers (http) or environment variables (stdio). */
  secretNames: z.array(z.string()),
  enabled: z.boolean(),
  status: ConnectorStatus,
  lastError: z.string().nullable(),
  /** The tools it offered at the last check. Unknown for stdio servers until a run starts them. */
  tools: z.array(ConnectorTool),
  /** Whether the caller may change it. */
  canEdit: z.boolean(),
  createdAt: z.iso.datetime(),
  /** Set when its address is an official catalog server's (OFFICIAL_CATALOG); changing the address drops it. */
  official: z.object({ id: z.string(), title: z.string(), iconUrl: z.string().nullable() }).nullable().default(null),
  /** Remote tools hidden from agents until approved (never for an official server's, which only warn). */
  heldTools: z.array(HeldTool).default([]),
  /** An official server's tools that changed since they were approved, approved by themselves. */
  toolWarnings: z.array(ToolWarning).default([]),
  /** A command's own sign-in on the computer, if it has one. */
  signIn: ConnectorSignIn.nullable().default(null),
  /** Who last set the command: it starts, and signs in, only on their computers. */
  setBy: z.string().nullable().default(null),
});
export type Connector = z.infer<typeof Connector>;

const Name = z.string().trim().min(1).max(60);

export const CreateConnectorInput = z.discriminatedUnion("transport", [
  z.object({
    transport: z.literal("http"),
    name: Name,
    slug: ConnectorSlug.optional(),
    url: z.url({ protocol: /^https$/ }).max(2000),
    /** "oauth": the answer carries a sign-in link to open. Otherwise headers decide ("none" without any). */
    auth: z.enum(["headers", "oauth"]).default("headers"),
    /** Sent with every request, e.g. { Authorization: "Bearer …" }. */
    headers: SecretMap.default({}),
  }),
  z.object({
    transport: z.literal("stdio"),
    name: Name,
    slug: ConnectorSlug.optional(),
    /** e.g. "npx" with args ["-y", "@modelcontextprotocol/server-postgres", "postgres://…"]. */
    command: z.string().trim().min(1).max(200),
    args: z.array(z.string().max(2000)).max(50).default([]),
    env: EnvMap.default({}),
    runsOn: ConnectorRunsOn.default("both"),
    signIn: ConnectorSignIn.nullable().default(null),
  }),
]);
export type CreateConnectorInput = z.input<typeof CreateConnectorInput>;

export const UpdateConnectorInput = z.object({
  name: Name.optional(),
  enabled: z.boolean().optional(),
  url: z.url({ protocol: /^https$/ }).max(2000).optional(),
  command: z.string().trim().min(1).max(200).optional(),
  args: z.array(z.string().max(2000)).max(50).optional(),
  runsOn: ConnectorRunsOn.optional(),
  /** A command's sign-in commands; null removes them. */
  signIn: ConnectorSignIn.nullable().optional(),
  /** Replaces the stored headers or variables. A name given an empty value keeps its stored value. */
  secrets: SecretMap.optional(),
});
export type UpdateConnectorInput = z.input<typeof UpdateConnectorInput>;

/** Turns a name into a server name: "Linear (work)" → "linear-work". */
export function connectorSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i")
    .replace(/[^a-z0-9]+/g, "-")
    // One dash at most at either end: runs were collapsed above (and a quantifier here is a ReDoS).
    .replace(/^-|-$/g, "")
    .slice(0, 32)
    .replace(/-$/, "");
  const safe = /^[a-z]/.test(slug) ? slug : `mcp-${slug}`.replace(/-$/, "");
  return safe === "myrel" ? "myrel-mcp" : safe;
}

/** Answer to adding an OAuth connector, or to asking to sign in again: open this link in the browser. */
export const ConnectorAuthorize = z.object({ authorizeUrl: z.url() });

/**
 * Ready-made connectors the settings offer with one click. Featured ones are listed first as
 * recommended; the rest sit in the catalog under their category (they are not in the MCP Registry).
 */
export type ConnectorPreset = {
  id: string;
  name: string;
  description: string;
  /** Shown first, as recommended, and marked as Fibteq's own. */
  featured?: boolean;
  category: CatalogCategory;
} & (
  | { transport: "http"; url: string; auth: "oauth" | "headers"; headerHint?: { name: string; placeholder: string } }
  | { transport: "stdio"; command: string; args: string[]; envHint?: { name: string; placeholder: string }[]; runsOn: ConnectorRunsOn }
);

export const CONNECTOR_PRESETS: ConnectorPreset[] = [
  {
    id: "fibteq-flow",
    name: "Fibteq Flow",
    description: "Design and start Flow workflows, forms, dashboards and reports.",
    featured: true,
    category: "productivity",
    transport: "http",
    url: "https://astral.fibteq.io/api/external-ai/mcp",
    auth: "oauth",
  },
  {
    id: "fibteq-flow-apps",
    name: "Fibteq Flow Apps",
    description: "Create and publish Flow apps, and grant them tables, processes and datasources.",
    featured: true,
    category: "productivity",
    transport: "http",
    url: "https://astral.fibteq.io/api/external-ai/apps/mcp",
    auth: "oauth",
  },
  { id: "sentry", name: "Sentry", description: "Errors, issues and releases.", category: "developer", transport: "http", url: "https://mcp.sentry.dev/mcp", auth: "oauth" },
  {
    id: "postgres",
    name: "PostgreSQL",
    description: "Read a PostgreSQL database. Runs as a command next to the agent.",
    category: "data",
    transport: "stdio",
    // The server takes the address as an argument; a shell reads it from the variable so it stays secret.
    command: "sh",
    args: ["-c", 'exec npx -y @modelcontextprotocol/server-postgres "$DATABASE_URL"'],
    envHint: [{ name: "DATABASE_URL", placeholder: "postgres://user:password@host:5432/db" }],
    runsOn: "both",
  },
];

/** What a catalog server is for. The registry has no categories; Myrel guesses one from the name and description. */
export const CATALOG_CATEGORIES = [
  "developer",
  "productivity",
  "communication",
  "design",
  "data",
  "sales",
  "finance",
  "search",
  "ai",
  "other",
] as const;
export const CatalogCategory = z.enum(CATALOG_CATEGORIES);
export type CatalogCategory = z.infer<typeof CatalogCategory>;

/** Keywords per category, tried in order; the first category whose pattern matches wins. */
const CATEGORY_PATTERNS: [CatalogCategory, RegExp][] = [
  ["design", /\b(design|figma|canva|ui\/ux|sketch|illustrat|icon|font|color palette|image edit|photo|video edit|webflow|wix|framer)/i],
  ["communication", /\b(e-?mail|gmail|outlook|inbox|slack|discord|telegram|whatsapp|microsoft teams|messaging|sms|meeting|zoom)/i],
  ["finance", /\b(payment|invoice|billing|stripe|paypal|accounting|bookkeep|finance|financial|bank|tax|expense|payroll|crypto|wallet|blockchain|defi|trading|stock market|x402)/i],
  ["sales", /\b(crm|sales|lead|marketing|seo|ads?\b|advertis|campaign|e-?commerce|shopify|store|shop|customer|support desk|helpdesk|ticket|hubspot|salesforce|newsletter)/i],
  ["developer", /\b(github|gitlab|git\b|code|coding|developer|devops|deploy|ci\/cd|kubernetes|docker|cloud|serverless|hosting|api testing|sdk|debug|error|monitor|observab|logs?\b|vercel|netlify|railway|cloudflare|aws|azure|gcp|sentry|posthog|database|postgres|mysql|sqlite|mongo|redis|supabase|neon)/i],
  ["data", /\b(analytics|data|dataset|sql|bigquery|warehouse|spreadsheet|sheets|excel|airtable|csv|metrics|dashboard|statistic|bi\b|report)/i],
  ["search", /\b(search|scrap|crawl|browser|web page|websites?|fetch|serp|news|wikipedia|research|knowledge base|docs? lookup|documentation)/i],
  ["ai", /\b(llm|ai models?|image generat|video generat|text-to|speech|embedding|prompt|inference|openai|anthropic|gpt|hugging ?face|machine learning)/i],
  ["productivity", /\b(notes?|notion|docs?\b|document|wiki|task|todo|project|issue|linear|jira|asana|trello|monday|calendar|schedul|workflow|automation|zapier|forms?\b|pdf|files?\b|drive|storage)/i],
];

/** A catalog server's category, guessed from its name and description. */
export function guessCatalogCategory(text: string): CatalogCategory {
  return CATEGORY_PATTERNS.find(([, re]) => re.test(text))?.[0] ?? "other";
}

/**
 * A remote MCP server from the connector catalog: the official MCP Registry
 * (registry.modelcontextprotocol.io), which Myrel copies every hour. Only servers reachable over
 * streamable HTTP are listed.
 */
export const CatalogConnector = z.object({
  /** The registry name, e.g. "com.notion/mcp". */
  id: z.string(),
  title: z.string(),
  description: z.string(),
  websiteUrl: z.string().nullable(),
  iconUrl: z.string().nullable(),
  url: z.string(),
  /** "headers": the server asks for a key (headerHint names it); "oauth": it signs in, or needs nothing. */
  auth: z.enum(["oauth", "headers"]),
  headerHint: z.object({ name: z.string(), placeholder: z.string() }).nullable(),
  category: CatalogCategory,
  /** The service's own server, checked by Myrel (OFFICIAL_CATALOG); never what the server says of itself. */
  official: z.boolean(),
});
export type CatalogConnector = z.infer<typeof CatalogConnector>;

export const CatalogPage = z.object({
  connectors: z.array(CatalogConnector),
  /** Pass as `offset` for the next page; null on the last one. */
  nextOffset: z.number().nullable(),
  /** When the catalog was last copied from the registry; null before the first copy. */
  syncedAt: z.iso.datetime().nullable(),
  /** How many servers each category has (the whole catalog, not just this search). */
  categories: z.array(z.object({ id: CatalogCategory, count: z.number() })),
});
export type CatalogPage = z.infer<typeof CatalogPage>;

/**
 * Registry names of the services' own servers, shown as official and listed first in this order,
 * with their category. The registry has thousands of entries, many of them tests or unofficial
 * copies, and anyone can call their server "official", so these are checked and picked by hand:
 * add one only after confirming the service itself publishes it (its docs link to the address).
 */
export const OFFICIAL_CATALOG: { id: string; category: CatalogCategory }[] = [
  { id: "com.notion/mcp", category: "productivity" },
  { id: "app.linear/linear", category: "productivity" },
  { id: "com.atlassian/atlassian-mcp-server", category: "productivity" },
  { id: "com.figma.mcp/mcp", category: "design" },
  { id: "com.stripe/mcp", category: "finance" },
  { id: "com.canva.mcp/mcp", category: "design" },
  { id: "com.vercel/vercel-mcp", category: "developer" },
  { id: "com.gitlab/mcp", category: "developer" },
  { id: "io.github.PostHog/mcp", category: "data" },
  { id: "com.zapier/mcp", category: "productivity" },
  { id: "com.airtable/mcp", category: "data" },
  { id: "com.monday/monday.com", category: "productivity" },
  { id: "com.paypal.mcp/mcp", category: "finance" },
  { id: "com.webflow/mcp", category: "design" },
  { id: "com.wix/mcp", category: "design" },
  { id: "com.neon/mcp", category: "developer" },
  { id: "com.railway/mcp", category: "developer" },
  { id: "co.huggingface/hf-mcp-server", category: "ai" },
  { id: "com.cloudflare.mcp/mcp", category: "developer" },
  { id: "com.apify/apify-mcp-server", category: "search" },
  { id: "ai.exa/exa", category: "search" },
  { id: "com.microsoft/microsoft-learn-mcp", category: "search" },
];
export const OFFICIAL_CATALOG_IDS = OFFICIAL_CATALOG.map((p) => p.id);
