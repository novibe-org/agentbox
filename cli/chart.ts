import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import chart from '../chart/Chart.yaml' with { type: 'text' }
import askHook from '../chart/ask.sh' with { type: 'text' }
import questions from '../chart/questions.mjs' with { type: 'text' }
import setup from '../chart/setup.sh' with { type: 'text' }
import session from '../chart/templates/session.yaml' with { type: 'text' }
import defaults from '../chart/values.yaml' with { type: 'text' }
import { fail } from '../lib/process.ts'
import type { Cluster } from './cluster.ts'

// The session's pod marks its setup here; the CLI and the pod's readiness probe read them.
const readyMarker = '/run/agentbox-ready'
const notClonedMarker = '/run/agentbox-not-cloned'
const failedMarker = '/run/agentbox-failed'
const setupCheckMs = 3000
const imagePullMs = 2 * 60 * 1000

export type SessionValues = { repository: string; branch: string; authorizedKey: string; githubApp: boolean; coAuthor: string }
// What the issue workflow puts an issue's own values in place of.
export const issuePlaceholders = { id: 'agentbox-issue-session', repository: 'agentbox-issue-repository', number: 'agentbox-issue-number' }

export type KubernetesObject = { kind: string; metadata: { name: string }; data?: Record<string, string>; spec?: Record<string, unknown> }

// A session as Kubernetes objects, for the issue workflow to create: it has no Helm, which would need to
// read every Secret beside the sessions.
export function sessionTemplate(cluster: Cluster, values: Omit<SessionValues, 'repository' | 'branch'> & { owner: string }, server: string, githubApi: string): KubernetesObject[] {
  const { id, repository, number } = issuePlaceholders
  const own = { repository: `${server}/${repository}.git`, issue: `${repository}/issues/${number}` }
  const manifest = withChart((dir) => {
    const valuesFile = join(dir, 'values.json')
    writeFileSync(valuesFile, JSON.stringify({ ...values, ...own, githubApi, readyMarker, notClonedMarker, failedMarker }))
    return cluster.run('helm', ['template', id, dir, '-f', valuesFile])
  })
  const objects = cluster.run('kubectl', ['create', '--dry-run=client', '-o', 'json', '-f', '-'], manifest)
  return JSON.parse(`[${objects.replace(/^\}\s*^\{/gm, '},{')}]`) as KubernetesObject[]
}

export type Installed = { outcome: 'installed' } | { outcome: 'taken' } | { outcome: 'refused'; reason: string }

// The chart is part of the binary, so a session always matches the CLI that created it.
function withChart<T>(work: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'agentbox-chart-'))
  try {
    mkdirSync(join(dir, 'templates'))
    writeFileSync(join(dir, 'Chart.yaml'), chart)
    writeFileSync(join(dir, 'values.yaml'), defaults)
    const files = { 'setup.sh': setup, 'questions.mjs': questions, 'ask.sh': askHook }
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    writeFileSync(join(dir, 'templates', 'session.yaml'), session)
    return work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function installSession(cluster: Cluster, id: string, values: SessionValues): Installed {
  const installed = withChart((dir) => {
    const valuesFile = join(dir, 'values.json')
    writeFileSync(valuesFile, JSON.stringify({ ...values, readyMarker, notClonedMarker, failedMarker }))
    return cluster.attempt('helm', ['install', id, dir, '-f', valuesFile])
  })
  if (installed.status === 0) return { outcome: 'installed' }
  if (/cannot re-use a name that is still in use/.test(installed.stderr)) return { outcome: 'taken' }
  return { outcome: 'refused', reason: installed.stderr.trim() }
}

type ContainerStatus = { ready: boolean; state?: { waiting?: { reason?: string; message?: string } } }
export type SetUp = { outcome: 'ready' } | { outcome: 'not cloned' | 'image not pulled'; reason: string }

const pullFailures = ['ErrImagePull', 'ImagePullBackOff']

// What git and the registry say comes from other machines, so it must not control the developer's terminal.
const printable = (text: string) => text.replace(/[^\P{Cc}\n\t]/gu, '').trim()

export async function awaitSetup(cluster: Cluster, id: string): Promise<SetUp> {
  let failingSince: number | undefined
  for (;;) {
    await sleep(setupCheckMs)
    const pod = cluster.attempt('kubectl', ['get', 'pod', id, '-o', 'jsonpath={.status.containerStatuses[0]}'])
    const container = pod.status === 0 && pod.stdout ? (JSON.parse(pod.stdout) as ContainerStatus) : undefined
    if (container?.ready) return { outcome: 'ready' }
    const waiting = container?.state?.waiting
    if (waiting && pullFailures.includes(waiting.reason ?? '')) {
      failingSince ??= Date.now()
      if (Date.now() - failingSince >= imagePullMs) {
        return { outcome: 'image not pulled', reason: printable(waiting.message ?? '') }
      }
      continue
    }
    failingSince = undefined
    const notCloned = cluster.attempt('kubectl', ['exec', id, '--', 'cat', notClonedMarker])
    if (notCloned.status === 0) return { outcome: 'not cloned', reason: printable(notCloned.stdout) }
    const failed = cluster.attempt('kubectl', ['exec', id, '--', 'cat', failedMarker])
    if (failed.status === 0) fail(`The setup of ${id} failed:\n${failed.stdout.trim()}`)
  }
}

export type ListedSession = { id: string; state: string }

export function listSessionsOn(cluster: Cluster): ListedSession[] {
  const pods = JSON.parse(cluster.run('kubectl', ['get', 'pods', '-l', 'agentbox.session', '-o', 'json'])) as {
    items: { metadata: { name: string }; status: { phase: string; containerStatuses?: { ready: boolean }[] } }[]
  }
  return pods.items.map(({ metadata, status }) => ({
    id: metadata.name,
    state: status.containerStatuses?.[0]?.ready ? 'running' : status.phase.toLowerCase(),
  }))
}

// Returns once the session's pod and volume are gone too, so its id can be used again.
export function discardSession(cluster: Cluster, id: string): void {
  cluster.run('helm', ['uninstall', id, '--cascade', 'foreground', '--wait'])
}

// Lists, inside the dev container, each repo of the workspace with work not yet pushed.
// A session whose repo could not be cloned has none.
const unpushedWork = (id: string) => `[ ! -f ${notClonedMarker} ] || [ -d /workspaces/${id}/.git ] || exit 0
c=$(docker ps -q --filter label=devcontainer.local_folder=/workspaces/${id})
[ -n "$c" ] || exit 3
docker exec -u 1000 -w /workspaces/${id} "$c" sh -c '
for repo in . $(find projects -mindepth 2 -maxdepth 2 -name .git 2>/dev/null | sed "s|/.git$||"); do
  if [ -n "$(git -C "$repo" status --porcelain)" ] || [ -n "$(git -C "$repo" log --branches --not --remotes --oneline)" ]; then echo "$repo"; fi
done'`

export type Removed = { outcome: 'removed' } | { outcome: 'missing' } | { outcome: 'lost' } | { outcome: 'unpushed'; repos: string[] }

export function removeSessionFrom(cluster: Cluster, id: string): Removed {
  const release = cluster.attempt('helm', ['status', id]).status === 0
  if (!release && !listSessionsOn(cluster).some((session) => session.id === id)) return { outcome: 'missing' }
  const checked = cluster.attempt('kubectl', ['exec', id, '--', 'sh', '-c', unpushedWork(id)])
  if (checked.status === 3) return { outcome: 'lost' }
  if (checked.status !== 0) fail(`Cannot check the work in ${id}: ${checked.stderr.trim()}`)
  const repos = checked.stdout.split('\n').filter(Boolean)
  if (repos.length) return { outcome: 'unpushed', repos }
  // A session started for an issue is no Helm release.
  if (release) cluster.run('helm', ['uninstall', id, '--wait'])
  else {
    cluster.run('kubectl', ['delete', `sandbox/${id}`, `configmap/${id}-setup`, '--ignore-not-found', '--cascade=foreground'])
    // A host last updated by an agentbox before 0.12 has no such resource.
    const comments = cluster.attempt('kubectl', ['delete', 'issuecomments', '-l', `agentbox.session=${id}`])
    if (comments.status !== 0 && !/doesn't have a resource type/.test(comments.stderr)) fail(`Cannot delete the replies to ${id}: ${comments.stderr.trim()}`)
  }
  return { outcome: 'removed' }
}
