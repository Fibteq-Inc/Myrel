---
title: Pull requests and CI
description: How Myrel opens pull requests and follows them for you.
---

Ask for a change in the project chat, for example "add a dark mode toggle to the settings page and open a pull request". Myrel works on its own branch, pushes it and opens a pull request.

## Which thread wrote a commit

Each commit an agent makes ends with a line naming its thread:

```
Myrel-Thread: https://myrel.example/projects/…/threads/…
```

So from GitHub's history (or `git log`, `git blame`) you can open the conversation behind any change. Only members of the project can open the link. Myrel adds the line during the turn without changing the repository's or your git settings, and the repository's own git hooks still run. On your computer it needs myrel-runner 0.46.0 or newer.

## Follow the pull request

The thread's **Pull request** tab shows:

- its state: Open, Draft, Merged or Closed
- checks: CI running, CI passed or CI failed
- reviews: Approved or Changes requested
- **Has conflicts** when it no longer merges cleanly

## What wakes the thread

The thread picks the work up again by itself when:

| On GitHub | What Myrel does |
|---|---|
| CI fails | Fixes it and pushes to the same branch |
| CI passes after the thread waited for it | Finishes the thread, or starts a [code review](/work/code-review/) when that is on |
| Someone requests changes | Makes the changes and pushes |
| Someone comments or asks a question | Answers in the thread |
| The pull request conflicts with its base branch | Brings the base branch in and resolves the conflicts |
| It is merged or closed | Says so and finishes the thread |

Review comments come from GitHub, not from you, so for anything beyond the pull request's scope Myrel checks with you first.

## Not finished while CI is red

A thread with an open pull request is not resolved while that pull request's CI is still running or failing on its latest commit. The agent ends its turn instead, and the thread picks the work up again when CI passes (or fails). A repository without CI is not held up.

## Merging

If your own GitHub account can merge into the repository, the **Pull request** tab shows **Merge**. A dialog asks how to merge and whether to delete the branch.

While CI is still running, the button says **Merge when CI passes** instead. Choose it and Myrel merges that commit once CI has finished and passed, so you don't have to come back for it. When [code review](/work/code-review/) is on, it waits for the review too, and does not merge if the review asks for changes.

It is chosen for one pull request at a time, always by a person: an agent cannot choose it. The tab shows who did, and any member of the project can cancel it. Myrel also cancels it, and tells you in the thread, when:

- new commits arrive, as you have not seen them
- CI fails, someone requests changes, or the branch starts to conflict
- it becomes a draft
- you can no longer merge into the repository on GitHub, or leave the project
- the project is archived
- it could not be merged within 24 hours

## Closing a pull request

Ask in the thread, for example "close that pull request, we went another way". Myrel closes it without merging and leaves the reason as a comment on it. It closes only pull requests its own thread opened, never one someone else opened, and a merged one cannot be closed.

The branch stays, so the pull request can be reopened. When Myrel thinks the branch can go, a card asks you: **Delete the branch** or **Keep the branch**. Only the person the thread works for, or the project's owner or an admin, can delete it, and Myrel never deletes the default branch, a protected branch or one another open pull request uses.

## Tasks on your computer

When the thread runs on [your computer](/computer/connect/), git uses your own login and the pull request is still opened through the Myrel app.
