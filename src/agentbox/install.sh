#!/usr/bin/env bash
# Runs as root at image build time.
set -euo pipefail

USER_HOME=${_REMOTE_USER_HOME:-/home/node}
USERNAME=${_REMOTE_USER:-node}
BIN=/usr/local/bin

LAZYGIT=0.65.1
DELTA=0.19.2
HELIX=25.07.1
YAZI=26.9.1
SECURITY_AUDIT=c1c8a8c1471069fb0e188eeaff69b8e8db6564a8

apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
  ca-certificates curl fd-find file git less make openssh-server python3 python3-pip python3-venv \
  ripgrep rsync tmux tree unzip xz-utils zip >/dev/null
rm -rf /var/lib/apt/lists/*
# Debian and Ubuntu call it fdfind, as another package has fd.
ln -sf "$(command -v fdfind)" "$BIN/fd"

curl -LsSf "https://github.com/jesseduffield/lazygit/releases/download/v$LAZYGIT/lazygit_${LAZYGIT}_linux_x86_64.tar.gz" | tar -xz -C "$BIN" lazygit
curl -LsSf "https://github.com/dandavison/delta/releases/download/$DELTA/delta-$DELTA-x86_64-unknown-linux-musl.tar.gz" | tar -xz -C "$BIN" --strip-components=1 "delta-$DELTA-x86_64-unknown-linux-musl/delta"
mkdir -p /usr/local/share/helix
curl -LsSf "https://github.com/helix-editor/helix/releases/download/$HELIX/helix-$HELIX-x86_64-linux.tar.xz" | tar -xJ -C /usr/local/share/helix --strip-components=1
ln -sf /usr/local/share/helix/hx "$BIN/hx"
curl -LsSfo /tmp/yazi.zip "https://github.com/sxyazi/yazi/releases/download/v$YAZI/yazi-x86_64-unknown-linux-musl.zip"
unzip -joq /tmp/yazi.zip yazi-x86_64-unknown-linux-musl/yazi yazi-x86_64-unknown-linux-musl/ya -d "$BIN" && rm /tmp/yazi.zip
if command -v corepack >/dev/null; then corepack enable --install-directory "$BIN" pnpm; fi

SKILLS=/etc/claude-code/.claude/skills
mkdir -p "$SKILLS/security-audit"
curl -LsSf "https://github.com/cloudflare/security-audit-skill/archive/$SECURITY_AUDIT.tar.gz" |
  tar -xz -C "$SKILLS/security-audit" --strip-components=3 "security-audit-skill-$SECURITY_AUDIT/skills/security-audit"
curl -LsSfo "$SKILLS/security-audit/LICENSE" "https://raw.githubusercontent.com/cloudflare/security-audit-skill/$SECURITY_AUDIT/LICENSE"
chmod a+x /etc/claude-code /etc/claude-code/.claude
chmod a+rx "$SKILLS"
chmod -R a+rX "$SKILLS/security-audit"

mkdir -p /etc/claude-code/managed-settings.d
chmod a+rx /etc/claude-code/managed-settings.d
cat > /etc/claude-code/managed-settings.d/agentbox.json <<'JSON'
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status working" }] }],
    "PermissionRequest": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status waiting" }] }],
    "PostToolBatch": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status working --main-agent-only" }] }],
    "Elicitation": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status waiting" }] }],
    "ElicitationResult": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status working" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status done" }] }],
    "StopFailure": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status error" }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "exec /usr/local/share/agentbox/session-status none" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "timeout": 1, "command": "exec /usr/local/share/agentbox/session-status none" }] }]
  }
}
JSON
chmod 644 /etc/claude-code/managed-settings.d/agentbox.json

# Login shells over SSH don't see containerEnv, so repeat it here.
cat > /etc/environment <<ENV
PATH=/usr/local/share/agentbox/bin:$USER_HOME/.local/bin:/usr/local/share/npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
CLAUDE_CONFIG_DIR=/agentbox/claude
GH_CONFIG_DIR=/agentbox/gh
GIT_CONFIG_GLOBAL=/agentbox/git/config
GIT_CONFIG_COUNT=1
GIT_CONFIG_KEY_0=include.path
GIT_CONFIG_VALUE_0=/agentbox/github-token/gitconfig
npm_config_store_dir=/agentbox/pnpm-store
npm_config_prefix=/usr/local/share/npm-global
pnpm_config_store_dir=/agentbox/pnpm-store
COREPACK_ENABLE_DOWNLOAD_PROMPT=0
EDITOR=hx
ENV

# The global git config is the shared identity on the host, so stack settings go in the system config.
git config --system core.pager delta
git config --system interactive.diffFilter "delta --color-only"
git config --system delta.navigate true
git config --system delta.line-numbers true
git config --system merge.conflictStyle zdiff3
git config --system url."https://github.com/".insteadOf "git@github.com:"
git config --system --add url."https://github.com/".insteadOf "ssh://git@github.com/"
git config --system credential."https://github.com".helper /usr/local/share/agentbox/git-credential-github
git config --system credential."https://github.com".useHttpPath true
ssh-keyscan -t ed25519 github.com >> /etc/ssh/ssh_known_hosts 2>/dev/null

mkdir -p /usr/local/share/npm-global
chown "$USERNAME:$USERNAME" /usr/local/share/npm-global

mkdir -p "$USER_HOME/.config/lazygit" "$USER_HOME/.ssh"
cat > "$USER_HOME/.config/lazygit/config.yml" <<'YAML'
git:
  diffRenderers:
    - command: delta --dark --paging=never --line-numbers
YAML
grep -qs '^PATH="/usr/local/share/agentbox/bin:/usr/local/share/npm-global/bin:$PATH"$' "$USER_HOME/.profile" ||
  printf '\nPATH="/usr/local/share/agentbox/bin:/usr/local/share/npm-global/bin:$PATH"\n' >> "$USER_HOME/.profile"
chown "$USERNAME:$USERNAME" "$USER_HOME/.profile"
chown -R "$USERNAME:$USERNAME" "$USER_HOME/.config" "$USER_HOME/.ssh"
chmod 700 "$USER_HOME/.ssh"

mkdir -p /usr/local/share/agentbox/bin
cat > /usr/local/share/agentbox/bin/claude <<'SH'
#!/bin/sh
if [ -s /agentbox/claude-token/token ]; then
  CLAUDE_CODE_OAUTH_TOKEN=$(cat /agentbox/claude-token/token)
  export CLAUDE_CODE_OAUTH_TOKEN
fi
# A new session has none of the plugins its repo names: without this Claude Code starts without them.
export CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1
IFS=:
for dir in $PATH; do
  [ "$dir" != /usr/local/share/agentbox/bin ] && [ -x "$dir/claude" ] && exec "$dir/claude" "$@"
done
echo 'claude: Claude Code is not installed in this dev container' >&2
exit 127
SH
cat > /usr/local/share/agentbox/bin/gh <<'SH'
#!/bin/sh
if [ -s /agentbox/github-token/token ]; then
  GH_TOKEN=$(cat /agentbox/github-token/token)
  export GH_TOKEN
fi
IFS=:
for dir in $PATH; do
  [ "$dir" != /usr/local/share/agentbox/bin ] && [ -x "$dir/gh" ] && exec "$dir/gh" "$@"
done
echo 'gh: the GitHub CLI is not installed in this dev container' >&2
exit 127
SH

cat > /usr/local/share/agentbox/bin/git <<'SH'
#!/bin/sh
# Adds the session's co-author to each commit; everything else goes to git as it is.
self=/usr/local/share/agentbox/bin/git
git=$(IFS=:; for dir in $PATH; do [ -x "$dir/git" ] && ! [ "$dir/git" -ef "$self" ] && echo "$dir/git" && break; done)
[ -n "$git" ] || { echo 'git: git is not installed in this dev container' >&2; exit 127; }

# Without a message git opens an editor, and gives up when nothing is written; a co-author would be something.
state=option count=0 commit=0 message=
for arg; do
  count=$((count + 1))
  case $state:$arg in
    value:*) state=option ;;
    option:-C | option:-c | option:--git-dir | option:--work-tree | option:--namespace | option:--config-env) state=value ;;
    option:-*) ;;
    option:commit) state=commit commit=$count ;;
    option:* | commit:--) state=rest ;;
    commit:--message | commit:--message=* | commit:--file | commit:--file=* | commit:--reuse-message=*) message=yes ;;
    commit:--fixup=* | commit:--squash=* | commit:--amend | commit:--no-edit) message=yes ;;
    commit:--*) ;;
    commit:-*[mFC]*) message=yes ;;
  esac
done
# git commit has --trailer since 2.32.
if [ -n "$message" ] && co_author=$("$git" config --system agentbox.coAuthor) && "$git" commit -h 2>&1 | grep -q -e --trailer; then
  count=0
  for arg; do
    shift
    set -- "$@" "$arg"
    count=$((count + 1))
    [ "$count" != "$commit" ] || set -- "$@" --trailer "Co-authored-by: $co_author"
  done
  exec "$git" -c trailer.co-authored-by.ifexists=addIfDifferent "$@"
fi
exec "$git" "$@"
SH

# Git's credential helper: the token of the host's GitHub App, or the login of the GitHub CLI.
cat > /usr/local/share/agentbox/git-credential-github <<'SH'
#!/bin/sh
app=/agentbox/github-token
if [ ! -s "$app/token" ]; then
  gh --version >/dev/null 2>&1 || exit 0
  exec gh auth git-credential "$@"
fi
[ "$1" = get ] || exit 0
token=$(cat "$app/token")
repo=$(sed -n 's/^path=//p' | cut -d/ -f1,2 | sed -e 's/\.git$//' -e 's/\.wiki$//')

# GitHub only says "not found", so look the repo up among those the app is installed on.
page=1
while [ -n "$repo" ]; do
  repos=$(printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl -fsS -m 10 -K - "https://api.github.com/installation/repositories?per_page=100&page=$page" 2>/dev/null) || break
  names=$(printf '%s' "$repos" | grep -o '"full_name": *"[^"]*"' | sed 's/.*"\([^"]*\)"$/\1/')
  printf '%s\n' "$names" | grep -Fixq -e "$repo" && break
  if [ "$(printf '%s\n' "$names" | wc -l)" -lt 100 ]; then
    name=$(cat "$app/app")
    echo "$name is not installed on $repo. Its owner can add the repo at https://github.com/apps/$name" >&2
    echo quit=1
    exit 0
  fi
  page=$((page + 1))
done
printf 'username=x-access-token\npassword=%s\n' "$token"
SH
cat > /usr/local/share/agentbox/session-status <<'SH'
#!/bin/sh
# Prints iTerm2's session status. Claude Code gives its hooks no terminal, so it goes to Claude Code's own:
# the hooks exec this script, which makes Claude Code its parent.
[ -n "$TMUX" ] || exit 0
terminal=$(readlink "/proc/$PPID/fd/1")
case $terminal in /dev/pts/*) ;; *) exit 0 ;; esac
status=$1
case $status in
  working) color=#ff9500 ;;
  waiting) color=#007aff ;;
  done) color=#34c759 ;;
  error) color=#ff3b30 ;;
  none) status= color= ;;
  *) echo "session-status: unknown status $status" >&2; exit 1 ;;
esac
# A subagent's tools finish while another agent may still be waiting for the developer.
if [ "$2" = --main-agent-only ]; then
  python3 -I -c 'import json, sys; sys.exit(3 if "agent_id" in json.load(sys.stdin) else 0)' 2>/dev/null
  [ $? != 3 ] || exit 0
fi
{ printf '\033]21337;status=%s;indicator=%s;status-color=%s\033\\' "$status" "$color" "$color" >"$terminal"; } 2>/dev/null
exit 0
SH
chmod 755 /usr/local/share/agentbox/bin/claude /usr/local/share/agentbox/bin/gh /usr/local/share/agentbox/bin/git /usr/local/share/agentbox/git-credential-github /usr/local/share/agentbox/session-status

cat >> /etc/bash.bashrc <<'SH'
[ "$PWD" = "$HOME" ] && for d in /workspaces/*/; do cd "$d"; break; done
SH
