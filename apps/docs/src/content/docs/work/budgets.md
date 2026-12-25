---
title: Budgets
description: Cap how much a thread or a goal may use before it stops and asks you.
---

A budget caps how much one thread, or the coordinator working toward a goal, may use. When it is full the work stops and you decide whether it goes on. Budgets are off by default.

## Turn them on

**Project settings** → **Checks** → **Budget**. There are two switches, each with its own limits:

- **Per thread**: every thread of the project gets this budget. Starts at 20 million tokens or $10.
- **Per goal**: when you give the coordinator a goal to work toward, its own turns and every thread it opens for the goal count together. Starts at 100 million tokens or $50.

Each budget has two limits, and either one can be left empty (**No limit**):

| Limit | What counts |
|---|---|
| **Tokens (millions)** | Every turn's input and output tokens, cached ones included, on your computer too |
| **Dollars (cloud turns)** | Only turns Myrel puts a price on: cloud turns, and the coordinator on the server's model. Work on your own computer uses your CLI's login and has no price, so it never counts here |

Owners and admins change these settings; on the phone they are under the project's settings too.

## What happens

1. At 80%, a line in the thread says how much of the budget is used.
2. When a limit is reached, the thread's turn stops, and the person the thread works for gets a card: **+50%**, **+100%** or **Stop**. A project owner or admin may answer it too.
3. **+50%** or **+100%** raises the budget and the work goes on where it stopped. **Stop** leaves the thread stopped.

While the budget is full no new turn starts, so CI results, routines and notes from other threads wait. When you write in the thread again, the card comes back.

A thread Myrel opens to check another one (a [visual check](/work/visual-check/) or a [code review](/work/code-review/)) has a budget of its own.

When a goal's budget runs out, the goal ends, as if its time were up.

## One thread's budget

A thread's **Statistics** button, under its message box, shows its budget next to what it used: **this thread's own** or **the project's**. **Change** sets a budget for that thread alone; **Use the project's** goes back to the project's. The card's **Stop** leaves this way open too.

![A thread's statistics](../../../assets/screenshots/thread-statistics.png)

## A goal's budget

A goal's banner at the top of the project chat shows what it used against its budget, with **Change** next to it. A budget you name when you give the goal ("until 9 tomorrow, at most 5 dollars") wins over the project's.

## When a CLI reaches its usage limit

This is your subscription's own limit, not a Myrel budget. When Claude Code or Codex on your computer stops at it, the thread says when the limit resets and continues by itself after that, where it left off. Until then it shows **Continues** with the time.

- To go on sooner, pick another CLI or account in the message box and write in the thread.
- **Stop** ends the wait; the thread then continues when someone writes.
- CI results, routines and notes from other threads wait for the reset too.

It is on by default. Owners and admins turn it off with **Project settings** → **Checks** → **Budget** → **Continue when the usage limit resets**.

## Cost per merged pull request

To see what finished work costs, **Per merged pull request** shows the tokens and estimated cost behind each merged pull request:

- in a thread's statistics: what the thread used, divided by its merged pull requests;
- on the [Usage](/account/usage/) page: the pull requests merged in the chosen range, and every turn of the threads that opened them.
