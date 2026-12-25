---
title: Folders and where threads run
description: Decide where a project's threads run, in which order your computers are tried, and which folders they may use.
---

## Where threads run

**Project settings** → **Work** starts with the answer: **A thread you open now starts here**, with the computer (or **Cloud**), CLI, model and effort it would use right now, and what is next in line if that computer is off.

Under **Where threads run**, choose one:

| Option | When to use it |
|---|---|
| **Computer first** | On your computers while one of them is on; otherwise in the cloud |
| **Computer only** | The work needs your local files or tools; with all your computers off, a new thread does not start and says so |
| **Cloud only** | Nothing local is needed; threads run in a cloud sandbox and never touch your folders |

The list below shows your computers and the cloud, numbered in the order a new thread tries them. Each line says which CLI, model and effort is used there. Open a line to change it ([CLIs](/computer/clis/)). Other members' computers are in the list without a number: they take only their owners' threads.

Only owners and admins can change these; everyone in the project can see them.

Under each reply, the name of the computer or **Cloud** shows where it actually ran.

## The project's folders

Open a computer's line in **Project settings** → **Work** to see its folders:

- **Main**: the folder the agent works in. **Change** picks another.
- **Also allowed**: other folders it may open, for example a shared library next to your project. Choose **Add a folder**.

A computer's folders are changed only by its owner.

## Several computers

A project can have a folder on more than one of your computers, for example your laptop and a build server, each paired with its own `myrel-runner`.

1. In **Project settings** → **Work**, choose **Add a computer** under the list.
2. Pick the computer, its folder and its CLI, then add it.
3. To have new threads try it first, open its line and choose **Move to the top**. **Remove from project** takes only that computer off the project.

The model and effort belong to the CLI: two computers of a project that use the same CLI share them.

Which computer a thread works on:

- **Picked for the thread**: when the project is on one of your computers, the settings button under the thread's message box opens **How this thread works**, whose **Works on** row lists your computers. A computer picked there makes the thread wait for it, even when it is offline.
- **Cloud**: **Works on** also offers **Cloud**. Any member of the project can pick it, and from its next turn the thread works in the cloud, whoever writes in it. It starts there without the computer's CLI session and unfinished changes, on its own branch. Myrel can also open a thread in the cloud from the start when you ask for that, and says why at the top of the thread.
- **Where it started**: after its first turn, a thread stays on that computer, because its CLI session and unfinished changes are there.
- **Otherwise the first in the list**: a new thread goes to the first of your computers in **Project settings** → **Work**. If that one is offline, the next one that is online and has the thread's CLI takes over.

A thread runs only on a computer that belongs to the person it works for. When another member adds their own computer to the project, their threads run there.

## Git repositories

When the folder is a git repository, each thread works in its own copy (a git worktree) on a branch named `myrel/thr-…`. Threads running at the same time never change the same files, and your own checkout stays as you left it. You can turn this off in the [runner settings](/computer/runner/) with **Each thread in its own copy**, for every project on that computer.

### Working in the folder itself

Some projects need their threads in the folder itself, for example a game whose editor shows the changes as they happen. In **Project settings** → **Work**, under **When several threads work at once**, choose **In the folder itself, one at a time**. Only that project changes; every project starts with **Each in its own copy, side by side**.

Threads then work in your checkout, on the branch it is on. On each computer only one of the project's threads works at a time: another one that has something to do shows **Queued** and starts when the first one's turn ends. Threads do not switch your branch or put your changes aside, and commit only the files they changed.

When the project's threads can safely work at the same time (most of them answer questions or touch different files, say), choose **In the folder itself, side by side** instead. Then they work in the folder without waiting. Each one changes only the files its work needs and reads a file again before changing it, but two threads can still change the same file at once, so keep them one at a time when they often work on the same files. A thread that checks another thread's work (a visual check) still works in a copy of its own, and turns in the cloud always do.

Work a thread did in its copy before you changed this stays there; the thread starts a new session in the folder. It needs myrel-runner 0.37.0 or later; with an older one, the Work tab and the thread say to update it.

### Cloning and pushing

Your computer does not need a GitHub login of its own for the project's [connected repositories](/github/connect/). For each turn, Myrel lends git on your computer a short-lived token for them, the same one cloud turns use: only those repositories, only to clone and push, and never saved to disk. It is renewed during long turns and revoked when the turn ends. Their SSH addresses (`git@github.com:…`) go over HTTPS for the turn, and every other repository keeps using your own git login. It needs myrel-runner 0.21.1 or later, and only works on your own computer for repositories the person who connected them can push to.
