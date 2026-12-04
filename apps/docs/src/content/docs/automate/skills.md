---
title: Skills
description: Teach Myrel how you want a kind of work done.
---

A skill is a set of instructions (and optionally scripts and references) for a particular kind of work: your release checklist, your brand's writing style, how to prepare a client report. Myrel reads it when a task calls for it.

## Your skills and project skills

- **Settings** → **Skills** (**Your skills**): skills you can use in any of your projects.
- **Project settings** → **Skills**: skills for one project, shared with its members. Your own skills are turned on per project here too.

## Add a skill

| Option | When to use it |
|---|---|
| **From GitHub** | The skill is in a public repository. Paste `owner/repo`, a folder link or a skills.sh link |
| **Write one** | Write the name, a description and the instructions here |
| **Upload a folder** | You have the skill as a folder on your computer |

**Find skills on skills.sh** opens a catalog of public skills. For a skill from GitHub, **Update from GitHub** pulls its latest version.

## Risky commands

Before Myrel adds a skill from GitHub or an upload, or updates one from GitHub, it reads the skill's files for commands that could harm the computer the agent runs on: code downloaded and run straight away (`curl … | sh`), deleting a whole disk or home folder, reading keys and passwords (`~/.ssh`, `.env`, the keychain), sending files to another server, hidden or encoded commands, changes that stay on the computer (`crontab`, shell startup files, `/etc`), `sudo`, turning off an agent's permission checks, and text that tries to steer the agent. If it finds any, the skill is not added yet: you see each line with its file, line number and why it is risky, and choose **Add anyway** or **Cancel**. Your confirmation covers those exact files; if the skill changes on GitHub before you confirm, you see the new version's findings instead. A skill with nothing found is added straight away, and a skill you write yourself is not checked. The check catches common patterns, not every trick, so add skills only from sources you trust.
