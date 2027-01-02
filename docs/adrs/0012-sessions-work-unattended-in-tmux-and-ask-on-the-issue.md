---
status: accepted
date: 2027-01-02
decision-makers: Stefan Stührmann
---

# Sessions work unattended in tmux and ask on the issue

## Context and Problem Statement

A session started for a GitHub issue waits until the developer opens a terminal, and only then hands the issue to Claude Code. NoVibe is to start by itself, ask the developer on the issue, and carry on in the same conversation once they reply there, hours or days later. In the terminal it is to ask as before. How does Claude Code work in a session that nobody is connected to, and what happens to the session while a question is open?

## Decision Drivers

* One conversation, whether the developer answers on the issue or in the terminal
* A session that waits for days takes no memory from the host
* An open question outlives a restart of the host
* Only the host's owner steers it
* The host opens no port, does not poll GitHub, and jobs from GitHub reach no session (ADR 0010)

## Considered Options

* Suspend the session at a question, and resume its conversation with the reply
* A hook that waits in the running session until the reply is there
* A Claude Code channel, which pushes the reply into the running session
* `claude -p`, which ends at a question and is resumed

## Decision Outcome

Chosen option: "Suspend the session at a question, and resume its conversation with the reply", because nothing runs while a question is open, and the reply needs no way into a running session.

**It runs in tmux, in auto mode.** The session starts Claude Code in the tmux session that `agentbox open` attaches to (ADR 0011). In auto mode, Claude Code checks risky actions itself and blocks them.

**Hooks hand the question over once Claude Code is done.** Claude Code calls a small Go program for its question dialog (`PreToolUse`) and at the end of each turn (`Stop`). With a terminal attached, the dialog appears. With none, the program keeps the question in the session, and Claude Code ends its turn. At the end of a turn with nothing left running in the background, such as a subagent, the program creates a `Question` on the host. If a terminal is attached by then, it has Claude Code ask there instead. The NoVibe plugin stays as it is.

**A command that never ends does not hold the question back.** Once neither the conversation nor a subagent has written anything for 10 minutes, and no terminal is attached, the question goes to the host anyway. This also covers a turn that ended with an error, and a host that did not answer.

**The controller does the rest** (ADR 0013). It posts the question on the issue and suspends the session through Agent Sandbox, which removes the pod and keeps its volume. A reply on the issue runs the issue workflow on the host's runner, which creates an `IssueComment` (ADR 0010). One that is newer than the open question of its issue is the answer. The controller puts it into the session's setup and resumes the session, whose setup starts Claude Code with `--resume` and the reply as its next message.

**The hook's right is small, as it is the agent's too.** The dev container gets a token of the session's own, with which it can create a `Question` for its own session and nothing else. The agent can write on the issue with its GitHub token already.

**The workflow decides before a runner is involved.** Its job runs only for a new comment that a person wrote, not on a pull request, on an issue labelled `novibe:waiting`, by an assignee who is also in the organization variable `AGENTBOX_HOST_OWNERS`. The controller assigns the issue to the host's owner when it posts the question. The variable keeps an assigned colleague without a host from leaving a job queued for a runner that does not exist.

**A channel is the goal for what the developer writes while NoVibe works** (issue #68), once one of our own runs without Claude Code's development flag. Issue, question, reply and controller stay the same then.

It shaped the views `containers`, `deployment` and `answerQuestion`.

### Consequences

* Good, because many questions can be open on a small host
* Good, because a question and its reply are resources, so neither the host's nor the session's restart loses them
* Good, because nothing waits for the reply, so no time limit of Claude Code applies
* Good, because a subagent at work is not cut off by a question
* Bad, because a question reaches the developer only after the work in the background, and a command that is silent for 10 minutes is cut off
* Bad, because a terminal opened in the seconds in which the question is posted is disconnected by the suspension
* Bad, because a reply takes as long as GitHub, a runner and the setup of the dev container need; one that a repo builds itself can take minutes
* Bad, because what ran in the dev container is gone after a question, such as a dev server or a package installed outside the workspace
* Bad, because the CLI has to resume a suspended session before it can open it or check its work
* Bad, because every comment in a repo shows as a skipped run in its Actions tab, each repo's workflow has to listen to `issue_comment`, and each organization has to list its host owners
* Bad, because auto mode asks for permission in the terminal after repeated blocks, and the session stays there until someone opens it
* Bad, because tmux has to be in the dev container, as in ADR 0011
* Bad, because a session's GitHub token still reaches every repo the GitHub App is installed on (ADR 0009), now without the developer watching; narrowing it is issue #71

### Confirmation

Trials on 2027-01-02 with Claude Code 2.1.357 in tmux, in auto mode, logged in with a token as on a host:

* A hook refused the question dialog with the reason that the question is on the issue. Claude Code ended its turn without assuming an answer. After its process was ended, `--resume` with the reply went on in the same conversation, twice in a row, with all that was said before.
* With a command running in the background, the question reached a stand-in for the host only when the command had ended, and with one that did not end, after the quiet time, shortened to 8 seconds. With a terminal opened before the turn ended, the dialog appeared there and the host got nothing.
* A channel written in Go got a reply into an idle session. At each start, Claude Code asked to confirm the development flag. Waiting took 200 MB for Claude Code alone, without the dev container.
* A hook that waited for a file, in a trial the day before, accepted one free-text reply to two questions.

On a Kubernetes 1.36.2 API server, a job could create an `IssueComment` and was refused for another account, repo, workflow and host, a re-run, and the same comment twice.

The scenarios in `features/issues/` run the round trip on k3s. Not tried: suspending on a real host, and a whole NoVibe run in auto mode.

## Pros and Cons of the Options

### A hook that waits in the running session

* Good, because a reply is there at once, and the dev container stays as it is
* Bad, because Claude Code and the dev container stay in memory for as long as the question is open
* Bad, because the wait ends with the process, and with the hook's time limit; then the dialog opens in a terminal nobody sees

### A Claude Code channel

* Good, because Claude Code is made to take messages from outside this way, also while it works
* Bad, because it is a research preview: a channel of our own needs an organization's approval or the development flag, which waits for a confirmation at each start
* Bad, because events only arrive while the session is open, so the session stays in memory
* Bad, because it does not answer the question dialog, so NoVibe would have to ask in another way

### `claude -p`, ended at a question and resumed

* Good, because Anthropic documents it for long waits
* Bad, because it offers the question dialog only with a permission host, such as an MCP tool of our own
* Bad, because the documentation we read does not say how a terminal takes over a conversation with a deferred question
