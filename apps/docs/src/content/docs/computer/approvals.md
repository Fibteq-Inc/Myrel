---
title: Approve access
description: Answer when a task on your computer needs more than it is allowed.
---

Tasks on your computer stay inside the project's folders and follow the access level you set for the runner. When Claude Code needs more, it asks you in the thread with a card. Other CLIs can't ask mid-task; see [Choose a coding CLI](/computer/clis/).

## A folder outside the project

| Button | What happens |
|---|---|
| **Allow once** | The task may use the folder until it finishes this turn |
| **Add to project** | The folder joins the project's folders; tasks use it without asking |
| **Don't allow** | The task goes on without it |

## A command it may not run on its own

| Button | What happens |
|---|---|
| **Run it** | Runs this command and asks again for the next one |
| **Allow commands this turn** | Runs commands in the project's folders without asking until the turn ends |
| **Don't run** | Skips it; the task carries on without it |

## Set how much it may do on its own

**Devices** → your computer → **Settings** → **What the CLI may do on its own**. See [Update and configure the runner](/computer/runner/).

## Permission rules for the whole project

Owners and admins can keep one list of rules for every CLI that works on members' computers, under **Project settings › Work › Permission rules**, instead of setting up each CLI on its own.

- Each rule is **Allow**, **Ask** or **Deny**, for a **command** (`git push *`: git push with anything after it), **editing** or **reading files** (`infra/**`, `.env*`, `~/.aws/**`), a **connector tool** (`github.create_*`) or a **web page** (`*.example.com`).
- The last rule that matches a step decides it. A step no rule matches follows the computer's access level.
- Myrel's own limits always hold, whatever a rule allows: pull requests and issues go through Myrel, and SSH keys stay unread.

Not every CLI can apply every rule:

| CLI | Applies |
|---|---|
| Claude Code | Every rule; **Ask** rules come to you as a card. A deny always wins over an allow there, whatever their order. |
| OpenCode | Command, file and connector rules. **Ask** declines, since it can't ask mid-task. |
| Hermes Agent, Kimi Code, Qwen Code, MiniMax Code, DeepSeek Harness | Rules for the steps the CLI asks permission for. What it does without asking, at your access level, they can't stop. **Ask** declines. |
| Codex, Cursor CLI, Antigravity CLI, Muse Code | None. |

When a CLI can't apply some of the rules, the turn's terminal says which. The rules need an up-to-date myrel-runner; with an older one, turns run with the access level only and say so.
