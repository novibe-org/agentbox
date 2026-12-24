import { Then, When } from '@cucumber/cucumber'
import assert from 'node:assert/strict'

// The host has the GitHub App already, so its key is not asked for again.
When('{string} updates {string} to take issues', function (login, host) {
  assert.equal(this.env.AGENTBOX_CO_AUTHOR, login)
  delete this.env.GITHUB_APP_ID
  delete this.env.GITHUB_APP_PRIVATE_KEY
  this.env.GITHUB_SERVER_URL = this.github.api
  this.agentbox('host', 'update', host, '--runner')
})

Then('{string} is told {string} now takes issues from {string}', function (_login, host, organization) {
  assert.equal(this.result.status, 0, `failed:\n${this.result.stdout}\n${this.result.stderr}`)
  assert.match(this.result.stdout, new RegExp(`^${host} now takes issues from ${organization}$`, 'm'))
})

Then('GitHub lists {string} as a runner of {string}', function (host, organization) {
  assert.deepEqual(this.github.runners().map((runner) => [runner.organization, runner.name]), [[organization, host]])
})
