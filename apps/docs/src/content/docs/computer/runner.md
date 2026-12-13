---
title: Update and configure the runner
description: Keep myrel-runner up to date and choose what it may do on its own.
---

Everything about your computers is on the **Devices** page. Your computers are listed on the left, each with a line on how busy it is and labels for what needs a look: a CLI account near its limit, memory nearly full, a new myrel-runner. Choose a computer to see its tabs on the right: **Overview** (usage and CLI limits), **CLIs**, **Folders** and **Settings**. On a phone, the list comes first and a computer opens in its place.

![The Devices page with a connected computer](../../../assets/screenshots/devices.png)

## Update

When a new myrel-runner is out, the computer's label in the list says so, and its page shows an **Update** button.

- The update waits for running tasks to finish; **Update now** restarts right away, and stopped tasks continue by themselves afterwards.
- If the new version doesn't start, the computer goes back to the previous one and tells you why.

The **Update** button works for a runner installed with `npx myrel-runner service install`. A runner started in a terminal is updated by stopping it and running `npx myrel-runner@latest start`. The desktop app updates its runner with the app.

## Update a CLI

The **CLIs** tab lists the coding CLIs on the computer with their versions. Each one that has an update command of its own (Claude Code, Codex, OpenCode, Cursor CLI, Hermes Agent, Kimi Code, Qwen Code, MiniMax Code, Antigravity CLI) has an **Update** button; Muse Code and DeepSeek Harness have none, so update them the way you installed them (DeepSeek Harness: `npm install -g @deepseek-ai/dsh@latest`).

- The button runs the CLI's own update command on the computer, which updates it the way it was installed. Only you, the computer's owner, see it.
- If the CLI is working on a task for Myrel, the update waits for it to finish, for up to 10 minutes. New tasks for that CLI wait while it updates.
- The row then shows the new version, "Version unchanged" with what the CLI said (already the newest, or the command it wants you to run, for example for an npm install), or why it could not update.
- With changes from Myrel turned off on the computer (`myrel-runner settings remote off`), the button is off too.

## Settings

Choose your computer, then the **Settings** tab. Removing a computer from Myrel is at the bottom of the same tab.

![Runner settings on the Devices page](../../../assets/screenshots/runner-settings.png)

**What the CLI may do on its own**

| Level | What it means |
|---|---|
| **Only read** | Looks at files and changes nothing |
| **Edit files** | Changes files in the project's folders and asks before running commands |
| **Automatic** (recommended) | Claude Code runs the steps it judges safe (tests, builds, commits) and asks about the rest, and so do Codex and OpenCode 2; other CLIs work as with Edit files |
| **Full access** | Runs any command without asking. Only for projects you trust; Myrel asks you to confirm |

**Each thread in its own copy**: in a git repository, each thread works in its own worktree and branch. Off here, it is off for every project on this computer; to work in the folder itself in one project only, see [Working in the folder itself](/computer/folders/#working-in-the-folder-itself).

**Update by itself**: installs a new myrel-runner when no task is running.

The computer has to be online to change these. To allow changes only at the computer itself, run `myrel-runner settings remote off` there.

## Usage

While the computer is online, its **Overview** tab shows how busy it is, side by side: CPU, memory used of the total, swap on Linux, free space on the disk the runner is on, and how many CLIs it is running for Myrel. The bars turn yellow at 70% and red at 90% (a disk only when it is nearly full); with memory nearly full, or no swap at all, a note says a CLI may be stopped by the system when memory runs out.

The same figures appear in one line next to each of your computers where you pick one: the thread settings panel, the project's folder popover and Project settings › Folders. Other members of the project never see them.

The runner measures every 25 seconds and sends numbers only, never process names or paths. Myrel keeps the latest reading only while the computer is connected, and only you see it. To stop sending it, run `myrel-runner settings stats off` on the computer. Needs runner 0.29.0 or newer.

## Usage limits

For Claude Code and Codex, the **Overview** tab shows the 5-hour and weekly limits in one row per account and how much you used; hover a limit to see when it resets.
