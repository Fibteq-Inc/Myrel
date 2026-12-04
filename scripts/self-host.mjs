#!/usr/bin/env node
// Sets up your own Myrel server on your Cloudflare account, or updates it: run it again at any time.
//
//   curl -fsSL https://myrel.fibteq.io/self-host.sh | sh     (gets the code, then runs this)
//   pnpm self-host [options]                                  (in a checkout, after pnpm install)
//
// It logs in to Cloudflare with wrangler, creates the D1 database and the R2 buckets (or reuses
// them), writes its own Wrangler configs next to the repository's (wrangler.self-host.jsonc, so
// pulling new code never conflicts with them), generates the secrets once, builds the web app,
// applies migrations and deploys the API and the artifact Worker. What it chose is kept in
// .self-host.json (no secrets in it), so the next run only updates.
//
// Options:
//   --name <name>          Worker name, also used for the D1 database and R2 buckets (default: myrel)
//   --admin-email <email>  Address that may sign up first and is the server's admin
//   --provider <id>        Model provider: fireworks, anthropic or openai. The key comes from
//                          FIREWORKS_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY, or is asked for
//   --sandbox, --no-sandbox
//                          Cloud sandbox for thread agents (needs the Workers Paid plan and Docker)
//   --yes                  Do not ask; use the options, the saved choices and the defaults
//   --dry-run              Only write the configs and say what would happen; nothing reaches Cloudflare
//
// Without a terminal (CI), log in with CLOUDFLARE_API_TOKEN (and CLOUDFLARE_ACCOUNT_ID).

import { spawn, spawnSync } from "node:child_process";
import { randomBytes, webcrypto } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const API = join(ROOT, "apps/api");
const ARTIFACTS = join(ROOT, "apps/artifacts");
const STATE_FILE = join(ROOT, ".self-host.json");
const CONFIG_NAME = "wrangler.self-host.jsonc";
const PROVIDERS = {
  fireworks: { secret: "FIREWORKS_API_KEY", label: "Fireworks", keys: "https://app.fireworks.ai/settings/users/api-keys" },
  anthropic: { secret: "ANTHROPIC_API_KEY", label: "Anthropic", keys: "https://console.anthropic.com/settings/keys" },
  openai: { secret: "OPENAI_API_KEY", label: "OpenAI", keys: "https://platform.openai.com/api-keys" },
};

const tty = process.stdout.isTTY;
const bold = (s) => (tty ? `\x1b[1m${s}\x1b[0m` : s);
const dim = (s) => (tty ? `\x1b[2m${s}\x1b[0m` : s);
const green = (s) => (tty ? `\x1b[32m${s}\x1b[0m` : s);
const step = (s) => console.log(`\n${green("==>")} ${bold(s)}`);
const info = (s) => console.log(`    ${s}`);

/** Strips comments and trailing commas from JSONC, leaving strings (and the URLs in them) alone. */
export function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else if (c === ",") {
      const rest = text.slice(i + 1).replace(/^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
      if (rest[0] !== "}" && rest[0] !== "]") out += c;
    } else {
      out += c;
    }
  }
  return JSON.parse(out);
}

/**
 * The repository's API config turned into this server's: its own database, buckets and keys, and
 * without the parts of Fibteq's deployment a new account does not have (its sandbox image, email
 * domain, GitHub App, thread workspaces).
 */
export function apiConfig(base, s) {
  const config = structuredClone(base);
  config.name = s.name;
  config.d1_databases = config.d1_databases.map((db) =>
    db.binding === "DB" ? { ...db, database_name: s.name, database_id: s.databaseId } : db,
  );
  config.r2_buckets = config.r2_buckets.map((b) => ({ ...b, bucket_name: `${s.name}-${b.binding === "FILES" ? "files" : "artifacts"}` }));
  if (s.sandbox) {
    // Built from the Dockerfile on deploy: the pinned image lives in Fibteq's registry.
    config.containers = config.containers.map((c) => ({ ...c, images: { base: { dockerfile: "./sandbox/Dockerfile" } } }));
  } else {
    delete config.containers;
    config.durable_objects.bindings = config.durable_objects.bindings.filter((b) => b.name !== "SANDBOX");
  }
  delete config.artifacts;
  delete config.send_email;
  delete config.routes;
  config.vars = {
    ...config.vars,
    INSTANCE_NAME: s.instanceName ?? config.vars.INSTANCE_NAME,
    SIGNUP_ENABLED: "false",
    LLM_PROVIDER: s.provider,
    LLM_MODEL: "",
    RUNNER_MODEL: "",
    ARTIFACTS_URL: s.artifactsUrl ?? "",
    EMAIL_FROM: "",
    VAPID_PUBLIC_KEY: s.vapidPublicKey,
    VAPID_SUBJECT: s.adminEmail ? `mailto:${s.adminEmail}` : "",
  };
  // Reports of messages (report and block) go to this server's admin, not to Fibteq.
  if ("REPORTS_EMAIL" in config.vars) config.vars.REPORTS_EMAIL = s.adminEmail ?? "";
  // GitHub stays off until the server has its own app; its id may then be a var here or a secret.
  if (s.githubAppId) config.vars.GITHUB_APP_ID = s.githubAppId;
  else delete config.vars.GITHUB_APP_ID;
  return config;
}

export function artifactsConfig(base, s) {
  const config = structuredClone(base);
  config.name = `${s.name}-artifacts`;
  config.r2_buckets = config.r2_buckets.map((b) => ({ ...b, bucket_name: `${s.name}-artifacts` }));
  delete config.routes;
  config.vars = { ...config.vars, APP_ORIGINS: s.appUrl ?? "" };
  return config;
}

const HEADER = "// Written by scripts/self-host.mjs from wrangler.jsonc and .self-host.json; changes here are replaced on its next run.\n";

function writeConfig(dir, config) {
  writeFileSync(join(dir, CONFIG_NAME), `${HEADER}${JSON.stringify(config, null, 2)}\n`);
}

/** Runs a command and returns its output; stdin is closed, so wrangler never stops to ask. */
function capture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? API, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: process.env });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
}

/** Runs a command with its output shown, failing loudly. Returns what it printed. */
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd ?? API,
      env: process.env,
      stdio: [opts.interactive ? "inherit" : "ignore", "pipe", "pipe"],
    });
    let out = "";
    const show = (chunk) => {
      out += chunk;
      if (!opts.quiet) process.stdout.write(String(chunk).replace(/^(?=.)/gm, "    "));
    };
    child.stdout.on("data", show);
    child.stderr.on("data", show);
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${[cmd, ...args].join(" ")} failed${opts.quiet ? `:\n${out}` : " (see above)"}`)),
    );
  });
}

const WRANGLER = join(API, "node_modules/.bin/wrangler");
const wrangler = (args, opts) => run(WRANGLER, args, opts);
const wranglerCapture = (args, opts) => capture(WRANGLER, args, opts);
const secret = () => randomBytes(32).toString("base64");

async function vapidPair() {
  const { publicKey, privateKey } = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await webcrypto.subtle.exportKey("raw", publicKey));
  const { d } = await webcrypto.subtle.exportKey("jwk", privateKey);
  return { publicKey: Buffer.from(raw).toString("base64url"), privateKey: d };
}

/** The secrets a deployed Worker already has, or null when the Worker does not exist yet. */
function secretsOf(configDir) {
  const r = wranglerCapture(["secret", "list", "--format", "json", "--config", CONFIG_NAME], { cwd: configDir });
  if (!r.ok && /10007|does not exist|not found/i.test(r.out)) return null;
  // Anything else stops here: guessing "no secrets" would replace the live ones and sign everyone out.
  if (!r.ok) throw new Error(`Could not read the Worker's secrets:\n${r.out}`);
  return new Set(JSON.parse(r.stdout).map((s) => s.name));
}

/** Deploys with the given secrets in the same version, through a file only this user can read. */
async function deploy(configDir, secrets, extra = []) {
  const args = ["deploy", "--config", CONFIG_NAME, ...extra];
  let dir;
  if (Object.keys(secrets).length) {
    dir = mkdtempSync(join(tmpdir(), "myrel-self-host-"));
    writeFileSync(join(dir, "secrets.json"), JSON.stringify(secrets), { mode: 0o600 });
    args.push("--secrets-file", join(dir, "secrets.json"));
  }
  try {
    const out = await wrangler(args, { cwd: configDir });
    return /https:\/\/[^\s]+\.workers\.dev/.exec(out)?.[0] ?? null;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      name: { type: "string" },
      "admin-email": { type: "string" },
      provider: { type: "string" },
      sandbox: { type: "boolean" },
      "no-sandbox": { type: "boolean" },
      yes: { type: "boolean", short: "y" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    const text = readFileSync(fileURLToPath(import.meta.url), "utf8");
    console.log(text.split("\n").slice(1, text.split("\n").findIndex((l) => l.startsWith("import"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    return;
  }
  const dry = values["dry-run"];
  const ask = !values.yes && process.stdin.isTTY;
  const rl = ask ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const question = async (q, fallback = "") => {
    if (!rl) return fallback;
    const a = (await rl.question(`    ${q}${fallback ? dim(` [${fallback}]`) : ""}: `)).trim();
    return a || fallback;
  };
  const hidden = async (q) => {
    if (!rl) return "";
    // Typed keys are not echoed: readline writes nothing while muted.
    const write = rl._writeToOutput;
    process.stdout.write(`    ${q}: `);
    rl._writeToOutput = () => {};
    const a = await rl.question("");
    rl._writeToOutput = write;
    process.stdout.write("\n");
    return a.trim();
  };

  const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
  const first = !state.databaseId;
  const save = () => !dry && writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  console.log(bold(first ? "Setting up your own Myrel server on Cloudflare" : `Updating your Myrel server (${state.appUrl ?? state.name})`));

  // 1. Cloudflare account.
  step("Cloudflare account");
  if (dry) {
    info("(dry run: not checking the login)");
  } else {
    let who = wranglerCapture(["whoami", "--json"]);
    if (!who.ok && !process.env.CLOUDFLARE_API_TOKEN) {
      if (!ask) throw new Error("Not logged in to Cloudflare. Set CLOUDFLARE_API_TOKEN, or run this in a terminal to log in.");
      info("Logging in to Cloudflare: a browser window opens; allow wrangler there.");
      await wrangler(["login"], { interactive: true });
      who = wranglerCapture(["whoami", "--json"]);
    }
    if (!who.ok) throw new Error(`Could not use the Cloudflare login:\n${who.out}`);
    const me = JSON.parse(who.stdout);
    const accounts = me.accounts ?? [];
    let account = null;
    if (!process.env.CLOUDFLARE_ACCOUNT_ID) {
      account = accounts.find((a) => a.id === state.accountId) ?? (accounts.length === 1 ? accounts[0] : null);
      if (!account && accounts.length > 1) {
        accounts.forEach((a, i) => info(`${i + 1}. ${a.name} ${dim(a.id)}`));
        const pick = Number(await question("Which account should Myrel run on? Number", "1"));
        account = accounts[pick - 1];
        if (!account) throw new Error("No such account.");
      }
      if (account) {
        process.env.CLOUDFLARE_ACCOUNT_ID = account.id;
        state.accountId = account.id;
      }
    }
    // Named from wrangler's own answer; nothing read from the environment is printed.
    info(`Using the Cloudflare account ${account ? `${account.name} ${dim(account.id)}` : "set in CLOUDFLARE_ACCOUNT_ID"}${me.email ? ` as ${me.email}` : ""}`);
  }

  // 2. Choices, asked once and kept.
  step(first ? "A few questions" : "Settings");
  state.name ??= values.name ?? (first ? await question("Worker name (also the database and buckets)", "myrel") : "myrel");
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(state.name)) throw new Error("The name may only have lower-case letters, digits and dashes.");
  state.adminEmail = values["admin-email"] ?? state.adminEmail ?? (await question("Your email (it may sign up first and is the admin)"));
  if (!state.adminEmail) info(dim("No admin email: the first account created becomes the admin, so sign up right after the deploy."));
  if (values.provider) state.provider = values.provider;
  if (!state.provider) {
    const answer = await question("Model provider for the agents: fireworks, anthropic or openai", "fireworks");
    state.provider = answer.toLowerCase();
  }
  const provider = PROVIDERS[state.provider];
  if (!provider) throw new Error(`Unknown provider ${state.provider}: use fireworks, anthropic or openai.`);
  const dockerOk = capture("docker", ["info"]).ok;
  if (values.sandbox || values["no-sandbox"]) state.sandbox = Boolean(values.sandbox);
  if (state.sandbox === undefined) {
    info("The cloud sandbox runs thread agents in a container per thread. It needs the Workers Paid plan,");
    info("and Docker on this computer to build its image. Without it, threads work on people's own computers (myrel-runner).");
    const answer = await question("Turn on the cloud sandbox? y/n", dockerOk ? "y" : "n");
    state.sandbox = /^y/i.test(answer);
  }
  if (state.sandbox && !dockerOk) throw new Error("The cloud sandbox needs Docker running on this computer to build its image. Start Docker, or run with --no-sandbox.");
  info(`Worker ${bold(state.name)}, provider ${provider.label}, cloud sandbox ${state.sandbox ? "on" : "off"}${state.adminEmail ? `, admin ${state.adminEmail}` : ""}`);

  // 3. Database and buckets.
  step("Database and storage");
  if (dry) {
    state.databaseId ??= "00000000-0000-0000-0000-000000000000";
    info(`(dry run) D1 database ${state.name}, R2 buckets ${state.name}-files and ${state.name}-artifacts`);
  } else {
    const findDb = () => {
      const r = wranglerCapture(["d1", "list", "--json"]);
      if (!r.ok) throw new Error(`Could not list D1 databases:\n${r.out}`);
      return JSON.parse(r.stdout).find((d) => d.name === state.name);
    };
    let db = findDb();
    if (db) info(`D1 database ${state.name} is there.`);
    else {
      await wrangler(["d1", "create", state.name], { quiet: true });
      db = findDb();
      if (!db) throw new Error("The D1 database was created but cannot be found.");
      info(`Created D1 database ${state.name}.`);
    }
    state.databaseId = db.uuid;
    for (const bucket of [`${state.name}-files`, `${state.name}-artifacts`]) {
      const r = wranglerCapture(["r2", "bucket", "create", bucket]);
      if (r.ok) info(`Created R2 bucket ${bucket}.`);
      else if (/already exists|already own/i.test(r.out)) info(`R2 bucket ${bucket} is there.`);
      else throw new Error(`Could not create the R2 bucket ${bucket}${/enable R2|R2 is not enabled|10042/i.test(r.out) ? ": turn on R2 in the Cloudflare dashboard (R2 Object Storage) first" : ""}:\n${r.out}`);
    }
  }
  save();
  const apiBase = parseJsonc(readFileSync(join(API, "wrangler.jsonc"), "utf8"));
  const artifactsBase = parseJsonc(readFileSync(join(ARTIFACTS, "wrangler.jsonc"), "utf8"));
  const writeConfigs = () => {
    writeConfig(API, apiConfig(apiBase, state));
    writeConfig(ARTIFACTS, artifactsConfig(artifactsBase, state));
  };
  writeConfigs();

  // 4. Secrets: made once; existing ones are never replaced (that would sign everyone out or lose saved keys).
  step("Keys and secrets");
  const apiHas = dry ? null : secretsOf(API);
  const artifactsHas = dry ? null : secretsOf(ARTIFACTS);
  const apiSecrets = {};
  const artifactsSecrets = {};
  const missing = (has, name) => !has || !has.has(name);
  if (missing(apiHas, "BETTER_AUTH_SECRET")) apiSecrets.BETTER_AUTH_SECRET = secret();
  if (missing(apiHas, "KEY_ENCRYPTION_SECRET")) apiSecrets.KEY_ENCRYPTION_SECRET = secret();
  if (missing(apiHas, "ARTIFACT_SIGNING_SECRET") || missing(artifactsHas, "ARTIFACT_SIGNING_SECRET")) {
    apiSecrets.ARTIFACT_SIGNING_SECRET = artifactsSecrets.ARTIFACT_SIGNING_SECRET = secret();
  }
  if (!state.vapidPublicKey || missing(apiHas, "VAPID_PRIVATE_KEY")) {
    const pair = await vapidPair();
    state.vapidPublicKey = pair.publicKey;
    apiSecrets.VAPID_PRIVATE_KEY = pair.privateKey;
  }
  if (state.adminEmail && missing(apiHas, "ADMIN_EMAILS")) apiSecrets.ADMIN_EMAILS = state.adminEmail;
  if (missing(apiHas, provider.secret)) {
    const key = process.env[provider.secret] || (await hidden(`${provider.label} API key (from ${provider.keys}; not shown)`));
    if (key) apiSecrets[provider.secret] = key;
    else info(`No ${provider.label} key: the project chat will say which secret to set. Add it later with: pnpm --filter @myrel/api exec wrangler secret put ${provider.secret} --config ${CONFIG_NAME}`);
  }
  const names = Object.keys(apiSecrets);
  info(names.length ? `Setting ${names.join(", ")}` : "All secrets are already set; keeping them.");
  rl?.close();
  save();

  // 5. Configs and the web app.
  step("Building");
  writeConfigs();
  info(`Wrote apps/api/${CONFIG_NAME} and apps/artifacts/${CONFIG_NAME}`);
  if (dry) {
    info("(dry run) would build the web app, apply migrations and deploy both Workers.");
    return;
  }
  await run("pnpm", ["turbo", "run", "build", "--filter=@myrel/web"], { cwd: ROOT, quiet: true });
  info("Built the web app.");

  // 6. Deploy: the artifact Worker first, so the API knows its address.
  step("Deploying");
  const framedBy = state.appUrl;
  const artifactsUrl = await deploy(ARTIFACTS, artifactsSecrets);
  if (artifactsUrl) state.artifactsUrl = artifactsUrl;
  writeConfig(API, apiConfig(apiBase, state));
  save();
  await wrangler(["d1", "migrations", "apply", state.name, "--remote", "--config", CONFIG_NAME], { quiet: true });
  info("Applied database migrations.");
  const appUrl = await deploy(API, apiSecrets);
  if (appUrl) state.appUrl = appUrl;
  save();
  // The artifact Worker lets only the app's pages frame artifacts.
  if (state.appUrl !== framedBy) {
    writeConfig(ARTIFACTS, artifactsConfig(artifactsBase, state));
    await deploy(ARTIFACTS, {});
  }

  const url = state.appUrl ?? "your Worker's workers.dev address";
  console.log(`\n${green(bold("Your Myrel server is live:"))} ${bold(url)}`);
  info(first ? `Open it and create your account${state.adminEmail ? ` with ${state.adminEmail}` : " (sign-ups are closed; the first account is the admin)"}.` : "Updated to the newest code.");
  info("");
  info("Next, when you want them (see docs/self-hosting.md):");
  info(`- GitHub (repositories and pull requests): node scripts/create-github-app.mjs --origin ${url}`);
  info("- Your own domain: Workers & Pages > " + state.name + " > Settings > Domains & Routes in the Cloudflare dashboard");
  info("- Connect a computer: in Myrel open Devices > Connect a computer");
  info("- Update later: run the same command again.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
