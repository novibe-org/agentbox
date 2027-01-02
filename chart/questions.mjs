// Runs in the pod of a session started for an issue: asks NoVibe's questions on the issue, and hands it the
// reply of the host's owner. A reply arrives as an IssueComment of this host's Kubernetes API (ADR 0012).
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const [container] = process.argv.slice(2)
const { SESSION_ID: session, SESSION_ISSUE: issue, SESSION_OWNER: owner, SESSION_GITHUB_API: gitHubApi } = process.env
const waiting = 'novibe:waiting'
const questions = '/run/agentbox-questions'
const gitHubToken = '/var/lib/agentbox/github-token/token'
const claudeToken = '/var/lib/agentbox/claude-token/token'
const comments = 'https://kubernetes.default.svc/apis/agentbox.novibe.org/v1alpha1/namespaces/default/issuecomments'
const longestRetryMs = 60_000
// What is open on the issue, kept with the workspace so that a reply still counts after a restart.
const openQuestion = `/workspaces/.${session}-question.json`

// Kubernetes renews both tokens while the session runs, so each request reads them again.
const token = (file) => readFileSync(file, 'utf8').trim()

async function request(url, credential, { headers, ...options }) {
  const response = await fetch(url, { ...options, headers: { ...headers, authorization: `Bearer ${token(credential)}`, 'user-agent': 'agentbox' } })
  // A label that someone took off already is off.
  if (response.ok || (options.method === 'DELETE' && response.status === 404)) return response
  throw new Error(`${options.method ?? 'GET'} ${new URL(url).pathname} answered ${response.status}`)
}

// A question may wait for days, so it outlasts GitHub or Kubernetes being away.
async function retry(signal, work) {
  for (let delay = 1000; ; delay = Math.min(delay * 2, longestRetryMs)) {
    try {
      return await work()
    } catch (error) {
      signal.throwIfAborted()
      console.error(error.cause ?? error)
      await sleep(delay, undefined, { signal })
    }
  }
}

const gitHub = (signal, method, path, body) =>
  retry(signal, () =>
    request(`${gitHubApi}/repos/${issue}${path}`, gitHubToken, {
      method,
      signal,
      headers: { accept: 'application/vnd.github+json' },
      body: body && JSON.stringify(body),
    }),
  )

// The question is public, and an agent misled by what it read could put a token in it.
const withoutTokens = (text) => [gitHubToken, claudeToken].filter(existsSync).map(token).filter(Boolean).reduce((safe, secret) => safe.replaceAll(secret, '[token]'), text)

const asComment = (asked) =>
  [
    ...asked.map(({ question, options, multiSelect }, index) =>
      [`**${index + 1}. ${question}**${multiSelect ? ' (more than one is fine)' : ''}`, ...options.map(({ label, description }) => `- **${label}**: ${description}`)].join('\n'),
    ),
    `@${owner}, reply on this issue in your own words, or answer in the terminal: \`agentbox open ${session}\``,
  ].join('\n\n')

// Whoever stops reading closes the stream, and with it the watch.
async function* lines(stream) {
  let rest = ''
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    const parts = (rest + chunk).split('\n')
    rest = parts.pop()
    yield* parts
  }
}

const isReply = ({ spec }, since) => spec.author.toLowerCase() === owner.toLowerCase() && Date.parse(spec.createdAt) >= since

// Lists before it watches, and again each time Kubernetes ends the watch, so no reply falls in between.
async function firstReply(signal, since) {
  const ours = `labelSelector=${encodeURIComponent(`agentbox.session=${session}`)}`
  const kubernetes = (query) => request(`${comments}?${ours}${query}`, '/var/run/secrets/agentbox/token', { signal })
  const { items, metadata } = await (await kubernetes('')).json()
  const earlier = items.filter((comment) => isReply(comment, since)).sort((a, b) => Date.parse(a.spec.createdAt) - Date.parse(b.spec.createdAt))
  if (earlier.length) return earlier[0]
  const watch = await kubernetes(`&watch=1&timeoutSeconds=300&resourceVersion=${metadata.resourceVersion}`)
  for await (const line of lines(watch.body)) {
    const { type, object } = JSON.parse(line)
    if (type === 'ERROR') throw new Error(`Kubernetes ended the watch: ${object.message}`)
    if (type === 'ADDED' && isReply(object, since)) return object
  }
}

const inContainer = (script, stdio) => spawn('docker', ['exec', '-i', '-u', '1000', container, 'sh', '-c', script], { stdio })

function handOver(id, answer) {
  const file = `${questions}/${id}`
  inContainer(`cat > ${file}.part && mv ${file}.part ${file}`, ['pipe', 'inherit', 'inherit']).stdin.end(JSON.stringify(answer))
}

// Posts the question, unless it is the one that is open already, and tells since when a reply counts.
async function post(input, signal) {
  const asked = JSON.stringify(input.questions)
  const open = existsSync(openQuestion) && JSON.parse(readFileSync(openQuestion, 'utf8'))
  if (open.asked === asked) return Date.parse(open.since)
  // The label and the assignee decide whether a reply reaches this host, so they are there before the question.
  await gitHub(signal, 'POST', '/labels', { labels: [waiting] })
  await gitHub(signal, 'POST', '/assignees', { assignees: [owner] })
  const posted = await (await gitHub(signal, 'POST', '/comments', { body: withoutTokens(asComment(input.questions)) })).json()
  writeFileSync(openQuestion, JSON.stringify({ asked, since: posted.created_at }))
  return Date.parse(posted.created_at)
}

let unlabelled = Promise.resolve()

async function ask(id, input, signal) {
  await unlabelled
  const since = await post(input, signal)
  let reply
  while (!reply) reply = await retry(signal, () => firstReply(signal, since))
  const answers = Object.fromEntries(input.questions.map(({ question }) => [question, reply.spec.body]))
  rmSync(openQuestion, { force: true })
  handOver(id, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...input, answers } } })
  // The next question waits for this, as it sets the label again.
  unlabelled = gitHub(new AbortController().signal, 'DELETE', `/labels/${encodeURIComponent(waiting)}`)
}

// The hook in the dev container writes each question as a line: its id, then what Claude Code told the hook.
const hook = inContainer(`while :; do cat ${questions}/ask; done`, ['ignore', 'pipe', 'inherit'])
hook.on('close', () => process.exit(1))
let current
for await (const line of createInterface({ input: hook.stdout })) {
  const [, id, asked] = line.match(/^(\d+-\d+) (.*)$/) ?? []
  if (!id) continue
  current?.abort()
  current = new AbortController()
  ask(id, JSON.parse(asked).tool_input, current.signal).catch((error) => error.name === 'AbortError' || console.error(error))
}
