<img src=".github/icon.svg" alt="" width="96" height="96" align="right" />

# agentbox

One container per coding-agent session, on a host of your own, built with the [Dev Container CLI](https://github.com/devcontainers/cli). Each session gets its own clone of a workspace repo; you reach it over SSH straight into the container.

agentbox is three things:

- **A devcontainer Feature**, `ghcr.io/novibe-org/agentbox/agentbox`: sshd, helix, yazi, lazygit, delta, ripgrep, fd, tmux, Python, make and other command-line tools, Cloudflare's [security-audit](https://github.com/cloudflare/security-audit-skill) skill, and the mounts that share session state across containers.
- **A CLI**, `agentbox`, that creates hosts and creates, opens, lists and deletes sessions from your machine.
- **A Helm chart** for one session: an [Agent Sandbox](https://github.com/kubernetes-sigs/agent-sandbox) on the host's [k3s](https://k3s.io), a pod with its own volume that runs with [Sysbox](https://github.com/nestybox/sysbox), has its own Docker, and sets its session up whether your machine stays connected or not.

## Isolation

Sessions are isolated from each other and from your laptop, not from your accounts. Every session sees the same Claude Code login, GitHub login and git identity, and clones and pushes GitHub over HTTPS with that login. Your SSH agent is still forwarded in while you are connected. An agent in a session can push wherever you can, unless the host has a [GitHub App](#github-with-your-github-app): then it reaches only the repos the app is installed on.

## Setup at a glance

1. [Install the CLI](#the-cli): `brew install novibe-org/tap/agentbox`, which brings [OpenTofu](https://opentofu.org/docs/intro/install/) along.
2. [Create a session host](#a-host-on-hetzner): `agentbox host create devbox --provider hetzner`.
3. [Make a workspace repo](#a-workspace) whose devcontainer uses the Feature.
4. `agentbox new <id> <owner/workspace> --host devbox`, then [log in once](#log-in-once).

## The session host

A host is a server that `agentbox host create` made: k3s, whose session pods run with the Sysbox runtime, and a volume at `/var/lib/agentbox`, owned by uid 1000, that holds the shared state mounted into every session:

| Host                           | Container              | Holds                       |
| ------------------------------ | ---------------------- | --------------------------- |
| `/var/lib/agentbox/claude`     | `/agentbox/claude`     | Claude Code login, settings |
| `/var/lib/agentbox/gh`         | `/agentbox/gh`         | GitHub CLI login            |
| `/var/lib/agentbox/git`        | `/agentbox/git`        | git identity (`config`)     |
| `/var/lib/agentbox/pnpm-store` | `/agentbox/pnpm-store` | pnpm package store          |

The `security-audit` skill is installed in Claude Code's managed skills folder, `/etc/claude-code/.claude/skills/`, so it is in every session without touching the shared config.

A session is a `Sandbox` named after it, with the label `agentbox.session=<id>`, and its pod of the same name. It clones the workspace repo onto its own volume at `/workspaces/<id>` and runs the repo's dev container in its own Docker, so the session can run containers, or a local Kubernetes cluster, without reaching the host's. Root in a session is not root on the host: Sysbox maps it to an unprivileged user. The dev container user must be uid 1000, as `node` is in the Node images.

The shared directories are on the volume, mounted `nosuid,nodev`, and every session can write them.

A host can also hold your Claude token, as the Kubernetes Secret `claude-token`, which every session mounts read-only at `/agentbox/claude-token`; see [Claude Code with your token](#claude-code-with-your-token). With a [GitHub App](#github-with-your-github-app), sessions mount its current token at `/agentbox/github-token`, and an empty directory in place of `/var/lib/agentbox/gh`.

### A host on Hetzner

`agentbox host create` creates the host with [OpenTofu](https://opentofu.org) and the module in [`modules/hetzner`](modules/hetzner): an Ubuntu server with the `agentbox` user, a volume mounted at `/var/lib/agentbox`, and a firewall that lets in SSH only, or nothing for a host on your tailnet. Its cloud-init runs [`provision.sh`](modules/hetzner/provision.sh), which installs k3s, Sysbox and Agent Sandbox's controller and closes the Kubernetes API to all but the host and its pods. Session workspaces and the shared logins live on the volume; the sessions' images live on the server's own disk.

Create an API token with read and write access in the [Hetzner Console](https://console.hetzner.com), under your project's Security > API tokens, then:

```bash
export HCLOUD_TOKEN=<token>
agentbox host create devbox --provider hetzner
```

The server is a `cpx32` (4 vCPU, 8 GB) in Nuremberg with a 50 GB volume. Each host keeps its OpenTofu state and its own SSH key in `~/.agentbox/hosts/<name>`; keep that directory, as it is what deletes the host later. `agentbox host create` refuses a name you already have, and returns once k3s runs with Sysbox; it keeps the host's kubeconfig there too. A host created by an agentbox before 0.5 runs agentboxd, not k3s, and has to be created again.

The CLI writes every host it creates, and the way into sessions, to `~/.ssh/agentbox.conf`, and puts `Include agentbox.conf` at the top of `~/.ssh/config`. `ssh devbox` reaches the host, and `<id>.agentbox` a session.

#### On your tailnet

With `--tailnet` the host joins your [tailnet](https://tailscale.com/kb/1136/tailnet) and its firewall opens no port: you reach it over the tailnet only, still with OpenSSH and the host's own key. The module in [`modules/tailscale`](modules/tailscale) creates a single-use auth key tagged `tag:agentbox`, and the host's SSH entry names it by its MagicDNS name.

Create an [OAuth client](https://tailscale.com/kb/1215/oauth-clients) with write access to auth keys for `tag:agentbox`, then:

```bash
export TAILSCALE_OAUTH_CLIENT_ID=<id> TAILSCALE_OAUTH_CLIENT_SECRET=<secret>
agentbox host create devbox --provider hetzner --tailnet
```

A host you already have moves onto your tailnet with `agentbox host update devbox --tailnet`. Its sessions keep running; its firewall closes only once you reach the host over the tailnet, so a policy that keeps you out leaves it open as before.

Tailscale's default policy lets every device reach every other, so the coding agents on the host could reach your other devices. Give `tag:agentbox` no access of its own in your [tailnet policy](https://tailscale.com/kb/1337/policy-syntax), in place of the default rule that allows everything:

```json
{
  "tagOwners": { "tag:agentbox": ["autogroup:admin"] },
  "grants": [
    { "src": ["autogroup:member"], "dst": ["tag:agentbox"], "ip": ["22"] }
  ]
}
```

### Other hosts

Hosts agentbox did not create run no sessions of this version. Hosts created with DevPod, such as an earlier `claude-box`, keep working with [agentbox 0.1.0](https://github.com/novibe-org/agentbox/tree/v0.1.0) and Feature `:2`.

### Kubernetes on the host

The CLI reaches the host's Kubernetes API through an SSH tunnel, as no port is open for it, with [Helm](https://helm.sh) and [kubectl](https://kubernetes.io/docs/reference/kubectl/), which it needs on your machine (`brew install helm kubernetes-cli`). You can use them yourself the same way:

```bash
ssh -N -L 6443:127.0.0.1:6443 devbox &
kubectl --kubeconfig ~/.agentbox/hosts/devbox/kubeconfig get sandboxes   # the sessions
kubectl --kubeconfig ~/.agentbox/hosts/devbox/kubeconfig logs fix-login  # a session's setup
helm --kubeconfig ~/.agentbox/hosts/devbox/kubeconfig list               # one release per session
```

The session chart is part of the CLI, so a session is made by the chart of the agentbox that created it. Its pod runs the session image of that release, `ghcr.io/novibe-org/agentbox/session`, pinned by digest: Docker with git, the GitHub CLI, Node and the Dev Container CLI, built from [`images/session`](images/session). A build from this repo between releases starts the session image of the last release, whose digest `charts/session/values.yaml` holds; after each release the workflow opens a pull request that moves it on.

## A workspace

A workspace is a git repo whose `.devcontainer` uses the Feature and clones the projects it works on:

```jsonc
// .devcontainer/devcontainer.json
{
  "name": "myworkspace",
  "image": "mcr.microsoft.com/devcontainers/typescript-node:22",
  "features": {
    "ghcr.io/anthropics/devcontainer-features/claude-code:1": {},
    "ghcr.io/devcontainers/features/github-cli:1": {},
    "ghcr.io/novibe-org/agentbox/agentbox:3": {}
  },
  "postCreateCommand": "bash .devcontainer/setup.sh"
}
```

```bash
# .devcontainer/setup.sh
set -euo pipefail
for repo in app plugins; do
  [ -d "projects/$repo/.git" ] || git clone "https://github.com/myorg/$repo.git" "projects/$repo"
done
(cd projects/app && pnpm install --frozen-lockfile)
```

### The standard dev container

A workspace can name agentbox's standard dev container instead: Node 22 on Debian (`node:22-bookworm-slim`) with Claude Code, the GitHub CLI and the agentbox Feature, as user `node`. Its sessions start within a minute, as they pull a finished image and build nothing:

```jsonc
// .devcontainer/devcontainer.json
{
  "name": "myworkspace",
  "image": "ghcr.io/novibe-org/agentbox/devcontainer:3",
  "postCreateCommand": "bash .devcontainer/setup.sh"
}
```

It is built from [`images/standard`](images/standard) with each release of the Feature and tagged with its version, so `:3` gets every release of Feature 3. A workspace with its own image or more Features builds them in each session, as before.

Sessions clone and push GitHub over HTTPS with the shared GitHub login, or without credentials for a public repo before anyone has logged in; the Feature rewrites `git@github.com:` URLs to HTTPS, so existing setups keep working. The session pod runs the setup without your machine, so it cannot use your SSH agent.

`agentbox rm` checks the workspace repo and every repo under `projects/` for unpushed work before deleting.

Good habits for a workspace repo:

- **Ignore `projects/`** in its `.gitignore`. The cloned repos stay independent; `git add projects/` would turn them into gitlinks.
- **Keep `setup.sh` idempotent**: guard each clone, as above, so a rebuild doesn't fail on what is already there.
- **Install from lockfiles** (`--frozen-lockfile`, `npm ci`). With the shared pnpm store, a second session installs mostly from cache.
- **Check in `.claude/settings.json`** with the plugins and marketplaces the sessions need, so every session starts with the same Claude Code setup.
- **Add a `CLAUDE.md`** that names the repos under `projects/` and what each is for.

## The CLI

Install it with [Homebrew](https://brew.sh), which also installs OpenTofu:

```bash
brew install novibe-org/tap/agentbox
```

`brew upgrade agentbox` picks up new releases. Without Homebrew, download a release and keep it on your `PATH`:

```bash
curl -fsSL https://github.com/novibe-org/agentbox/releases/download/v0.2.1/agentbox-darwin-arm64 -o ~/.local/bin/agentbox
chmod +x ~/.local/bin/agentbox
```

The CLI is one binary with nothing else to install: `agentbox-darwin-arm64` for Apple silicon, `agentbox-darwin-x64` for Intel Macs, `agentbox-linux-x64` for Linux. `agentbox --help` lists the commands.

It is written in TypeScript with [Commander](https://github.com/tj/commander.js) and compiled with [Bun](https://bun.sh); see [ADR 0002](docs/adrs/0002-commander-on-bun-compiled-to-one-binary.md). `npm ci && npm run build` builds it from a checkout into `dist/agentbox`.

Name the host and the workspace repo, or run from inside a checkout of the repo:

```bash
agentbox new fix-login myorg/workspace --host devbox   # create a session and open it
agentbox new fix-login --host devbox                   # same, from this directory's origin
agentbox open fix-login  # reconnect
agentbox ls
agentbox rm fix-login
```

`agentbox new` installs the session's chart on the host, records its host in `~/.agentbox/sessions/<id>`, and opens the session once it is set up; a failed setup is shown with its reason. A session whose workspace repo cannot be cloned, or whose image cannot be pulled for 2 minutes, is removed again, so you can start it anew under the same id. The pod sets itself up whatever happens to your machine meanwhile. A session id is unique across your hosts. `open`, `rm` and `<id>.agentbox` find the session by its record; `<id>.agentbox` goes straight into the session's dev container, through `kubectl exec` on the host.

`open` and `new` attach to the session's tmux session, named after it, and create it the first time; in iTerm2 with `tmux -CC`, so its windows are native tabs. What runs in it, such as Claude Code, keeps running while you are away, and after a sleep or a dropped connection `agentbox open` brings it back as you left it. Without a terminal, with `AGENTBOX_MULTIPLEXER=none`, or in a dev container without tmux (one built without the agentbox Feature), you get a plain shell. See [ADR 0011](docs/adrs/0011-sessions-open-in-tmux-not-cmux.md).

In iTerm2 each tab shows its [session status](https://iterm2.com/documentation-session-status.html): Claude is *working*, *waiting* for you, *done*, or stopped with an *error*. Nothing to set up, and nothing changes in other terminals or without tmux. The Feature's hooks in Claude Code's [managed settings](https://code.claude.com/docs/en/managed-settings) only print it to the terminal, so a session gets no access to iTerm2. After you allow a command, the tab stays on *waiting* until the command ends. Claude Code settings that an organization manages from its server replace these hooks, and then there is no status.

### Configuration

| Variable           | Default                   | Meaning                                                                  |
| ------------------ | ------------------------- | ------------------------------------------------------------------------ |
| `AGENTBOX_MACHINE` |                           | SSH host for sessions created without `--host`                           |
| `AGENTBOX_REPO`    | this directory's `origin` | Workspace repo for `new`: a git URL, `owner/name` or `owner/name@branch` |
| `AGENTBOX_PUBKEY`  | `~/.ssh/id_ed25519.pub`   | Public key authorized in each new session                                |
| `AGENTBOX_MULTIPLEXER` | `tmux` | `none` opens sessions in a plain shell instead of tmux |
| `AGENTBOX_CO_AUTHOR` | `github.user` in your git config | Your GitHub name, added as co-author to each commit in new sessions on a host with a [GitHub App](#github-with-your-github-app) |
| `HCLOUD_TOKEN`     |                           | API token of the Hetzner project hosts are created in                    |
| `TAILSCALE_OAUTH_CLIENT_ID`, `TAILSCALE_OAUTH_CLIENT_SECRET` | | OAuth client of the tailnet that `--tailnet` hosts join |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | | GitHub App that `host create` gives the host |
| `CLAUDE_CODE_OAUTH_TOKEN` | | Token from `claude setup-token` that `host create` and `host update` give the host |

Sessions created before `--host` have no record and go to `AGENTBOX_MACHINE`. Some tools run `ProxyCommand` without your shell profile, so set it where they see it too, such as `launchctl setenv AGENTBOX_MACHINE agent-host` on macOS.

`AGENTBOX_PUBKEY` must match the key SSH offers to `*.agentbox`. If you use another key, set both the variable and an `IdentityFile` with `IdentitiesOnly yes` in the `*.agentbox` block.

## Sessions from GitHub issues

A host can start a session when you put the label `novibe` on a GitHub issue, whoever wrote the issue. It takes only the issues you label yourself, so several people can each have a host of their own for the same repo.

The host needs a [GitHub App](#github-with-your-github-app) installed on an organization, with the organization permission "Self-hosted runners: read and write". Then have the host take issues:

```bash
agentbox host update devbox --runner
```

It installs GitHub's [Actions Runner Controller](https://github.com/actions/actions-runner-controller) on the host and registers it as a runner of the organization, and has the host's Kubernetes API take an issue only from agentbox's own workflow, started by your label; see [ADR 0010](docs/adrs/0010-a-host-trusts-githubs-signed-job-identity-not-its-runner.md). A [controller](docs/adrs/0013-a-controller-in-go-on-each-host.md) on the host starts the session for it, also after a restart. Your GitHub name comes from `AGENTBOX_CO_AUTHOR`, or `github.user` in your git config; whoever it names can start sessions with your Claude token, and the command says who that is. The first time, this restarts the host's Kubernetes API; sessions keep running.

In each repo, create the label `novibe` and add this workflow on the default branch, with the version of agentbox that updated the host:

```yaml
name: novibe

on:
  issues:
    types: [labeled]
  issue_comment:
    types: [created]

permissions:
  id-token: write

jobs:
  issue:
    uses: novibe-org/agentbox/.github/workflows/issue.yml@vX.Y.Z
```

Each `agentbox host update devbox --runner` has the host accept the repos the GitHub App is installed on at that time, and the workflow of that agentbox version. Run it again after installing the app on another repo and after an upgrade, and move the version in the repos along. Install the app on selected repos rather than on all: the host runs the dev container of a repo it takes issues from, with your Claude token in it.

A label on issue 12 of `acme/app` starts session `app-12`, which comments on the issue that NoVibe has started. The session is a clone of the issue's repo, in the repo's own dev container or else the [standard one](#the-standard-dev-container). Claude Code works on the issue there in auto mode, with the [NoVibe](https://github.com/novibe-org/novibe) plugin, which the host's Claude Code needs to have. `agentbox open app-12` shows you its terminal.

When NoVibe needs a decision and nobody has the session's terminal open, it asks on the issue, labels it `novibe:waiting` and assigns it to you. It does so once what still runs in the session, such as a subagent, is done, or after 10 minutes without activity. The session is suspended until you reply: its container goes, its clone and the conversation stay. Reply on the issue in your own words, and NoVibe carries on in the same conversation. Only your first comment after the question counts; what others write is ignored. To answer in the terminal instead, open the session, which resumes it. See [ADR 0012](docs/adrs/0012-sessions-work-unattended-in-tmux-and-ask-on-the-issue.md).

For replies, set the organization's Actions variable `AGENTBOX_HOST_OWNERS` to the GitHub names of those who have a host, such as `["dev-42", "dev-24"]`, so that no job waits for a host that does not exist.

The repo has to be public: the host clones it without a login. Hosts of one organization need different names, as GitHub tells its runners apart by them.

A label that an issue template sets counts as yours when you file the issue. To start again on an issue, remove its session and set the label again: the host refuses a job that is run again.

For public repos, the organization has to let public repos use its runners: Settings > Actions > Runner groups > Default. Have it require approval for the workflows of all outside contributors, too, as a workflow of theirs could otherwise run in an empty container on your host.

## Log in once

The logins live on the host, not in the container, so the first session sets them up for every later one. A private workspace repo needs the GitHub login before its first session, as the host clones it: log in on the host once with `ssh -t devbox GH_CONFIG_DIR=/var/lib/agentbox/gh gh auth login`.

```bash
claude                                   # log in to Claude Code
gh auth login                            # log in to GitHub
git config --global user.name  "Your Name"
git config --global user.email "you@example.com"
```

Deleting a session keeps them; only deleting the directories under `/var/lib/agentbox` on the host removes them.

### Claude Code with your token

With a token from `claude setup-token`, no session needs a Claude login, including sessions you do not start yourself:

```bash
export CLAUDE_CODE_OAUTH_TOKEN=<token>
agentbox host create devbox --provider hetzner   # a new host
agentbox host update devbox                      # a host you already have, or a new token
```

The CLI keeps the token as the Kubernetes Secret `claude-token` on the host, never in OpenTofu state or with Hetzner. The Feature's `claude` reads it at each start, ahead of a login in `/agentbox/claude`. It stays first on PATH in every shell, login shells such as tmux's included, so a Claude Code that updated itself still starts through it. `npm install -g` needs no `sudo` and no prefix of your own: it installs into `/usr/local/share/npm-global`, which `node` owns and every shell has on PATH, and that is where Claude Code updates itself too. A token given to a running host reaches its sessions within a minute or two; Claude Code started again there uses it. Sessions created by an agentbox up to 0.5 do not see it, and fail to rebuild their dev container with Feature 3.2: create them again.

### GitHub with your GitHub App

With a [GitHub App](https://docs.github.com/en/apps/creating-github-apps) of your own, the sessions on a host reach GitHub as the app instead of as you: commits, pushes and pull requests are the app's, and only repos the app is installed on can be reached. Give it read and write access to contents, issues, pull requests and workflows, and read access to actions, checks and commit statuses. Install it on one account, generate a private key, and create the host with both:

```bash
export GITHUB_APP_ID=<id> GITHUB_APP_PRIVATE_KEY="$(cat <app>.private-key.pem)"
agentbox host create devbox --provider hetzner
```

The key stays on the host, as the Kubernetes Secret `github-app`, which no session mounts. The [External Secrets Operator](https://external-secrets.io), which the CLI installs on the host, makes a token from it every 30 minutes; sessions see only that token, which GitHub ends after an hour. `git` and `gh` in a session use it by themselves.

On such a host your own GitHub login is not mounted into sessions and your SSH agent is not forwarded, so an agent cannot push as you. You still open sessions with your SSH key as before. A workspace repo has to be public for now, as the host clones it without the app. Without a GitHub App, a host works with your login, as above.

To appear on the work you ask for, give your git config your GitHub name with `git config --global github.user <name>`. `AGENTBOX_CO_AUTHOR` names someone else for the sessions you start with it, or no one when it is empty. Each `git commit` with a message in the session then ends with a `Co-authored-by` line with your name and your GitHub `noreply` address, never your own. Merges, reverts and messages you write in an editor do not get it.

## Best practices

- **One session per task.** Name it after the task (`fix-login`) and `agentbox rm` it once the work is merged. Sessions are cheap; a stale one still holds a clone and a container.
- **Push before you leave a session.** `rm` refuses to delete unpushed work, but losing the host loses it.
- **Let agents push branches, not `main`.** They act with your accounts; branch protection on your repos is the guard rail.
- **Rebuild instead of repairing.** If a session's environment drifts, `agentbox rm` and `agentbox new` with the same id start clean from the workspace repo.
- **After a reboot** Kubernetes starts the session pods again, and each rebuilds its dev container from the workspace on its volume.
- **Watch the disk.** `ssh devbox df -h /var/lib/agentbox` shows the volume; each session keeps its own images, which go with `agentbox rm`.
