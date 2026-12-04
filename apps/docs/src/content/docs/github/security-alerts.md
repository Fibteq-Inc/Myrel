---
title: Security alerts
description: How Myrel reads a repository's Dependabot and code scanning alerts and fixes them.
---

GitHub lists a repository's security alerts under **Security and quality**: vulnerable dependencies (Dependabot) and problems in the code (code scanning). These alerts are not public, even on a public repository. Myrel reads them through its GitHub app, so an agent can see them and fix what can be fixed.

## Asking for a fix

Ask in the project chat or a thread, for example "fix the open Dependabot alerts" or "look at the critical security alerts". The agent reads the open alerts with what GitHub knows about each one: the package, where it comes from, the vulnerable versions and the first fixed version, or for code scanning the rule, file and line. It then opens one pull request with the fixes. As with any pull request, you merge it.

Myrel keeps these fixes small:

- each package moves to the first version that fixes the alert, not to its newest release
- no new packages are added
- an alert that cannot be fixed on your side, for example one in a library the framework pins, is explained in the thread. Myrel cannot dismiss alerts; you do that on GitHub

## Running on new alerts

A [routine](/automate/routines/) can run when GitHub opens a new alert. Under **Repeat**, choose **On a GitHub event**, then **New security alert**. You can limit it to high and critical alerts, or to Dependabot or code scanning only. GitHub often opens several alerts at once, so alerts that arrive together run the routine once, ten minutes after the first.

## What Myrel does not read

Secret scanning alerts are left out on purpose: GitHub's answer contains the leaked secret itself, which would then pass through the agent. Revoke a leaked secret on GitHub and wherever it was issued.

## Setting up the app

Myrel's GitHub app needs two read permissions, **Dependabot alerts** and **Code scanning alerts**, and the **Dependabot alert** and **Code scanning alert** events for routines. On a self-hosted server made before these were added, see the GitHub setup notes in the repository (`apps/api/src/github/README.md`).
