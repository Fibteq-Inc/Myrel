---
title: Instructions, memory and files
description: Tell Myrel how your project works, once, for every task.
---

Every task in the project works from three things: instructions and memory, in the **Memory and instructions** tab (the brain icon; **Memory** in the mobile app), and files, in the **Files** tab.

## Let Myrel get to know the project

After you connect a repository or a folder on your computer to a project that has no instructions and no memory yet, the project chat asks **Shall I get to know the project?** once. Owners and admins see it.

- **Get to know it** opens a thread that only reads: the README, `AGENTS.md` and `CLAUDE.md`, the packages, tests, CI and recent commits. It changes no code and opens no pull request.
- It then proposes a short draft of instructions, up to five memory notes and up to three routines. Each comes on a card of its own, and nothing is saved until you choose **Allow this change**.
- **Not now** puts the offer away for everyone in the project. You can still ask for the same in your own words.

It never starts by itself, and it counts towards your usage like any other task.

## Instructions

Rules every task in the project follows, such as the tone to write in, the branch to use or who to check with before something is published.

1. Open **Memory and instructions** → **Instructions**.
2. Write your rules in plain words.
3. Choose **Save instructions**.

You can also ask in a thread or in the project chat: "from now on, open every pull request as a draft". Myrel then shows the passage as it is now and as it would be on a card, and changes the instructions only when you choose **Allow this change**. The person the thread works for and the project's owners and admins can answer.

Under them, **From the repositories** shows the `AGENTS.md` and `CLAUDE.md` at the root of each connected repository. Agents follow those too, as coding CLIs read them from the checkout. They are shown read-only: change them in the repository (**Open on GitHub**). A `CLAUDE.md` that only points at `AGENTS.md` (`@AGENTS.md`) is left out.

## Memory

Notes Myrel keeps across tasks, so you don't explain the same thing twice: decisions you made and why, where the project is heading, how you like things done, facts about the project. Myrel writes and updates these itself; you can read and edit them.

Memory is not a status board. Myrel doesn't write the state of the work there (which pull requests are open or merged, version numbers, what is released), because that goes out of date within days; it looks that up on GitHub and in the thread's **PR** tab instead.

- **MEMORY** is the short index every task reads first.
- Choose **New** to add a note yourself, with a name, a one-line description and the content.
- Each note shows who last wrote it and when. Myrel sees those dates too, so it knows how old a note is.

### Notes that may be out of date

When Myrel finds a note that no longer matches the project and can't tell what is right, it doesn't delete it. It marks it **May be stale** with the reason, and the note gets a yellow strip.

- Choose **Still true** if the note is right after all.
- Choose **Delete** if it no longer applies.
- To fix it, open the note, change it and choose **Save**.

Myrel only deletes a note you agreed to remove. When a note changes, its previous version is kept: open the note and expand **Previous version** to see it, or choose **Bring this version back** and **Save** to undo the change.

### Memory upkeep

Notes go out of date as the project moves on. With **Memory upkeep**, Myrel checks them against the project now and then: once a number of threads have finished, and at most once a week, it opens a **Memory upkeep** thread. There it fixes notes that are plainly out of date, trims status lines that don't belong in memory, marks the ones it can't confirm, and asks you before deleting any.

At the top of the memory list, owners and admins pick how it runs:

- **Automatic**: on when tasks run on a CLI on your computer, off when they run in the cloud, so it never uses your plan by itself.
- **On**: always, including in the cloud.
- **Off**: never on its own.

**Check now** starts a check right away.

Where it runs and with which model is set under **Memory upkeep** on the project settings' **Models** tab, in **Advanced**:

- **Like the threads** (the default): the folder's CLI with the project's model, the same as a thread.
- **On a computer**: a CLI, model and effort of its own on one of your computers with the project's folder. Only that computer's owner sets or changes it, and upkeep then runs there whoever starts it.
- **In the cloud**: a CLI in the cloud, with the cloud's model. This uses your plan, so with **Automatic** it then also starts on its own in a project without a computer.

## Files

The **Files** tab holds everything uploaded to the project, and the files Myrel creates for you.

- **Upload** adds files here directly, or a whole folder with its subfolders. You can also drop files and folders onto the list.
- A file can be up to 95 MB, and one upload up to 1,000 files.
- Nothing is replaced: a folder or file whose name is taken comes in as `docs (2)`. `.git`, `node_modules` and system files such as `.DS_Store` are left out.
- Files you attach to a message are saved here too, under `uploads/`.
- Tasks can search inside the text files here, so you can ask "which file mentions the refund rule?". PDFs, Office files and images are not searched, but a task can open them.
- When Myrel creates a report or a document for you, it puts it here and links it in the thread.
