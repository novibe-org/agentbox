---
status: proposed
date: 2027-01-02
decision-makers: Stefan Stührmann
---

# Each session gets its own copy of what sessions have in common

## Context and Problem Statement

The sessions on a host mount the same directories from it, such as Claude Code's configuration, and each can write them. What one session writes there, such as a hook, runs in the others, so an agent misled in one session reaches all of them. How do sessions get what the host owner sets up once, without reaching each other?

## Decision Drivers

* A session cannot change what another session uses
* The host owner sets a host up once, not once per session
* A session keeps what it changes for itself, also when its pod is replaced
* Claude Code is used as its documentation describes

## Considered Options

* A copy for each session, made before it starts
* The host's directory mounted read-only, as Claude Code's managed settings and plugin seed
* A writable layer for each session over the host's directory, with overlayfs

## Decision Outcome

Chosen option: "A copy for each session, made before it starts", because a session then has an ordinary directory of its own, and no running session mounts the original.

The original is changed only from the developer's machine, outside every session. An init container copies it to the session's own volume, once, without sign-ins: a Claude login renews itself and each renewal replaces the one before, so copies would log each other out. Credentials that sessions need reach them as ADR 0007 and ADR 0009 say.

Claude Code's configuration is the first to follow this. The GitHub login, git and pnpm directories are still shared and writable, and follow in slices of their own.

It shaped the views `containers` and `deployment`.

### Consequences

* Good, because nothing a session writes reaches another session or the original
* Good, because the devcontainer Feature and the paths in a session stay as they are
* Good, because a session's own settings survive the replacement of its pod
* Bad, because a change to the original reaches only sessions started afterwards
* Bad, because each session takes the disk space of its copy
* Bad, because sign-ins to MCP servers are made in each session
* Bad, because sessions from before this share the former directory until they are removed

### Confirmation

The scenarios in `features/sessions/claude-configuration.feature`. A test with Claude Code 2.1.358 started two sessions from copies of one configuration: a hook and a changed plugin in the first reached neither the second nor the original.

## Pros and Cons of the Options

### The host's directory mounted read-only, as Claude Code's managed settings and plugin seed

* Good, because a change to the original can reach sessions that exist
* Bad, because a plugin from the seed was missing at the first start of a new session in a test with Claude Code 2.1.358
* Bad, because settings that an organization delivers from its server switch off the plugins in managed settings, [without a warning](https://code.claude.com/docs/en/managed-settings)
* Bad, because managed settings outrank those of a repo

### A writable layer for each session over the host's directory, with overlayfs

* Good, because it takes no space for what a session leaves unchanged
* Bad, because a file the session changed hides every later change to the original
* Bad, because [changing the original under a mounted layer is undefined](https://docs.kernel.org/filesystems/overlayfs.html#changes-to-underlying-filesystems)
