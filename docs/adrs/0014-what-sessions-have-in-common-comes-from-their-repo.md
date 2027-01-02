---
status: accepted
date: 2027-01-02
decision-makers: Stefan Stührmann
---

# What sessions have in common comes from their repo

## Context and Problem Statement

The sessions on a host mount the same directories from it, such as Claude Code's configuration, and each can write them. What one session writes there, such as a hook, runs in the others, so an agent misled in one session reaches all of them. Where do sessions get what they have in common, such as plugins, without reaching each other?

## Decision Drivers

* A session cannot change what another session uses
* Nobody sets up each session by hand
* agentbox does not rebuild what Claude Code does itself

## Considered Options

* The repo a session starts from, with a configuration of its own for each session
* A configuration on the host, changed from the developer's machine and copied into each session
* A configuration on the host, mounted read-only as Claude Code's managed settings and plugin seed

## Decision Outcome

Chosen option: "The repo a session starts from, with a configuration of its own for each session", because Claude Code already reads plugins, hooks, skills and MCP servers from a repo, and a change to them reaches other sessions only as a commit.

Each session's Claude configuration is a directory on its own volume, which starts with nothing but the answers to the questions of Claude Code's first start. The repo is the workspace, or the project itself where there is none. Credentials reach sessions as ADR 0007 and ADR 0009 say.

Claude Code's configuration is the first to follow this. The GitHub login, git and pnpm directories are still shared and writable, and follow in slices of their own.

It shaped the views `containers` and `deployment`.

### Consequences

* Good, because nothing a session writes to its configuration reaches another session
* Good, because everyone who works on a repo gets the same setup, on any host
* Good, because agentbox has no configuration, command or format of its own for it
* Bad, because what is the developer's own, such as a theme or a personal plugin, does not follow them into each session
* Bad, because a repo that does not name a plugin does not have it, NoVibe in a session for an issue included
* Bad, because each session downloads its plugins
* Bad, because sign-ins to MCP servers are made in each session
* Bad, because the directories still shared, git's above all, stay a way from one session into another until they follow
* Bad, because sessions from before this share the former directory until they are removed

### Confirmation

The scenarios in `features/sessions/claude-configuration.feature`.

## Pros and Cons of the Options

### A configuration on the host, changed from the developer's machine and copied into each session

* Good, because the developer's own plugins and settings are in every session
* Bad, because it needs a command, a pod to run it in and a copy step that Claude Code's own files make unnecessary
* Bad, because a session that starts during a change copies half of it

### A configuration on the host, mounted read-only as Claude Code's managed settings and plugin seed

* Good, because a change can reach sessions that exist
* Bad, because a plugin from the seed was missing at the first start of a new session in a test with Claude Code 2.1.358
* Bad, because settings that an organization delivers from its server switch off the plugins in managed settings, [without a warning](https://code.claude.com/docs/en/managed-settings)
