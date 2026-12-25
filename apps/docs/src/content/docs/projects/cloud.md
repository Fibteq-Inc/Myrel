---
title: The cloud sandbox
description: Prepare the sandbox cloud threads run in, with a setup script, variables and secrets.
---

A thread that runs in the cloud works in a Linux sandbox of its own. It comes with git, gh, Node, pnpm, Python and common document tools. What else your project needs is set in **Project settings** → **Work** → **Cloud** → **Setup script and variables**.

Owners and admins can change these. They apply only to cloud threads; a thread on [your computer](/computer/connect/) uses that computer's own tools and variables.

## Setup script

A bash script that prepares the sandbox, for example:

```bash
apt-get update && apt-get install -y ffmpeg
npm install -g turbo
```

- It runs as root in each new sandbox, before the agent starts. A thread's next message soon after uses the same sandbox, so the script does not run again.
- It stops at the first command that fails and may take 10 minutes. The time counts toward the turn.
- Repositories are not cloned yet when it runs, so install tools here, not a repository's dependencies.
- Its output shows in the turn's terminal. If it fails, the turn goes on without the rest, and the agent knows where to look.
- When you change it, the next turn starts in a fresh sandbox.

With **Limited internet**, add the hosts the script needs. `apt-get`, for example, needs `deb.debian.org`.

## Variables

One `NAME=value` per line, as in an `.env` file. Every member of the project can read them, so keep passwords and keys out of this list.

Some names are Myrel's own and cannot be used, such as `PATH`, `GITHUB_TOKEN` and names starting with `MYREL_`, `GIT_` or `ANTHROPIC_`.

## Secret variables

For values nobody should read back, such as a test API key. Myrel stores them encrypted and shows only their names from then on. To change one, add it again with its new value.

Know what they protect and what they don't:

- Agents in the cloud can use them, so anyone who can write in the project can have them used.
- Values of 12 characters or more are hidden in the turn's terminal. This catches accidents, not an agent that was talked into sending one somewhere.
- Use keys for test systems, with as few rights as possible, and choose **Limited internet** so the sandbox reaches only the hosts you allow.
