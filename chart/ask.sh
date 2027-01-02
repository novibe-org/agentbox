#!/bin/sh
# Claude Code's PreToolUse hook for its questions. With nobody at the terminal, it has the session ask on the
# issue and waits for the reply; once a terminal is attached, Claude Code asks there itself.
questions=/run/agentbox-questions
attended() { [ -n "$(tmux list-clients 2>/dev/null)" ]; }
attended && exit 0
id=$(date +%s)-$$
# JSON has no line breaks outside of its layout.
asked=$(tr -d '\n')
printf '%s %s\n' "$id" "$asked" > "$questions/ask" &
sending=$!
trap 'kill "$sending" 2>/dev/null; rm -f "${questions:?}/${id:?}"' EXIT
while [ ! -f "$questions/$id" ]; do
  attended && exit 0
  sleep 1
done
cat "$questions/$id"
