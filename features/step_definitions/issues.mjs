import { Given, Then, When } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { run } from '../support/github.mjs'

const repo = resolve(import.meta.dirname, '../..')
const workflow = join(repo, '.github/workflows/novibe.yml')
const claude = readFileSync(workflow, 'utf8').match(/anthropics\/claude-code-action@\w+/)[0]

// act runs the workflow as GitHub would, on this machine, with a stand-in for Claude's action.
function label(world, issue, name, login) {
  const dir = mkdtempSync(join(tmpdir(), 'agentbox-issue-'))
  world.unblock.push(() => rmSync(dir, { recursive: true, force: true }))
  const checkout = join(dir, 'app')
  const git = (...args) => assert.equal(spawnSync('git', args, { stdio: 'inherit' }).status, 0)
  git('clone', '-q', world.github.remote('acme/app'), checkout)
  cpSync(workflow, join(checkout, '.github/workflows/novibe.yml'))
  const event = join(dir, 'event.json')
  writeFileSync(event, JSON.stringify({ action: 'labeled', label: { name }, issue: world.issues[issue], repository: { full_name: 'acme/app', default_branch: 'main' }, sender: { login } }))
  world.labelled = Date.now()
  world.run = spawnSync(
    'act',
    [
      'issues', '--eventpath', event, '--actor', login, '--platform', 'ubuntu-latest=-self-hosted',
      '--local-repository', `${claude}=${join(repo, 'features/support/claude-code-action')}`,
      '--secret', `GITHUB_TOKEN=${run.token}`, '--secret', 'CLAUDE_CODE_OAUTH_TOKEN=test',
      '--env', `GITHUB_API_URL=${world.github.api}`, '--env', 'GITHUB_REPOSITORY=acme/app',
    ],
    { cwd: checkout, encoding: 'utf8', timeout: 5 * 60 * 1000 },
  )
}

Given('"acme\\/app" has issue {int} {string}', function (number, title) {
  this.issues = { [number]: { number, title, body: 'Our accountant needs the orders in a spreadsheet.\n<!-- hidden from the developer -->' } }
})

When('developer {string} puts the label {string} on issue {int}', function (login, name, issue) {
  label(this, issue, name, login)
})

Given('developer {string} put the label {string} on issue {int}', function (login, name, issue) {
  label(this, issue, name, login)
})

When('NoVibe has finished its run on issue 12', function () {
  assert.equal(this.run.status, 0, `the run failed:\n${this.run.stdout}\n${this.run.stderr}`)
})

Then('within a minute NoVibe comments on issue {int} that it has started', function (issue) {
  const [comment] = this.github.comments()
  assert.ok(comment, `no comment:\n${this.run.stdout}\n${this.run.stderr}`)
  assert.equal(comment.issue, `acme/app#${issue}`)
  assert.match(comment.body, /NoVibe has started/)
  assert.ok(comment.at - this.labelled < 60_000, `took ${comment.at - this.labelled} ms`)
  this.comment = comment
})

Then('the comment links the run, where {string} can follow its log', function (_login) {
  assert.match(this.comment.body, /\(https:\/\/github\.com\/acme\/app\/actions\/runs\/\d+\)/)
})

Then('"acme\\/app" has a draft pull request by NoVibe with a spec for "Export orders as CSV"', function () {
  const [pull] = this.github.pulls()
  assert.ok(pull, 'no pull request')
  assert.equal(pull.repo, 'acme/app')
  assert.equal(pull.draft, true)
  assert.equal(pull.base, 'main')
  assert.equal(pull.user.login, 'github-actions[bot]')
  assert.deepEqual(this.github.changes('acme/app', pull.head), ['features/orders/export.feature'])
  this.pull = pull
})

Then('the pull request links issue 12 and lists what NoVibe assumed', function () {
  assert.match(this.pull.body, /#12\b/)
  assert.match(this.pull.body, /^- The export holds the orders of one month\.$/m)
})
