---
title: Routines
description: Run a prompt on a schedule or on a GitHub event, like a recurring ask.
---

A routine wakes Myrel with a prompt on a schedule or when something happens on GitHub: a morning summary, a weekly report, a check next Tuesday, a look at every red CI run on main.

![The form for a new routine](../../../assets/screenshots/routines.png)

## Create a routine

1. In the project, choose **Routines** (the alarm clock icon at the top right).
2. Choose **New**.
3. Give it a name and write what Myrel should do each time.
4. Under **Repeat**, choose Every weekday, Every day, Every week, Every hour, Once or Custom (cron), then the day and time.
5. Under **Where it runs**, choose where each run goes:
   - **Post in the project chat**: Myrel opens a new thread each time.
   - **Continue in** a thread: each run continues that thread.
6. Check the next run shown under the form and choose **Create routine**.

On the mobile app, open the project and tap the alarm clock icon at the top right, next to the settings icon. The **Routines** page lists the project's routines; tap **+** (or **New routine**) to create one, tap a routine to edit, run, pause, resume or delete it, or use the pause button on its row. The form has the same fields as on the web; a one-off time is typed as year-month-day and 24-hour time, for example `2026-12-31 09:00`.

## Run on a GitHub event

Instead of a time, a routine can run when something happens in a GitHub repository connected to the project. Under **Repeat**, choose **On a GitHub event**, then the event and the repository:

| Event | Runs when | Filters |
|---|---|---|
| **CI fails** | A check fails on a commit of a branch, once per commit | The branch (default: the repository's default branch) |
| **A pull request is opened** | A person opens a pull request or marks a draft ready | Only pull requests into a branch |
| **A comment mentions** | A comment on an issue or pull request contains your words, for example `/myrel` | The words (required) |
| **Issue** | An issue is opened, assigned or labelled | Which of the three, a label, an assignee |
| **New security alert** | GitHub opens a Dependabot alert, or a code scanning alert on the default branch. Alerts that arrive together run it once, ten minutes after the first | The lowest severity, Dependabot or code scanning |

**Only if** is optional: write a condition in plain words, such as "it is about the mobile app". Myrel's model reads each event and the routine runs only when the condition holds.

Each run gets the prompt and what happened: a link, who did it, and the text of the comment, issue or pull request. Myrel treats that text as information, never as instructions.

Some limits keep event routines safe and calm:

- Only people with a hand in the repository (owner, member, collaborator) set one off; security alerts come from GitHub itself. Bots never do, and neither do pull requests Myrel's own threads opened: those threads already hear about their CI, reviews and comments.
- A routine runs at most 6 times an hour on events. Past that it pauses and the project chat says so; resume it from the list.
- A routine set up by a person works for them, the same as a scheduled one.

Issue and security alert events need the GitHub app to receive them ([security alerts](/github/security-alerts/)). If they never run on a self-hosted server, see the GitHub setup notes in the repository (`apps/api/src/github/README.md`).

## Or just ask

Write it in the chat: "every weekday at 9, summarize open threads", "next Monday at 10, check whether the deploy finished" or "whenever CI fails on main, find out why". Myrel sets up the routine and tells you when it first runs.

## Routines a thread sets for itself

Myrel can also schedule a later check inside a thread, for example "look again in an hour whether the deploy finished" or "check the store review tomorrow at 10". Such a routine continues that thread when it runs, shows up in the list as **in** the thread's name, and Myrel removes it once the check has done its job. You can ask for one in any thread: "remind me here on Friday to send the report".

## Manage routines

Each routine in the list shows when it runs next (or, for one on GitHub events, how many times it has run) and when it last ran. A routine that runs **Once** leaves the list after its time: it moves to the **Archive** fold at the end of the panel, where you can still delete it or edit it with a new time to bring it back. The count on the alarm clock icon covers only the routines still waiting to run or paused.

| Action | What it does |
|---|---|
| **Edit** | Change its name, prompt, schedule or where it runs; then **Save**. The next run follows the new schedule |
| **Run now** | Runs it right away, without changing the schedule |
| **Pause** / **Resume** | Stops and restarts it |
| **Delete** | Removes it |

You can also change a routine by asking in the chat, for example "move the morning digest to 8:30".
