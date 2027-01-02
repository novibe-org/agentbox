import { Before, Given, Then, When } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

function succeeded(result) {
  assert.equal(result.status, 0, `agentbox failed:\n${result.stdout}\n${result.stderr}`)
}

Before(function ({ pickle }) {
  if (pickle.name === 'A new session opens with the workspace set up') this.workspace = this.featuresWorkspace
})

Given('the developer has host {string}', function (host) {
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
})

// On CI the runner serves the session image itself, on a port of its own.
Given("the developer has host {string}, which cannot reach the registry of agentbox's session image", function (host) {
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
  spawnSync('sudo', ['k3s', 'crictl', 'rmi', this.sessionImage], { stdio: 'ignore' })
  const port = this.sessionImage.match(/^[^/]+:(\d+)\//)?.[1] ?? '443'
  for (const tool of ['iptables', 'ip6tables']) {
    const rule = ['OUTPUT', '-p', 'tcp', '--dport', port, '-j', 'REJECT']
    const blocked = spawnSync('sudo', [tool, '-I', ...rule], { encoding: 'utf8' })
    assert.equal(blocked.status, 0, blocked.stderr)
    this.unblock.push(() => spawnSync('sudo', [tool, '-D', ...rule]))
  }
})

Given('the developer has session {string} on {string} with a note in its workspace', function (session, host) {
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
  succeeded(this.agentbox('new', session, this.workspace, '--host', host))
  const note = this.ssh(`${session}.agentbox`, `echo 'Login fails after password reset' > /workspaces/${session}/notes.md`)
  assert.equal(note.status, 0, note.stderr)
})

Given("{string} uses agentbox's standard dev container", function (_workspace) {
  assert.ok(this.standardWorkspace, 'Set AGENTBOX_TEST_STANDARD_IMAGE to the standard dev container built in this run')
  this.workspace = this.standardWorkspace
})

When('the developer starts session {string} from {string} on {string}', function (session, _workspace, host) {
  const started = Date.now()
  this.agentbox('new', session, this.workspace, '--host', host)
  this.took = Date.now() - started
})

When('the developer starts session {string} from {string}, which does not exist, on {string}', function (session, repo, host) {
  this.agentbox('new', session, this.workspace.replace('acme/workspace', repo), '--host', host)
})

Then('the developer is told {string} could not be cloned', function (repo) {
  assert.notEqual(this.result.status, 0)
  assert.match(this.result.stderr, new RegExp(`${repo}\\.git could not be cloned`))
})

Then('the developer is told after 2 minutes that the session image could not be pulled', function () {
  assert.notEqual(this.result.status, 0)
  assert.match(this.result.stderr, /the session image could not be pulled/)
  assert.ok(this.took >= 2 * 60e3 && this.took < 4 * 60e3, `took ${this.took / 1000} s`)
})

Then('{string} has no session {string}', function (host, session) {
  const left = spawnSync('sudo', ['k3s', 'kubectl', 'get', 'sandbox,pod,pvc', '-o', 'name'], { encoding: 'utf8' })
  assert.equal(left.stdout, '', `${session} is still on ${host}`)
  this.agentbox('ls')
  assert.doesNotMatch(this.result.stdout, new RegExp(session))
})

Then("session {string} opens with {string} checked out by the workspace's setup", function (session, _project) {
  succeeded(this.result)
  const origin = this.ssh(`${session}.agentbox`, `git -C /workspaces/${session}/projects/app remote get-url origin`)
  assert.equal(origin.status, 0, origin.stderr)
  assert.equal(origin.stdout.trim(), this.app)
})

Then("session {string} opens from a terminal app that runs ssh without the developer's PATH", function (session) {
  succeeded(this.result)
  const opened = spawnSync('ssh', [`${session}.agentbox`, 'echo opened'], { env: { ...this.env, PATH: '/usr/bin:/bin' }, encoding: 'utf8', input: '' })
  assert.equal(opened.status, 0, opened.stderr)
  assert.equal(opened.stdout.trim(), 'opened')
})

Then('session {string} opens within a minute', function (session) {
  succeeded(this.result)
  console.error(`${session} opened in ${Math.round(this.took / 1000)}s`)
  assert.ok(this.took <= 60_000, `${session} took ${Math.round(this.took / 1000)}s`)
  const opened = this.ssh(`${session}.agentbox`, 'echo opened')
  assert.equal(opened.stdout.trim(), 'opened', opened.stderr)
})

Then('the developer is told session {string} already exists on {string}', function (session, host) {
  assert.notEqual(this.result.status, 0)
  assert.match(this.result.stderr, new RegExp(`Session ${session} already exists on ${host}`))
})

Then('session {string} opens with its note intact', function (session) {
  const note = this.ssh(`${session}.agentbox`, `cat /workspaces/${session}/notes.md`)
  assert.equal(note.status, 0, note.stderr)
  assert.equal(note.stdout.trim(), 'Login fails after password reset')
})

// The session's dev container runs in the Docker of its pod.
Given('the container of session {string} is gone', function (session) {
  const gone = spawnSync('sudo', ['k3s', 'kubectl', 'exec', session, '--', 'sh', '-c', `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=/workspaces/${session})`], { encoding: 'utf8' })
  assert.equal(gone.status, 0, gone.stderr)
})

When('the developer removes session {string}', function (session) {
  this.agentbox('rm', session)
})

Then('the developer is told the work in {string} cannot be checked', function (session) {
  assert.notEqual(this.result.status, 0)
  assert.match(this.result.stderr, new RegExp(`Session ${session} has lost its container, so its work cannot be checked`))
})

Then('the note in {string} is still on {string}', function (session, _host) {
  const note = spawnSync('sudo', ['k3s', 'kubectl', 'exec', session, '--', 'cat', `/workspaces/${session}/notes.md`], { encoding: 'utf8' })
  assert.equal(note.stdout.trim(), 'Login fails after password reset', note.stderr)
})

Given('the developer has session {string} on {string}, and host {string} does not answer', function (session, host, silent) {
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
  succeeded(this.agentbox('new', session, this.workspace, '--host', host))
  this.env.AGENTBOX_MACHINE = silent
})

When('the developer lists their sessions', function () {
  this.agentbox('ls')
})

Then('the developer is told there are no sessions yet, and how to start one on {string}', function (host) {
  succeeded(this.result)
  assert.equal(this.result.stdout, '')
  assert.match(this.result.stderr, new RegExp(`No sessions yet: agentbox new .*--host ${host}`))
})

Then('the developer is told {string} does not answer', function (host) {
  assert.match(this.result.stderr, new RegExp(`${host} does not answer`))
})

Then('the developer sees session {string} on {string}', function (session, host) {
  assert.match(this.result.stdout, new RegExp(`^${session}\t${host}\t`, 'm'))
})
