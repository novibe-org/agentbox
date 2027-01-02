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
* What it may do: auto mode, or bypassing the permission checks
* How a reply reaches the session: a custom resource that a job creates and the session watches, a ConfigMap, a Kubernetes Event, or a message broker

## Decision Outcome

Chosen options: interactive Claude Code in tmux, auto mode, and a custom resource.

**It runs in tmux.** The session starts Claude Code in the tmux session that `agentbox open` attaches to (ADR 0011). A `PreToolUse` hook on `AskUserQuestion` posts the questions on the issue and waits. A reply on the issue becomes the answer. If a terminal attaches first, the hook ends without a decision and Claude Code shows its own dialog. A `Stop` hook does the same when Claude ends its turn with a question in plain text. This is part of agentbox; the NoVibe plugin stays as it is. In a dev container without tmux, NoVibe starts at the first terminal, and the comment on the issue says so.

**It runs in auto mode**, in which Claude Code checks risky actions itself and blocks them.

**A reply arrives as an `IssueComment`.** A comment runs the issue workflow on the host's runner, which creates one `IssueComment` per comment (ADR 0010). It holds the issue's link, the author, the time and the text. The session lists and watches the ones labelled with its name, using a ServiceAccount that may do nothing else and that does not reach the dev container. A reply counts only if it is newer than the question. The session waits 10 seconds after the first and takes what has arrived as one answer. When it starts again with an open question, it also reads the issue's comments from GitHub once, as GitHub drops a job after 24 hours.

**The workflow decides before a runner is involved.** Its job runs only for a new comment that a person wrote, not on a pull request, on an issue labelled `novibe:waiting`, by an assignee who is also in the organization variable `AGENTBOX_HOST_OWNERS`. The session assigns the issue to the host's owner when it asks. The variable keeps an assigned colleague without a host from leaving a job queued for a runner that does not exist.

The session does not depend on who creates the resource, so another source or a central queue (issue #72) can take the job's place.

It shaped the views `containers`, `deployment` and `answerQuestion`.

### Consequences

* Good, because the developer opens the conversation that is already running, and nothing is handed over
* Good, because a reply outlives a restart of the session, and two replies never overwrite each other
* Bad, because Claude Code stays in memory while it waits
* Bad, because a reply takes as long as GitHub and a new runner pod need, which nobody has measured, and two long jobs of others keep it waiting
* Bad, because every comment in a repo shows as a skipped run in its Actions tab
* Bad, because each repo's workflow has to listen to `issue_comment`, and each organization has to list its host owners
* Bad, because `IssueComment` is agentbox's first resource type of its own, and later versions have to read the stored ones
* Bad, because a final message in plain text waits for a reply like a question does
* Bad, because a restart of the host ends the waiting process, so the session has to resume the stored conversation
* Bad, because auto mode asks for permission in the terminal after repeated blocks, and the session stays there until someone opens it
* Bad, because tmux has to be in the dev container, as in ADR 0011
* Bad, because a session's GitHub token still reaches every repo the GitHub App is installed on (ADR 0009), now without the developer watching; narrowing it is issue #71

### Confirmation

A trial on 2027-01-01 with Claude Code 2.1.357 in a detached tmux session, in auto mode, used a hook that waited for a file in place of a comment:

* One free-text reply, returned for both of two questions in one call, was accepted though it matched none of the options. Claude understood it and went on to its next question in the same conversation.
* When a terminal attached while the next question waited, the hook ended without output and the normal dialog appeared.

A second trial on 2027-01-02 used a Kubernetes 1.36.2 API server, a stand-in for GitHub's signature and a process in place of the session:

* The session saw a new `IssueComment` after 5 ms, and after a restart it found one created in between.
* Two replies 3 seconds apart reached a waiting Claude conversation as one answer, and Claude understood both.
* The API refused another account, repo, workflow and host, a re-run, a repo or session that did not fit the token or the issue, malformed fields, and the same comment twice. The job could only create, the session only list and watch.
* After the definition gained an optional field, a stored comment could still be read. A delete right after that change was refused once with status 429.

Not tested:

* resuming the conversation after the host or the container restarts, with or without an open question
* a wait of more than about a minute; the documentation gives command hooks 600 seconds by default and names no maximum, and the trial set 86400
* comments, labels and the workflow's condition on GitHub, and a reply's way through a real runner
* `IssueComment` on k3s, watched from a real session, and its text handed on into the dev container
* the `Stop` hook
* attaching through `agentbox open`, iTerm2's `tmux -CC` included
* a whole NoVibe run in auto mode

## Pros and Cons of the Options

### `claude -p`, ended at a question and resumed

* Good, because nothing runs while it waits, and Anthropic documents it for long waits: a hook returns `defer`, and `claude -p --resume` continues
* Bad, because the documentation we read does not say how a terminal takes over a conversation with a deferred question
* Bad, because it offers `AskUserQuestion` only with a permission host, such as an MCP tool of our own

### A ConfigMap

* Good, because it needs no definition
* Bad, because it is meant for configuration and its format is not checked
* Bad, because RBAC cannot tell replies from the sessions' other ConfigMaps without a namespace of their own
* Bad, because one that is mounted can reach the session about two minutes late

### A Kubernetes Event

* Bad, because it is for diagnostics: delivery is best effort, and it is deleted after an hour by default

### A message broker

* Good, because it suits several hosts, sources and readers
* Bad, because on a single host it is one more service to run and secure, and GitHub's events still have to get there

### Bypassing the permission checks

* Good, because it does not get stuck on a permission check
* Bad, because an issue that carries a prompt injection meets no check in a session that holds the Claude token and a GitHub token
