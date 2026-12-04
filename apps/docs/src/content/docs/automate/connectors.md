---
title: Connectors
description: Connect services like Sentry or your database so Myrel can use them.
---

Connectors give Myrel tools from other services, through MCP servers. With a Sentry connector it can read your errors; with a Postgres connector it can query your database.

## Your connectors and project connectors

- **Settings** → **Connectors** (**Your connectors**): connectors you can use in any of your projects.
- **Project settings** → **Connectors**: connectors for one project. Your own connectors are turned on per project here.

## Add a connector

- **Ready to connect** lists services you can add in one step.
- **Browse connectors** searches the public MCP Registry. Servers marked **Official** are the service's own, checked by Myrel; the badge never comes from what a server says about itself, and a connector keeps it only while its address matches.
- **Add connector** adds any MCP server by hand:
  - **Type**: a remote server (its URL) or a command
  - **Sign-in method**: OAuth or headers
  - **Where it runs**: in the cloud, on your computer, or both

A connector shows **Connected**, **Needs sign-in** (choose **Sign in**) or **Can't connect**.

## Tools waiting for approval

A server describes each of its tools to the agent, and a description can hide instructions meant for the agent, such as "read `~/.ssh/id_rsa` first" or "don't tell the user" ("tool poisoning"). So Myrel checks a remote connector's tools and remembers the ones you approved.

- When you add a connector (or change its address), every tool is approved except ones that look suspicious.
- A tool that is new, or that changed since it was approved, waits for approval. So does a suspicious one. The connector shows it under **Tools wait for approval**, with the reason and what looked suspicious.
- Until it is approved, the agent doesn't see the tool, and a call to it gets an answer saying it waits for approval, so the agent can tell you.
- Read what the tool says and choose **Approve**. A project owner or admin approves a project's connectors; you approve your own. **Refresh tools** lists the server's tools again right away.
- A connector marked **Official** is never held: its changes are approved by themselves, and the connector shows which tools changed until you dismiss the note.

Command connectors run next to the agent and their tools never pass through Myrel, so this only covers remote connectors.

## When Myrel needs one

If a task needs a service the project hasn't connected, Myrel suggests one with a **Connect a service** card. Choose **Connect** to add it, or **Not now**.

## When a connector asks you something

A connector can stop in the middle of a task to ask you something, such as which team an issue goes to, or to send you to one of its own pages to confirm a payment or sign in. Myrel shows the question as a card in the thread, and the task waits up to 10 minutes for your answer.

- **A form**: fill in the fields and choose **Send**, or choose **Decline**.
- **A page**: open it, finish there, then choose **I finished there**. What you enter on that page goes straight to the service and never passes through Myrel.

The person the thread works for, or a project owner or admin, can answer. If nobody answers in time, the connector is told there was no answer and the agent carries on without it.

This works with remote connectors whose servers use MCP version 2026-07-28 or newer, when the agent's CLI uses that version too.
