import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import sessionChartFile from '../charts/session/Chart.yaml' with { type: 'text' }
import sessionSetup from '../charts/session/setup.sh' with { type: 'text' }
import sessionManifest from '../charts/session/templates/session.yaml' with { type: 'text' }
import sessionDefaults from '../charts/session/values.yaml' with { type: 'text' }
import controllerChartFile from '../charts/controller/Chart.yaml' with { type: 'text' }
import issueCommentDefinition from '../charts/controller/templates/agentbox.novibe.org_issuecomments.yaml' with { type: 'text' }
import questionDefinition from '../charts/controller/templates/agentbox.novibe.org_questions.yaml' with { type: 'text' }
import issueDefinition from '../charts/controller/templates/agentbox.novibe.org_issues.yaml' with { type: 'text' }
import controllerTemplate from '../charts/controller/templates/controller.yaml' with { type: 'text' }
import issueWorkflowRules from '../charts/controller/templates/issue-workflow.yaml' with { type: 'text' }
import controllerRole from '../charts/controller/templates/role.yaml' with { type: 'text' }
import replyWorkflowRules from '../charts/controller/templates/reply-workflow.yaml' with { type: 'text' }
import questionRules from '../charts/controller/templates/session-questions.yaml' with { type: 'text' }
import controllerDefaults from '../charts/controller/values.yaml' with { type: 'text' }
import { fail, type Outcome } from '../lib/process.ts'
import type { Cluster } from './cluster.ts'

// The group of the host's own resources, as in api/.
const apiGroup = 'agentbox.novibe.org'
const controllerRelease = 'agentbox-controller'
const controllerNamespace = 'agentbox-system'

// The session's pod marks its setup here; the CLI and the pod's readiness probe read them.
const readyMarker = '/run/agentbox-ready'
const notClonedMarker = '/run/agentbox-not-cloned'
const failedMarker = '/run/agentbox-failed'
const setupMarkers = { readyMarker, notClonedMarker, failedMarker }
const setupCheckMs = 3000
const imagePullMs = 2 * 60 * 1000

export type SessionValues = { repository: string; branch: string; authorizedKey: string; githubApp: boolean; coAuthor: string }
// What the controller puts an issue's own values in place of.
const issuePlaceholders = { id: 'agentbox-issue-session', repository: 'agentbox-issue-repository', number: 'agentbox-issue-number' }

// A session as Kubernetes objects, for the controller to create.
export function sessionTemplate(cluster: Cluster, values: Omit<SessionValues, 'repository' | 'branch'>, server: string, githubApi: string): object[] {
  const { id, repository, number } = issuePlaceholders
  const own = { repository: `${server}/${repository}.git`, issue: `${repository}/issues/${number}` }
  const chartValues = { ...values, ...own, githubApi, ...setupMarkers }
  const manifest = withChart(sessionChart, chartValues, (chartArguments) => cluster.run('helm', ['template', id, ...chartArguments]))
  const objects = cluster.run('kubectl', ['create', '--dry-run=client', '-o', 'json', '-f', '-'], manifest)
  return JSON.parse(`[${objects.replace(/^\}\s*^\{/gm, '},{')}]`) as object[]
}

export type Installed = { outcome: 'installed' } | { outcome: 'taken' } | { outcome: 'refused'; reason: string }

// The charts are part of the binary, so what they install always matches the CLI that installed it.
const sessionChart = {
  'Chart.yaml': sessionChartFile,
  'values.yaml': sessionDefaults,
  'setup.sh': sessionSetup,
  'templates/session.yaml': sessionManifest,
}
const controllerChart = {
  'Chart.yaml': controllerChartFile,
  'values.yaml': controllerDefaults,
  'templates/issues.yaml': issueDefinition,
  'templates/questions.yaml': questionDefinition,
  'templates/issuecomments.yaml': issueCommentDefinition,
  'templates/controller.yaml': controllerTemplate,
  'templates/role.yaml': controllerRole,
  'templates/issue-workflow.yaml': issueWorkflowRules,
  'templates/reply-workflow.yaml': replyWorkflowRules,
  'templates/session-questions.yaml': questionRules,
}

function withChart<T>(files: Record<string, string>, values: object, work: (chartArguments: string[]) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'agentbox-chart-'))
  try {
    mkdirSync(join(dir, 'templates'))
    for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content)
    const valuesFile = join(dir, 'installed-values.json')
    writeFileSync(valuesFile, JSON.stringify(values))
    return work([dir, '-f', valuesFile])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export type ControllerValues = {
  github: string
  githubApi: string
  hostOwner: string
  issueWorkflow: { user: string; repositoryClaim: string }
  replyWorkflow: { user: string }
}

export function installController(cluster: Cluster, values: ControllerValues): void {
  const flags = ['--namespace', controllerNamespace, '--create-namespace', '--wait', '--timeout', '5m']
  withChart(controllerChart, values, (chartArguments) => cluster.run('helm', ['upgrade', '--install', controllerRelease, ...chartArguments, ...flags]))
}

export function installSession(cluster: Cluster, id: string, values: SessionValues): Installed {
  const chartValues = { ...values, ...setupMarkers }
  const installed = withChart(sessionChart, chartValues, (chartArguments) => cluster.attempt('helm', ['install', id, ...chartArguments]))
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
    // NoVibe can ask before its session is opened, which suspends it.
    if (resumeSession(cluster, id)) continue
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
  const suspended = suspendedSessions(cluster)
  const withPod = sessionsWithPod(cluster).filter(({ id }) => !suspended.includes(id))
  return [...withPod, ...suspended.map((id) => ({ id, state: 'suspended' }))].sort((a, b) => a.id.localeCompare(b.id))
}

// NoVibe asked on the issue and its session takes no memory until the reply.
function suspendedSessions(cluster: Cluster): string[] {
  const listed = cluster.attempt('kubectl', ['get', 'sandboxes', '-o', 'json'])
  if (!foundOrFail('the sandboxes', listed)) return []
  const { items } = JSON.parse(listed.stdout) as { items: { metadata: { name: string }; spec: { operatingMode?: string } }[] }
  return items.filter(({ spec }) => spec.operatingMode === 'Suspended').map(({ metadata }) => metadata.name)
}

const setOperatingMode = (cluster: Cluster, id: string, operatingMode: 'Running' | 'Suspended') =>
  cluster.run('kubectl', ['patch', `sandbox/${id}`, '--type=merge', '-p', JSON.stringify({ spec: { operatingMode } })])

function resumeSession(cluster: Cluster, id: string): boolean {
  if (!suspendedSessions(cluster).includes(id)) return false
  console.log(`Resuming ${id}, which waits for a reply`)
  cluster.run('kubectl', ['wait', `pod/${id}`, '--for=delete', '--timeout=2m'])
  setOperatingMode(cluster, id, 'Running')
  return true
}

export async function resumeUntilReady(cluster: Cluster, id: string): Promise<boolean> {
  if (!resumeSession(cluster, id)) return false
  const setUp = await awaitSetup(cluster, id)
  if (setUp.outcome !== 'ready') fail(`Session ${id} was not resumed: ${setUp.outcome}\n${setUp.reason}`)
  return true
}

function sessionsWithPod(cluster: Cluster): ListedSession[] {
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

const absent = /\(NotFound\)|the server doesn't have a resource type|release: not found/

function foundOrFail(description: string, { status, stderr }: Outcome): boolean {
  if (status !== 0 && !absent.test(stderr)) fail(`Cannot look up ${description}: ${stderr.trim()}`)
  return status === 0
}

const resourceExists = (cluster: Cluster, resource: string) => foundOrFail(resource, cluster.attempt('kubectl', ['get', resource]))

const hasPod = (cluster: Cluster, id: string) => sessionsWithPod(cluster).some((session) => session.id === id)

// A session that lost its pod gets a new one from its sandbox.
export const hasSession = (cluster: Cluster, id: string) => hasPod(cluster, id) || resourceExists(cluster, `sandbox/${id}`)

// An issue can wait for a session that did not start.
export const isRemovable = (cluster: Cluster, id: string) => hasSession(cluster, id) || resourceExists(cluster, issueResource(id))

function removalRefusal(cluster: Cluster, id: string): Removed | undefined {
  const checked = cluster.attempt('kubectl', ['exec', id, '--', 'sh', '-c', unpushedWork(id)])
  if (checked.status === 3) return { outcome: 'lost' }
  if (checked.status !== 0) fail(`Cannot check the work in ${id}: ${checked.stderr.trim()}`)
  const repos = printable(checked.stdout).split('\n').filter(Boolean)
  return repos.length ? { outcome: 'unpushed', repos } : undefined
}

type Owners = { hasRelease: boolean; hasIssue: boolean }

const issueResource = (id: string) => `issues.${apiGroup}/${id}`

// The issue goes first, or the controller would start its session once the name is free.
function deleteSession(cluster: Cluster, id: string, { hasRelease, hasIssue }: Owners): void {
  if (hasIssue) cluster.run('kubectl', ['delete', issueResource(id), '--cascade=foreground'])
  if (hasRelease) cluster.run('helm', ['uninstall', id, '--wait'])
  else deleteSessionWithoutOwner(cluster, id)
}

// An agentbox up to 0.11 started a session for an issue as no Helm release, and had no issue on the host.
function deleteSessionWithoutOwner(cluster: Cluster, id: string): void {
  cluster.run('kubectl', ['delete', `sandbox/${id}`, `configmap/${id}-setup`, '--ignore-not-found', '--cascade=foreground'])
}

export async function removeSessionFrom(cluster: Cluster, id: string): Promise<Removed> {
  const wasSuspended = await resumeUntilReady(cluster, id)
  const hasRelease = foundOrFail(`the release ${id}`, cluster.attempt('helm', ['status', id]))
  const hasIssue = resourceExists(cluster, issueResource(id))
  const running = hasPod(cluster, id)
  if (!running && resourceExists(cluster, `sandbox/${id}`)) return { outcome: 'lost' }
  if (!running && !hasRelease && !hasIssue) return { outcome: 'missing' }
  const refusal = running ? removalRefusal(cluster, id) : undefined
  if (refusal) {
    if (wasSuspended) setOperatingMode(cluster, id, 'Suspended')
    return refusal
  }
  deleteSession(cluster, id, { hasRelease, hasIssue })
  return { outcome: 'removed' }
}
