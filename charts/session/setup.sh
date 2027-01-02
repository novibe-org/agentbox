#!/bin/sh
# Runs in a session pod: its own Docker, the workspace clone, then the workspace's dev container.
set -eu

# Only the Unix socket: Docker's TCP port would let any pod in the cluster use this session's Docker.
dockerd-entrypoint.sh dockerd --host=unix:///var/run/docker.sock >/var/log/dockerd.log 2>&1 &
until docker info >/dev/null 2>&1; do sleep 1; done

# The path out of the pod can carry smaller packets than Docker's bridge, and image builds ignore
# Docker's MTU; clamping TCP's segment size keeps their downloads from stalling.
iptables -t mangle -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null ||
  iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu

workspace="/workspaces/$SESSION_ID"
# The dev container works as uid 1000.
if [ ! -d "$workspace/.git" ]; then
  # A private repo clones with the GitHub login every session shares, when there is one.
  if ! reason=$(GH_CONFIG_DIR=/var/lib/agentbox/gh GIT_TERMINAL_PROMPT=0 git \
    -c credential.https://github.com.helper= -c 'credential.https://github.com.helper=!gh auth git-credential' \
    clone -q ${SESSION_BRANCH:+-b "$SESSION_BRANCH"} -- "$SESSION_REPOSITORY" "$workspace" 2>&1); then
    printf '%s\n' "$reason" | tee "$SESSION_NOT_CLONED_MARKER"
    wait
  fi
  chown -R 1000:1000 "$workspace"
  if [ -n "${SESSION_ISSUE:-}" ]; then
    node -e '
      const { SESSION_ISSUE: issue, SESSION_GITHUB_API: api, SESSION_ID: id } = process.env
      const token = require("fs").readFileSync("/var/lib/agentbox/github-token/token", "utf8").trim()
      const body = "NoVibe has started on this issue in session `" + id + "`. Open it with `agentbox open " + id + "`."
      fetch(api + "/repos/" + issue + "/comments", {
        method: "POST",
        headers: { accept: "application/vnd.github+json", authorization: "Bearer " + token, "user-agent": "agentbox" },
        body: JSON.stringify({ body }),
      }).then((response) => { if (!response.ok) throw new Error("GitHub answered " + response.status) })
        .catch((error) => { console.error("Cannot comment on " + issue + ": " + error.message); process.exit(1) })
    ' || true
  fi
fi
# A failed setup keeps the pod up with its reason, so it can be read instead of restarting.
log=/workspaces/.$SESSION_ID-setup.log
# Without a lockfile in the repo, writing one would leave the clone with uncommitted work.
lockfile=--no-lockfile
if [ -f "$workspace/.devcontainer/devcontainer-lock.json" ] || [ -f "$workspace/.devcontainer-lock.json" ]; then lockfile=; fi
standard=
if [ -n "${SESSION_ISSUE:-}" ] && [ ! -f "$workspace/.devcontainer/devcontainer.json" ] && [ ! -f "$workspace/.devcontainer.json" ]; then
  mkdir -p /tmp/standard
  printf '{"image": "%s"}\n' "$SESSION_STANDARD_IMAGE" > /tmp/standard/devcontainer.json
  standard='--override-config /tmp/standard/devcontainer.json'
fi
kubernetes=
if [ -n "${SESSION_ISSUE:-}" ]; then kubernetes='--mount type=bind,source=/var/lib/agentbox/kubernetes,target=/agentbox/kubernetes'; fi
if ! devcontainer up --workspace-folder "$workspace" $lockfile $standard $kubernetes >"$log" 2>&1; then
  tail -n 40 "$log" > "$SESSION_FAILED_MARKER"
  cat "$SESSION_FAILED_MARKER"
  wait
fi

container=$(docker ps -q --filter "label=devcontainer.local_folder=$workspace")
docker exec -i -u 1000 "$container" sh -c 'umask 077 && mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys' <<KEY
$SESSION_AUTHORIZED_KEY
KEY
if [ -n "$SESSION_CO_AUTHOR" ]; then docker exec -u root "$container" git config --system agentbox.coAuthor "$SESSION_CO_AUTHOR"; fi
# NoVibe works on the issue in the tmux session that the developer opens later. Without tmux, or if Claude Code
# fails, the next terminal starts it.
if [ -f /agentbox/issue.md ]; then
  # Without what GitHub does not show the developer who reads the issue and labels it: comments and
  # characters that cannot be seen.
  node -e '
    const issue = require("fs").readFileSync("/agentbox/issue.md", "utf8")
    process.stdout.write(issue
      .replace(/<!--[^]*?(-->|$)/g, "")
      .replace(/^ {0,3}\[[^\]]*\]:\s*<?#>?(\s.*)?$/gm, "")
      .replace(/[\u200B\u2060-\u2064\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu, ""))
  ' | docker exec -i -u root "$container" sh -c 'cat > /usr/local/share/agentbox/issue.md'
  docker exec -i -u root "$container" sh -c 'cat > /usr/local/share/agentbox/session && chmod 755 /usr/local/share/agentbox/session' < /usr/local/bin/agentbox-session
  agentbox-session conversation | docker exec -i -u root "$container" sh -c 'cat > /usr/local/share/agentbox/conversation.json && chmod 644 /usr/local/share/agentbox/conversation.json'
  docker exec -i -u root "$container" sh -c 'cat > /etc/profile.d/agentbox-issue.sh' <<'PROFILE'
if [ -t 0 ] && [ -t 1 ] && mkdir "$HOME/.agentbox-issue" 2>/dev/null; then
  /usr/local/share/agentbox/session start || rmdir "$HOME/.agentbox-issue"
fi
PROFILE
  docker exec -u 1000 -e LANG=C.UTF-8 -w "$workspace" "$container" sh -c 'command -v tmux >/dev/null && tmux new-session -d -s "$1"' sh "$SESSION_ID" ||
    echo "NoVibe starts on the issue once the session is opened" >&2
fi
touch "$SESSION_READY_MARKER"
wait
