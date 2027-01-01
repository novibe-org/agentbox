---
status: accepted
date: 2027-01-01
decision-makers: Stefan Stührmann
---

# Sessions work unattended in tmux and ask on the issue

## Context and Problem Statement

A session started for a GitHub issue waits until the developer opens a terminal, and only then hands the issue to Claude Code. NoVibe is to start by itself, ask the developer on the issue, and carry on in the same conversation once they reply there, hours or days later. In the terminal it is to ask as before. How does Claude Code work in a session that nobody is connected to?

## Decision Drivers

* One conversation, whether the developer answers on the issue or in the terminal
* Only the host's owner steers it
* The host opens no port, and jobs from GitHub reach no session (ADR 0010)
* The Claude token and a GitHub token are in the session while nobody watches

## Considered Options

* Where it runs: interactive Claude Code in the session's tmux, or `claude -p`, which ends at a question and is resumed
* How a reply arrives: the session polls its issue, or a comment starts a job on the host
* What it may do: auto mode, or bypassing the permission checks

## Decision Outcome

Chosen options: interactive Claude Code in tmux, polling, and auto mode.

**It runs in tmux.** The session starts Claude Code in the tmux session that `agentbox open` attaches to (ADR 0011). A `PreToolUse` hook on `AskUserQuestion` posts the questions on the issue and waits. A reply on the issue becomes the answer. If a terminal attaches first, the hook ends without a decision and Claude Code shows its own dialog. This is part of agentbox; the NoVibe plugin stays as it is.

**The session polls.** While a question waits, the session reads the comments of its own issue about every 20 seconds and takes only those of the host owner's GitHub account. No job touches a running session, so ADR 0010 stands.

**It runs in auto mode**, in which Claude Code checks risky actions itself and blocks them.

It shaped the views `containers` and `startSessionFromIssue`.

### Consequences

* Good, because the developer opens the conversation that is already running, and nothing is handed over
* Good, because the workflows in the repos and the rights of their jobs do not change
* Bad, because Claude Code stays in memory while it waits
* Bad, because a restart of the host ends the waiting process, so the session has to resume the stored conversation
* Bad, because handling GitHub's outages and rate limits while polling is agentbox's work
* Bad, because auto mode asks for permission in the terminal after repeated blocks, and the session stays there until someone opens it
* Bad, because tmux has to be in the dev container, as in ADR 0011
* Bad, because a session's GitHub token still reaches every repo the GitHub App is installed on (ADR 0009), now without the developer watching; narrowing it is issue #71

### Confirmation

A trial on 2027-01-01 with Claude Code 2.1.357 in a detached tmux session, in auto mode, used a hook that waited for a file in place of a comment:

* One free-text reply, returned for both of two questions in one call, was accepted though it matched none of the options. Claude understood it and went on to its next question in the same conversation.
* When a terminal attached while the next question waited, the hook ended without output and the normal dialog appeared.

Not tested:

* resuming the conversation after the host or the container restarts, with or without an open question
* a wait of more than about a minute; the documentation gives command hooks 600 seconds by default and names no maximum, and the trial set 86400
* comments and labels on GitHub, and the polling
* attaching through `agentbox open`, iTerm2's `tmux -CC` included
* a whole NoVibe run in auto mode

## Pros and Cons of the Options

### `claude -p`, ended at a question and resumed

* Good, because nothing runs while it waits, and Anthropic documents it for long waits: a hook returns `defer`, and `claude -p --resume` continues
* Bad, because the documentation we read does not say how a terminal takes over a conversation with a deferred question
* Bad, because it offers `AskUserQuestion` only with a permission host, such as an MCP tool of our own

### A comment starts a job on the host

* Good, because GitHub delivers each comment, and nothing polls
* Bad, because jobs would need a way into running sessions, which ADR 0010 rules out
* Bad, because the workflow in every repo would have to change

### Bypassing the permission checks

* Good, because it does not get stuck on a permission check
* Bad, because an issue that carries a prompt injection meets no check in a session that holds the Claude token and a GitHub token
