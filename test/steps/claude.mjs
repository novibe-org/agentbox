import { Given, Then, When } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const token = 'sk-ant-oat01-agentbox-test-token'
function succeeded(result) {
  assert.equal(result.status, 0, `agentbox failed:\n${result.stdout}\n${result.stderr}`)
}

function authStatus(world, session) {
  const status = world.ssh(`${session}.agentbox`, 'claude auth status')
  try {
    return JSON.parse(status.stdout)
  } catch {
    assert.fail(`claude auth status in ${session} gave no status:\n${status.stdout}\n${status.stderr}`)
  }
}

function runsOnToken(world, session) {
  const status = authStatus(world, session)
  assert.equal(status.loggedIn, true, JSON.stringify(status))
  assert.equal(status.authMethod, 'oauth_token', JSON.stringify(status))
}

Given('the developer has created host {string} with their Claude token', function (host) {
  this.env.CLAUDE_CODE_OAUTH_TOKEN = token
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
})

Given('the developer has host {string} without a Claude token', function (host) {
  delete this.env.CLAUDE_CODE_OAUTH_TOKEN
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
})

Given('the developer has host {string} without a Claude token, with session {string} on it', function (host, session) {
  delete this.env.CLAUDE_CODE_OAUTH_TOKEN
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
  succeeded(this.agentbox('new', session, this.workspace, '--host', host))
  assert.equal(authStatus(this, session).loggedIn, false)
})

When('session {string} is started on {string} from {string}', function (session, host, _workspace) {
  this.agentbox('new', session, this.workspace, '--host', host)
})

When('the developer gives {string} their Claude token', function (host) {
  this.env.CLAUDE_CODE_OAUTH_TOKEN = token
  this.agentbox('host', 'update', host)
})

Then("Claude Code in {string} runs on the developer's subscription without a login", function (session) {
  succeeded(this.result)
  runsOnToken(this, session)
})

Then('session {string} started on {string} afterwards runs Claude Code without a login', function (session, host) {
  succeeded(this.result)
  succeeded(this.agentbox('new', session, this.workspace, '--host', host))
  runsOnToken(this, session)
})

Then('Claude Code started again in {string} runs without a login', async function (session) {
  for (let check = 0; check < 36 && authStatus(this, session).authMethod !== 'oauth_token'; check++) await sleep(5000)
  runsOnToken(this, session)
})
