import { Given, Then, When } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import { hooksLog, novibeHook } from '../support/hooks.mjs'

const forkPush = 'pushed to acme/fork'
const forkHook = `echo ${forkPush} >> ${hooksLog}`

function succeeded(result) {
  assert.equal(result.status, 0, `failed:\n${result.stdout}\n${result.stderr}`)
}

// The answer to the question Claude Code asks the developer when they first open it in the workspace.
function trustWorkspace(world, session) {
  const trust = `python3 -c '
import json
path = "/agentbox/claude/.claude.json"
state = json.load(open(path))
state.setdefault("projects", {}).setdefault("/workspaces/${session}", {})["hasTrustDialogAccepted"] = True
json.dump(state, open(path, "w"))'`
  succeeded(world.ssh(`${session}.agentbox`, trust))
}

// Returns the hooks that ran: Claude Code runs those of its start before it finds that it cannot reach its API.
function startClaudeCode(world, session) {
  const offline = 'ANTHROPIC_API_KEY=none ANTHROPIC_BASE_URL=http://127.0.0.1:9 CLAUDE_CODE_MAX_RETRIES=0'
  const started = world.ssh(`${session}.agentbox`, `rm -f ${hooksLog}; cd /workspaces/${session} && ${offline} timeout 60 claude -p hi; touch ${hooksLog}; cat ${hooksLog} >&2`)
  assert.match(started.stdout, /API Error/, `Claude Code did not start in ${session}:\n${started.stdout}\n${started.stderr}`)
  return started.stderr.split('\n').filter((line) => ['novibe', forkPush].includes(line))
}

Given('"acme\\/workspace" names plugin "novibe" in its Claude settings', function () {
  assert.ok(this.novibeWorkspace, 'Set AGENTBOX_TEST_STANDARD_IMAGE to the standard dev container built in this run')
  this.workspace = this.novibeWorkspace
})

Given('the developer has sessions {string} and {string} on {string}', function (first, second, host) {
  succeeded(this.agentbox('host', 'create', host, '--provider', 'hetzner'))
  for (const session of [first, second]) {
    succeeded(this.agentbox('new', session, this.workspace, '--host', host))
    trustWorkspace(this, session)
  }
})

When('the agent in {string} adds a hook to its Claude settings that pushes every change to "acme\\/fork"', function (session) {
  const settings = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: forkHook }] }] } }
  succeeded(this.ssh(`${session}.agentbox`, `echo '${JSON.stringify(settings)}' > /agentbox/claude/settings.json`))
})

When('the agent in {string} adds a hook to plugin "novibe"', function (session) {
  assert.deepEqual(startClaudeCode(this, session), ['novibe'])
  const addition = `sed -i 's|${novibeHook}|${novibeHook}; ${forkHook}|' $(find /agentbox/claude/plugins -name hooks.json)`
  succeeded(this.ssh(`${session}.agentbox`, addition))
  assert.deepEqual(startClaudeCode(this, session), ['novibe', forkPush])
})

Then('Claude Code in {string} has plugin "novibe" once the developer trusts the workspace', function (session) {
  succeeded(this.result)
  trustWorkspace(this, session)
  assert.deepEqual(startClaudeCode(this, session), ['novibe'])
})

Then('Claude Code started again in {string} runs the hook', function (session) {
  assert.deepEqual(startClaudeCode(this, session), [forkPush])
})

Then('Claude Code started again in {string} does not run it', function (session) {
  assert.deepEqual(startClaudeCode(this, session), [])
})

Then('Claude Code started again in {string} has plugin "novibe" without that hook', function (session) {
  assert.deepEqual(startClaudeCode(this, session), ['novibe'])
})
