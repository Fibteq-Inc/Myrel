---
title: Code review
description: A second agent reads each new commit of a pull request and sends back what to fix.
---

With the automatic code review on, every new commit of a thread's pull request is read by a second agent once its CI passes. It reads the change against the repository's own rules and sends what must change back to the agent that wrote it.

## Turn it on

**Project settings** → **General** → **Checks** → **Automatic code review**, then **Save**. It is off by default.

Each review is an extra agent run, on the computer the thread worked on (using your CLI's usage like any other task) or in the cloud when the thread worked there.

## What happens

1. The agent pushes a commit to its pull request, and CI passes on it.
2. A **Code review** card appears in its thread, and Myrel opens a reviewer thread just below it in the thread list. It runs with another CLI than the one that wrote the change when there is one: an agent grades its own work too kindly. The CLIs ticked under **Evaluator** in the same section are used first.
3. The reviewer reads the diff and the repository's rules (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` and `REVIEW.md` where they exist). It looks for bugs, security holes, broken rules and missing tests, not for taste or what CI already checks.
4. The card lists the findings by severity, and the first agent fixes the high and medium ones it agrees with and pushes. Once CI passes again, the next round reads the new commit.

The thread cannot be resolved while a review is running. There are two rounds per thread; after the second the agent asks you whether to merge as it is, fix the rest, or review once more.

The findings stay in Myrel: nothing is written on the pull request on GitHub.

## The card

| Shows | What it means |
|---|---|
| **High** | A real bug, security hole or broken rule: must be fixed before merging |
| **Medium** | Likely wrong or risky: should be fixed |
| **Low** | Worth knowing; may stay |
| **Could not be reviewed** | The review did not run; the card says why |
