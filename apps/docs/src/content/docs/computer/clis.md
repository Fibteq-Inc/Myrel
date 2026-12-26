---
title: Choose a coding CLI
description: Which CLIs Myrel can use on your computer, and how to pick one for a task.
---

On your computer, tasks run through a coding CLI you already have.

| CLI | Command | Can ask you mid-task | Notes |
|---|---|---|---|
| Claude Code | `claude` | Yes | Asks before opening other folders or running commands it isn't allowed to |
| Codex CLI | `codex` | Yes | Asks before a command or file its sandbox doesn't allow (for example `git push`). Needs a Codex with `codex app-server` |
| Antigravity CLI | `agy` | No | A step that needs approval ends the run, which then says what stopped it |
| OpenCode | `opencode` | With **Automatic** | With **Automatic**, its model judges each shell command and asks you about the ones it is unsure of (OpenCode 2, runner 0.41.0 or newer). Doesn't run shell commands with **Only read** and **Edit files** |
| Hermes Agent | `hermes` | No | Needs `hermes pm install --extra acp` once |
| Cursor CLI | `cursor-agent` | No | Below **Full access**, commands run in Cursor's sandbox, without network |
| Muse Code | `muse` | No | Below **Full access**, it writes only in the project's main folder |
| Kimi Code | `kimi` | No | Doesn't run shell commands below **Full access** |
| Qwen Code | `qwen` | No | Doesn't run shell commands below **Full access** (with **Auto**, its own safety check decides). Runs on the model set in Qwen Code. Needs runner 0.39.0 or newer |
| MiniMax Code | `mcode` | No | Doesn't run network commands or touch files outside the project's folders below **Full access** (with **Auto**, its own safety check decides). Has no sandbox, so other shell commands still run. Needs runner 0.48.0 or newer |
| DeepSeek Harness (experimental) | `dsh` | No | Works at most as with **Edit files**, also with **Automatic** and **Full access**: its sandbox lets commands and edits write only in the project's main folder, and steps that need approval are declined. The sandbox covers files, not the network. See [DeepSeek Harness](#deepseek-harness) |

Install the CLI and sign in to it before you pair the computer. CLIs that can't ask mid-task stay inside the project's folders, so add any folder they need under **Also allowed** ([Folders](/computer/folders/)).

## The project's default

When you give a project its folder, you pick its **Coding CLI**. Every task uses it unless you choose otherwise.

To change it later, open **Project settings** → **Work**. Each of your computers in the project has a line there, for example **Claude Code · Opus · High**: open it to pick the CLI, its model and effort, and the Claude Code account when the computer has several. The **Cloud** line shows the CLI and model cloud threads use. The model and effort are kept per CLI, so two computers with the same CLI share them. CLIs no computer of the project uses by default have theirs under **Models** → **Advanced**.

## Pick a CLI for one ask

The CLI button under **Give Myrel a task** shows which CLI the next ask will use.

![The CLI picker under the composer](../../../assets/screenshots/cli-picker.png)

- **Project default** uses the project's CLI.
- Tick one CLI to use it for this ask.
- Tick several and Myrel picks the one that fits the task, skipping one that is at its limit. The thread then says which one it picked and why.

## Change it for a thread

In a thread, one button under the message box sums up how it works, for example **Claude Code · Opus · High**. It opens **How this thread works**, with everything in one place:

- At the top, what the thread runs with and where each part comes from: **this thread**, **project default** or **CLI's default**.
- **Works on**: the project's default computer, another of your computers in the project, or **Cloud**.
- **CLI and model**: the CLIs installed there, the project's default marked. The thread's CLI shows its models right under it; pick one, or the one marked **project default** to follow the project again.
- **Effort**: only the levels the model takes. **Default** follows the project's choice, shown in brackets.
- **Make project default** (owners and admins) saves what the thread runs with as the project's default for that computer, so new threads start with it. **Back to defaults** drops the thread's own picks.

The panel stays open while you pick, so you can switch the CLI and then pick its model. Changes apply from the thread's next turn.

Only the person whose computer the thread works on can change these; others see the same button read-only. In the cloud, any member can pick the CLI and the project's model runs.

## Continue a session from your terminal

Work you began in Claude Code in a terminal can go on as a thread, without explaining it again.

1. Open the project's **Threads** tab and choose **Sessions on my computer**. The button shows when one of your computers with Claude Code has the project's folder.
2. Pick a session. The list has your latest ones in that folder, with the start of your first message, when you last used it and its branch.
3. Give the thread a name if you like, and say what comes next.
4. Choose **Continue as a thread**.

Good to know:

- **Only you see the list.** It is read from your computer when you open it, and Myrel does not store it.
- **Members see a summary, not the old conversation.** The thread starts with a short summary the agent writes. The agent knows the whole conversation and may mention it, so don't share a session that holds something the project's members should not learn.
- **Your session stays as it is.** The thread works from a copy, on that computer and with Claude Code's own login there.
- **Changes you did not commit stay in your folder.** When threads work in their own copies, the thread starts from your last commit; the agent looks in your folder for the rest and says so.
- It works with Claude Code only, and needs a recent `myrel-runner`; the dialog tells you when to update.

## More than one Claude Code account

If you have two Claude Code logins, for example a personal one and one from work, the computer can keep both and each thread picks one. Add the second on the computer:

```sh
npx myrel-runner claude add "Work"
npx myrel-runner claude rename default "Personal"
```

`claude add` opens Claude Code's own sign-in in a folder of its own (`~/.myrel-runner/claude/work`). The login stays in that folder: neither the runner nor Myrel reads or keeps it. `rename default` names the login you already had. `npx myrel-runner claude list` shows each account and whether it is signed in, `claude login "Work"` signs in again, and `claude remove "Work"` forgets one.

Then:

- **How this thread works** lists **Claude Code · Personal** and **Claude Code · Work** under **CLI**, each with how much of its 5-hour limit is used.
- **Project settings › Work**, on your computer's line, sets which account the project's threads use by default.
- **Project settings › Models › Coordinator** sets which account the coordinator uses, when it works with Claude Code on that computer.
- **Devices** shows each account's limits on its own.

A thread that switches accounts starts a new Claude Code session, with the thread's history. A new account has none of your `~/.claude` settings or plugins. If an account is removed from the computer, the thread's next turn runs with Claude Code's own login and says so. Use accounts that are all yours: Claude's terms don't allow sharing a login with someone else. Needs runner 0.34.0 or newer.

With runner 0.47.0 or newer, **Devices › CLIs** also has **Add account**. It starts Claude Code's own browser sign-in on that computer; after you sign in, paste the code Claude shows into Myrel. The login itself stays in the account's folder on the computer.

Each account's **settings.json** button opens an editor there too. Secret values show as random placeholders: keep one to preserve its value, replace it to set a new value, or remove it. In `env`, every variable is hidden this way except model names, base URLs, timeouts, token limits and `ENABLE_`/`DISABLE_`/`CLAUDE_CODE_` switches. Hooks, `permissions` and `apiKeyHelper` in this file run commands on the computer, so editing it from Myrel is as powerful as the **full** access level. The runner restores the original values while saving and refuses to overwrite a file that changed after you opened it. Myrel's server does not store the settings file. Turning off remote changes with `myrel-runner settings remote off` also turns off these controls. Below the **full** access level, Claude Code turns run no hooks, whether they come from this file, the project's `.claude/settings.json` or a plugin.

## What a folder's own settings can do

A repository can carry settings for the CLIs that work in it. Below the **full** access level Myrel keeps them from going beyond the access you set, where the CLI lets it:

- **Claude Code** loads only your own settings, not the folder's `.claude/settings.json` or `settings.local.json`. Its `CLAUDE.md` files, with the files they import from inside the folder, still reach Claude Code: Myrel passes them itself. Skills, agents and commands under the folder's `.claude` load only at **full**.
- **Cursor CLI** trusts the folder for you only at **full**. Below it, Cursor works only in folders you trusted in Cursor yourself: run `cursor-agent` there once and trust it.
- **OpenCode** has no switch for this: it loads the folder's `opencode.json` and `.opencode` plugins at every level, and the turn's terminal says so when a folder has them.
- **Hermes Agent** and **MiniMax Code** may run commands they judge safe even at **read**; their turns say so.

## GLM with OpenCode

[Z.ai's GLM Coding Plan](https://docs.z.ai/devpack/overview) works with OpenCode, so your threads can run on GLM models with your own plan. On the computer:

1. Install [OpenCode](https://opencode.ai) 2.x.
2. Run `opencode auth login zai-coding-plan` and paste a key made for the Coding Plan. Plan keys and Z.ai's pay-as-you-go keys are separate: a pay-as-you-go key is billed to your balance, not your plan.
3. Run `opencode models` and check that it lists `zai-coding-plan/…` models.
4. Restart the runner so Myrel reads the list again (it also does so every 6 hours).

Then pick **OpenCode** and a model that starts with `zai-coding-plan/` in **How this thread works**, or as the project's default on your computer's line in **Project settings › Work**. Models that start with `zai/` use Z.ai's pay-as-you-go API instead.

- Sign in with that command rather than setting `ZHIPU_API_KEY` in the runner's environment: commands a thread runs can read that variable.
- As for every OpenCode thread, shell commands need **Automatic** or **Full access**. With **Automatic**, judging a command is one more call to your plan's model, except for commands that only look at the project's folders and repeats of one it allowed in the same turn. Pick a faster model for it in **Settings** for all your projects, or per project on your computer's line in **Project settings › Work**, under **Advanced** (runner 0.42.0 or newer).
- Myrel shows no plan limits for it; see your usage on Z.ai.
- Z.ai's terms allow the plan only in [the tools it supports](https://docs.z.ai/devpack/tool/others), for one person. Don't share your key with others.

## DeepSeek Harness

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) is DeepSeek's open-source agent harness. Its makers call it a developer preview that will have breaking changes, and it has had no security audit, so Myrel marks it **Experimental** in the CLI picker and never gives it more than **Edit files**:

- Install it with npm (`npm install -g @deepseek-ai/dsh`, Node.js 24.9 or newer) so `dsh` is on your `PATH`, and set up its DeepSeek sign-in or API key once, for example in its web UI (`dsh web`). Myrel never reads its credentials.
- Each turn runs its ACP profile (`dsh --profile acp`) in the project's folder. With **Only read** its sandbox is read-only; otherwise it writes only in the project's main folder. Whatever needs approval is declined, since it can't ask you mid-task.
- The model picker lists the models DeepSeek Harness offers; the effort levels show for its default model.
- A connector that runs as a command on your computer is left out of the turn when its command isn't on the `PATH`.
- It has no update command of its own, so Devices shows no **Update** button for it: update it with `npm install -g @deepseek-ai/dsh@latest`.

## The coordinator on your CLI

The coordinator, which routes every message in the project chat, normally works with the server's model. You can have it work with Claude Code on your own computer instead, in **Project settings › Models › Coordinator**:

- Choose **On a computer** instead of **On Myrel's server**. Then pick the **Computer** (one of yours that has the project's folder), the **CLI**, and its **Model** and **Effort** from the CLI's own list. These show only while a CLI is picked.
- **Account**: when the computer has [more than one Claude Code account](#more-than-one-claude-code-account), which one pays for the coordinator's turns. Without a pick it uses Claude Code's own login, and an account later removed from the computer falls back to it too.
- Each coordinator turn then runs on that computer with your subscription, and any member's message starts one. Myrel shows no cost for them.
- The CLI gets none of its own tools: no commands, files or web, whatever the computer's access level. It works in an empty folder of its own, with only Myrel's coordinator tools, and starts a fresh session each turn.
- When it cannot answer (the computer is offline, the runner is too old, the CLI fails or is at its limit), the server's model answers that turn. A CLI turn that already did something and then stopped is not repeated; the chat says it stopped.

Only the computer's owner turns this on or changes it. Other owners and admins see whose computer it runs on and can switch it back to the server's model. Only Claude Code can do this for now, since it can run without its own tools. Needs runner 0.38.0 or newer.

## Usage limits

For Claude Code and Codex, the computer's **Overview** tab in **Devices** shows how much of the 5-hour and weekly limits you have used, for each Claude Code account on its own. The CLI picker marks a CLI **near its limit** or **at its limit**.
