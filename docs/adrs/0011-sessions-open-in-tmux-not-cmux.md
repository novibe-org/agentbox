---
status: accepted
date: 2026-12-29
decision-makers: Stefan Stührmann
---

# Sessions open in tmux, not in cmux

## Context and Problem Statement

`agentbox open` opened a cmux remote workspace when run inside cmux, and a plain shell otherwise. After the laptop slept, cmux took minutes to reconnect or paused its reconnect for good: each of its several connections to a session takes 3 to 5 seconds through the SSH proxy over a round trip of about 260 ms. A plain shell loses whatever ran in it. How does a developer get back to a session as they left it?

## Decision Drivers

* Coming back after a sleep or a lost connection takes one connection, not a chain of them
* What runs in a session, such as Claude Code, keeps running while nobody is connected
* It works in any terminal, without depending on one terminal's remote features

## Considered Options

* tmux in the session, which `agentbox open` attaches to
* cmux's remote workspaces
* mosh or Eternal Terminal

## Decision Outcome

Chosen option: "tmux in the session, which `agentbox open` attaches to", because it keeps the session's programs and windows on the host and needs one SSH connection to come back. `open` and `new` attach to one tmux session per agentbox session, named after it, creating it the first time; in iTerm2 with `tmux -CC`, so its windows are native tabs. `AGENTBOX_MULTIPLEXER=none` opens a plain shell instead. agentbox drops cmux.

It shaped the views `containers` and `openSession`.

### Consequences

* Good, because a sleep or a dropped connection costs one connection of about 3 seconds
* Good, because the agent keeps running and its output stays on screen
* Bad, because tmux must be in the dev container: the agentbox Feature installs it, so a workspace without the Feature gets a plain shell
* Bad, because cmux's sidebar and notifications per session are gone

## Pros and Cons of the Options

### cmux's remote workspaces

* Good, because each session gets cmux's sidebar and notifications
* Bad, because its relay and reconnect need several connections, each slow through the proxy, and pause after a sleep

### mosh or Eternal Terminal

* Good, because they survive sleep and roaming without reconnecting at all
* Bad, because a session is reachable only through the proxy over SSH, and mosh needs UDP straight to it
