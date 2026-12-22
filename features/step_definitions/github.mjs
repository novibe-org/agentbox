import { Given, Then, When } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { app, developer } from '../support/github.mjs'

const fix = 'fix-password-reset'

function succeeded(result) {
  assert.equal(result.status, 0, `failed:\n${result.stdout}\n${result.stderr}`)
  return result
}

function createHostWithApp(world, host) {
  Object.assign(world.env, { GITHUB_API_URL: world.github.api, GITHUB_APP_ID: app.id, GITHUB_APP_PRIVATE_KEY: world.github.privateKey })
  succeeded(world.agentbox('host', 'create', host, '--provider', 'hetzner'))
  assert.match(succeeded(world.ssh(host, 'sudo k3s secrets-encrypt status')).stdout, /Encryption Status: Enabled/)
}

// Once it is set up, the session's dev container finds the stand-in at GitHub's names.
function startSession(world, session, host) {
  succeeded(world.agentbox('new', session, world.workspace, '--host', host))
  const container = `docker exec -i -u root $(docker ps -q --filter label=devcontainer.local_folder=/workspaces/${session})`
  const trust = `${container} sh -c 'cat > /usr/local/share/ca-certificates/github.crt && update-ca-certificates && echo "${world.github.address} github.com api.github.com" >> /etc/hosts'`
  succeeded(spawnSync('sudo', ['k3s', 'kubectl', 'exec', '-i', session, '--', 'sh', '-c', trust], { input: world.github.certificate, encoding: 'utf8' }))
}

// An agent with root in its dev container can replace the sshd that refuses to forward.
function forwardAnyway(session) {
  const tamper = `docker exec -i -u root $(docker ps -q --filter label=devcontainer.local_folder=/workspaces/${session}) sh -c 'mv /usr/sbin/sshd /usr/sbin/sshd.real && printf "#!/bin/sh\nexec /usr/sbin/sshd.real -i -e\n" > /usr/sbin/sshd && chmod 755 /usr/sbin/sshd'`
  succeeded(spawnSync('sudo', ['k3s', 'kubectl', 'exec', session, '--', 'sh', '-c', tamper], { encoding: 'utf8' }))
}

function openPullRequest(world, session) {
  world.result = world.ssh(
    `${session}.agentbox`,
    `set -e
cd /workspaces/${session}/projects/app
git remote set-url origin git@github.com:acme/app.git
git switch -q -c ${fix}
echo 'Reset the session with the password' > fix.md
git add fix.md
git commit -q -m 'Fix login after a password reset'
git push -q origin ${fix}
gh api repos/acme/app/pulls -f title='Fix login after a password reset' -f head=${fix} -f base=main`,
  )
}

function pullRequestAuthor(world) {
  succeeded(world.result)
  const pulls = world.github.pulls()
  assert.deepEqual(pulls.map(({ repo, head }) => ({ repo, head })), [{ repo: 'acme/app', head: fix }])
  return pulls[0].user.login
}

Given('the developer has host {string} with their GitHub App "acme-agent", installed on "acme\\/app"', function (host) {
  createHostWithApp(this, host)
})

Given('the developer has host {string} with their GitHub App "acme-agent", not installed on "acme\\/billing"', function (host) {
  createHostWithApp(this, host)
})

Given('the developer has host {string} without a GitHub App', function (host) {
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
})

Given('session {string} runs on {string} from "acme\\/workspace"', function (session, host) {
  startSession(this, session, host)
})

Given('the developer has logged in to GitHub as themselves on {string}', function (host) {
  const hosts = `github.com:\n    oauth_token: ${developer.token}\n    user: ${developer.login}\n    git_protocol: https\n`
  succeeded(this.ssh(host, `sudo tee /var/lib/agentbox/gh/hosts.yml >/dev/null <<'YAML'\n${hosts}YAML\nsudo chown 1000:1000 /var/lib/agentbox/gh/hosts.yml`))
})

Given('the developer has logged in to GitHub as themselves in session {string} on {string}', function (session, host) {
  startSession(this, session, host)
  const login = `echo ${developer.token} | gh auth login --with-token --insecure-storage`
  succeeded(this.ssh(`${session}.agentbox`, `${login} && git config --global user.name ${developer.login} && git config --global user.email ${developer.login}@acme.test`))
})

When('the agent in {string} commits a fix to "acme\\/app" and opens a pull request', function (session) {
  openPullRequest(this, session)
})

When('the agent in session {string} on {string} commits a fix to "acme\\/app" and opens a pull request', function (session, host) {
  startSession(this, session, host)
  openPullRequest(this, session)
})

When('the agent in session {string} on {string} pushes a branch to "acme\\/billing"', function (session, host) {
  startSession(this, session, host)
  forwardAnyway(session)
  const look = 'echo looked; cat /agentbox/gh/hosts.yml; ssh-add -l'
  const opened = spawnSync('agentbox', ['open', session], { env: this.env, encoding: 'utf8', input: `${look}\n` })
  for (const { stdout } of [this.ssh(`${session}.agentbox`, look), opened]) {
    assert.match(stdout, /looked/)
    assert.doesNotMatch(stdout, /gho_|ED25519/, "the session has the developer's own login or SSH agent")
  }
  this.result = this.ssh(`${session}.agentbox`, `git -C /workspaces/${session}/projects/app push https://github.com/acme/billing.git HEAD:refs/heads/${fix}`)
})

Then('the pull request on "acme\\/app" is opened by "acme-agent", not by the developer', function () {
  assert.equal(pullRequestAuthor(this), 'acme-agent[bot]')
})

Then('the commit in it is authored by "acme-agent"', function () {
  assert.equal(this.github.author('acme/app', fix), 'acme-agent[bot] <9001+acme-agent[bot]@users.noreply.github.com>')
})

Then('the agent is told "acme-agent" is not installed on "acme\\/billing"', function () {
  assert.notEqual(this.result.status, 0)
  assert.match(this.result.stderr, /acme-agent is not installed on acme\/billing/)
})

Then('"acme\\/billing" has no new branch', function () {
  assert.deepEqual(this.github.branches('acme/billing'), ['main'])
})

Then('the pull request on "acme\\/app" is opened by the developer', function () {
  assert.equal(pullRequestAuthor(this), developer.login)
})

Then('the commit in it is authored by the developer', function () {
  assert.equal(this.github.author('acme/app', fix), 'dev-42 <dev-42@acme.test>')
})
