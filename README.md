<p align="center">
  <img src="apps/web/public/icon.svg" alt="Fibteq Myrel logo" width="96" height="96">
</p>

<h1 align="center">Fibteq Myrel</h1>

<p align="center">
  <strong>An open-source workspace where AI agents do the work inside your projects,<br>on your own computer or in the cloud, on a server you can host yourself.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/Fibteq-Inc/Myrel/releases/latest"><img alt="Desktop app for macOS, Windows and Linux" src="https://img.shields.io/badge/desktop-macOS%20%7C%20Windows%20%7C%20Linux-6d63ff"></a>
  <a href="https://play.google.com/store/apps/details?id=io.fibteq.myrel"><img alt="Get it on Google Play" src="https://img.shields.io/badge/Google%20Play-Android-34A853?logo=googleplay&logoColor=white"></a>
  <a href="https://www.npmjs.com/package/myrel-runner"><img alt="myrel-runner on npm" src="https://img.shields.io/npm/v/myrel-runner?label=myrel-runner"></a>
  <a href="https://github.com/Fibteq-Inc/Myrel/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Fibteq-Inc/Myrel/actions/workflows/ci.yml/badge.svg?branch=main"></a>
</p>

<p align="center">
  <a href="https://myrel.fibteq.io">Try it</a> ·
  <a href="https://docs.myrel.fibteq.io">Docs</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="docs/self-hosting.md">Self-host</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="https://github.com/Fibteq-Inc/Myrel/discussions">Discussions</a>
</p>

![On the home page, someone asks what needs them, then asks for a slow page to be fixed; the home coordinator proposes sending it to the website project, they tap Send, a thread starts, its question is answered from the home page, and the thread finishes](docs/images/demo.gif)

You ask for something in a project's chat. Myrel's **coordinator** opens a **thread** for it, and
a coding agent takes the task: your own Claude Code, Codex or another CLI in a folder on your
computer, or an agent in a cloud sandbox. It shows its plan as a live checklist, asks you when a
choice is yours, opens pull requests, publishes pages and reports back in the thread. The project
chat stays a short list of what was asked and where each piece of work stands. Above all of your
projects, the home page has its own **home coordinator**: ask it what waits for you, or ask for work
and it proposes which project to send it to.

<p align="center">
  <img src="docs/images/demo-mobile.gif" width="300" alt="The same in the mobile app: asking the home coordinator for a fix, tapping Send on its proposal, answering the thread's question from the home screen and opening the finished thread">
</p>

> **Status: early.** Everything below runs in production at
> [myrel.fibteq.io](https://myrel.fibteq.io). Expect breaking changes before 1.0.

## Get started

**Use the hosted service.** Sign up at [myrel.fibteq.io](https://myrel.fibteq.io), create a
project and ask for something.

**Host your own server** on your Cloudflare account, with one command (macOS, Linux or WSL):

```sh
curl -fsSL https://myrel.fibteq.io/self-host.sh | sh
```

It gets the code, logs in to Cloudflare, creates the database and storage, generates the
secrets, asks for your model key and deploys. Run it again to update. What it does step by step,
and the manual route, are in the [self-hosting guide](docs/self-hosting.md).

**Connect your computer**, so threads work in your folders with the CLI you already use and pay
for. In Myrel open **Devices → Connect a computer** and run the command it shows, with your
pairing code filled in:

```sh
curl -fsSL https://myrel.fibteq.io/install.sh | sh -s -- <pairing code> --server https://myrel.fibteq.io
```

It installs `myrel-runner` (and Node.js when it is missing, in your home folder, without sudo),
pairs the computer and keeps the runner going in the background. On Windows, or with the desktop
app, see [Connect a computer](https://docs.myrel.fibteq.io/computer/connect/).

**Get the apps.** [Desktop](https://github.com/Fibteq-Inc/Myrel/releases/latest) for macOS,
Windows and Linux (with the runner built in, so connecting the computer is one click) and
[Android](https://play.google.com/store/apps/details?id=io.fibteq.myrel). They connect to any Myrel
server.

## How it works

```mermaid
flowchart LR
  home["Home coordinator<br/>all of your projects"] -. "forward, after you tap Send" .-> chat
  you["You and your team"] -- ask --> home
  you -- ask --> chat["Project chat"]
  chat --> coord["Coordinator<br/>routes, never does the work"]
  coord -- opens --> t1["Thread"]
  coord -- opens --> t2["Thread"]
  t1 --> local["Your computer<br/>your CLI, your folder"]
  t2 --> cloud["Cloud sandbox<br/>a container per thread"]
  t1 & t2 -- plan, questions, results --> you
```

- **Home coordinator.** Your home page has its own chat above all of your projects. Ask it what
  waits for you, what finished or how a thread is doing; it reads your projects (only the ones you
  are a member of) and answers. When you want work done, it proposes a card naming the project
  and the message; nothing is sent until you tap **Send** (or edit it first), and then it goes to
  that project's chat as your own message. Tag a project or one of its threads with `@` to send a
  message straight there; the answer comes back to the home chat, with the thread's progress. Cards
  waiting for you in any project can be answered from the home page too. The home coordinator never
  opens threads or answers cards itself. It runs on the server's model, or on a CLI on your own
  computer, and can write a short morning summary.
- **Project chat and coordinator.** Each project has one chat. The coordinator reads each ask
  and opens a thread for each piece of work, passes your follow-ups to the right thread, and
  answers quick questions itself. Given a goal, it keeps opening the next piece of work on its own
  (overnight, say) and reports in the morning.
- **Threads.** A thread is one task with its own agent. It writes its plan as a checklist you
  follow live, replies in the thread, and puts choices to you as **decision cards** (several
  questions become one card you answer step by step). You can write to it while it works; your
  message reaches the running turn.
- **Where the work runs.** On your computer through `myrel-runner`, with Claude Code, Codex CLI,
  Antigravity CLI, OpenCode, Hermes Agent, Cursor CLI, Muse Code, Kimi Code, Qwen Code, MiniMax Code or DeepSeek Harness signed in
  with your own account; your CLI logins never leave the computer. Or in the cloud: OpenCode,
  Claude Code or Codex in the thread's own Linux container. Each thread can pick its computer, CLI,
  model and effort.
- **Asking first.** Agents ask in the thread before reaching files outside the project's folders,
  running commands their access level does not allow, or doing anything that cannot be undone.

## Features

**Work**

- **Artifacts:** pages, reports and small apps an agent publishes, versioned and served from a
  separate origin, to open next to the chat.
- **Research:** a deep web research with sources, run on a member's own Anthropic key after
  their OK, saved to the project's files.
- **Budgets:** an optional token or dollar limit per thread and per goal; at the limit the work
  stops and asks whether to go on.
- **Memory, instructions and files:** what the project has decided and how people want the work
  done, shared by every thread; plus a shared folder for uploads and results.

**Code and GitHub**

- Connect repositories through a GitHub App. Agents clone, branch and open **pull requests**
  without a GitHub login on the computer; the thread's PR tab shows the diff, CI and a merge
  button. Failing CI, review comments and conflicts wake the thread to fix them.
- **Issues:** read a repository's issues in Myrel, and have agents open, comment on and close them.
- On your computer, each thread works in its own **git worktree** and branch, so threads running at
  the same time never touch each other's files.

**Checks**

- **CI gate:** a thread is not resolved while its pull request's CI is running or red.
- **Code review:** a second agent, on another CLI, reads each new commit once CI passes and sends
  back what to fix.
- **Visual check:** for changes people see, a second agent opens the app in a browser at phone,
  tablet and desktop widths, in light and dark, and checks it against what the work must do.

**Automation**

- **Routines:** prompts on a schedule, once at a set time, or on a GitHub event (red CI, a new
  pull request, a comment with `/myrel`, a new issue).
- **Skills and connectors:** Agent Skills written in the app or taken from GitHub, and remote or
  local MCP servers, for yourself or per project.
- **SSH servers:** agents on your computer can reach servers you list, with a key per server and
  your OK on each connection.
- **Notifications:** in the app, by email and as push notifications.

**Team and apps**

- Members and roles per project. The home page lists what is going on and what closed recently
  across your projects, next to the home coordinator's chat.
- Usage per project and thread: model calls, sandbox minutes and an estimated cost under each reply
  (work on your own computer runs on your CLI's plan and shows none).
- English and Turkish, light and dark, on web, desktop and Android.

**Models.** The coordinator and cloud agents use Fireworks, Anthropic or OpenAI, optionally through
Cloudflare AI Gateway. Each project can bring its own provider, model and key.

## Self-hosting

Myrel is one Cloudflare Worker with Durable Objects, D1, R2 and Containers: no servers to manage.
`self-host.sh` above sets it up; the [self-hosting guide](docs/self-hosting.md) covers deploying
from Git with Workers Builds, every variable and secret, the GitHub App, email, push, the code
sandbox and updating.

## Development

Requires Node 24.22.1+ (see `.node-version`) and pnpm 10.

```sh
pnpm install
cp apps/api/.dev.vars.example apps/api/.dev.vars    # set BETTER_AUTH_SECRET and a model key
cp apps/artifacts/.dev.vars.example apps/artifacts/.dev.vars
pnpm db:migrate:local                               # applies D1 migrations to the local database
pnpm dev                                            # API on :8787, artifacts on :8788, web on http://localhost:5173
```

Open http://localhost:5173, create an account (sign-ups are on locally), create a project and ask
for something. Before pushing, run `pnpm check:changed`: it type-checks and tests the packages your
branch changes and the ones that depend on them. After changing `packages/db/src/schema.ts`, run
`pnpm db:generate` to create a migration.

The README's GIFs and the guide's screenshots come from a local Myrel filled with made-up data:
`pnpm --filter @myrel/docs demo-gif` and `pnpm --filter @myrel/docs screenshots` (see
[apps/docs/README.md](apps/docs/README.md)).

### Architecture

```mermaid
flowchart LR
  clients["Web, mobile and desktop apps"]
  subgraph worker["Cloudflare Worker: myrel"]
    assets["Static assets<br/>(apps/web)"]
    api["Hono API /api/*<br/>Better Auth"]
    pa["ProjectAgent DO<br/>coordinator, project chat"]
    ta["ThreadAgent DO<br/>one per thread, MCP tools"]
    ra["RunnerAgent DO<br/>one per paired computer"]
    sb["Sandbox DO + Container<br/>cloud agent per thread"]
  end
  runner["myrel-runner<br/>your computer, your CLI"]
  d1[("D1<br/>users, projects, skills")]
  r2[("R2<br/>files, artifacts")]
  llm["LLM provider<br/>Fireworks, Anthropic, OpenAI"]
  clients --> assets
  clients --> api
  clients -- WebSocket --> pa
  api --> d1
  pa -- start_thread, message_thread --> ta
  ta -- request_coordinator --> pa
  ta -- cloud turn --> sb
  ta -- local turn --> ra
  runner -- outbound WebSocket --> ra
  sb -- MCP --> ta
  runner -- MCP --> ta
  pa --> r2
  pa --> llm
  sb --> llm
```

- **API**: [Hono](https://hono.dev) on Cloudflare Workers, [Better Auth](https://better-auth.com),
  D1 through [Drizzle](https://orm.drizzle.team).
- **Coordinator**: one `ProjectAgent` Durable Object per project runs a small provider-neutral loop
  (`apps/api/src/llm`) that routes; it can also run on a member's own Claude Code.
- **Thread agents**: each turn is one run of a coding agent, in the thread's
  [Cloudflare Sandbox](https://developers.cloudflare.com/sandbox/) or the person's CLI through the
  runner. It talks to people through Myrel's tools over MCP (`reply`, `update_plan`,
  `ask_decision`, `publish_artifact`, `request_coordinator`, `resolve_thread` and more); the
  `ThreadAgent` Durable Object keeps the thread's state between turns.
- **Local runner**: `myrel-runner` keeps an outbound WebSocket to a `RunnerAgent` Durable Object,
  so no port is opened on your computer. See [its README](packages/myrel-runner/README.md).
- **Clients**: web (Vite, React 19, TanStack Router and Query, Tailwind CSS 4), mobile (Expo) and
  desktop (Tauri 2), sharing `packages/protocol`, `packages/client` and `packages/i18n`.

More detail is in [docs/architecture.md](docs/architecture.md).

```
apps/api           Hono Worker, Durable Objects (ProjectAgent, ThreadAgent, RunnerAgent, Sandbox)
apps/artifacts     Worker that serves artifacts from their own origin
apps/web           Vite + React SPA (also serves install.sh and self-host.sh)
apps/mobile        Expo app for Android and iOS
apps/desktop       Tauri 2 desktop app with the runner built in
apps/docs          the user guide at docs.myrel.fibteq.io (Astro Starlight)
packages/protocol  shared types and zod schemas
packages/client    typed API client + reconnecting project socket
packages/i18n      UI strings (en, tr) for web and mobile
packages/db        Drizzle schema and D1 migrations
packages/runner-core     harness adapters shared by the sandbox and the runner
packages/myrel-runner    @fibteq/myrel-runner, the local daemon (myrel-runner-alias: its short npm name)
scripts/           self-host.mjs, create-github-app.mjs
docs/              self-hosting, architecture, maintainer notes
ee/                commercial features: hosted plans and billing (ee/billing)
```

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Report vulnerabilities
privately as described in [SECURITY.md](SECURITY.md), and follow the
[Code of Conduct](CODE_OF_CONDUCT.md). Questions and ideas go to
[Discussions](https://github.com/Fibteq-Inc/Myrel/discussions). If Myrel is useful to you, a star
on GitHub helps others find it.

## License

Fibteq Myrel is open core:

- Everything outside `ee/` is licensed under the
  [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). If you run a modified Myrel
  as a network service, you must offer its source to its users.
- Code in [`ee/`](ee/) is licensed under the [Fibteq Myrel Enterprise License](ee/LICENSE). It is
  source-available but needs a commercial license for production use.

"Fibteq" and "Fibteq Myrel" are names of Fibteq. The licenses cover the code, not the names or
logos; a fork you distribute should use its own name.
