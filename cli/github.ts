import { createSign } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { attempt, fail, onPath } from '../lib/process.ts'
import { withCluster } from './cluster.ts'
import { hosts } from './paths.ts'

export const api = process.env.GITHUB_API_URL || 'https://api.github.com'

const operatorVersion = '2.15.0'
const operatorChart = 'sha256:839666a0c7dd395b4c6bdc616e31b3a839407afbedf33620696578ab6f2268cb'
const operatorImage = 'sha256:6888f243e5f8f7592c6d7fae2a5547c9e33531441b47b53807b9093b25a00e31'

export type GitHubApp = { id: string; key: string; slug: string; installation: number; bot: number }

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

export function appToken(id: string, key: string): string {
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({ iat: now - 60, exp: now + 540, iss: id })}`
  try {
    return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')}`
  } catch {
    return fail('GITHUB_APP_PRIVATE_KEY is not a private key: set it to the content of the .pem file GitHub gave you for the app')
  }
}

export async function get<T>(path: string, token?: string): Promise<T> {
  const response = await fetch(`${api}${path}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'agentbox', ...(token && { authorization: `Bearer ${token}` }) },
  }).catch((error: Error) => fail(`Cannot reach GitHub: ${error.message}`))
  if (response.status === 401) fail('GitHub does not accept GITHUB_APP_PRIVATE_KEY for the app GITHUB_APP_ID')
  if (!response.ok) fail(`GitHub answered ${response.status} to ${path}`)
  return (await response.json()) as T
}

// The developer's GitHub App from the environment, checked with GitHub.
export async function githubApp(): Promise<GitHubApp | undefined> {
  const id = process.env.GITHUB_APP_ID?.trim()
  const key = process.env.GITHUB_APP_PRIVATE_KEY?.trim()
  if (!id && !key) return undefined
  if (!id || !key) return fail('A GitHub App needs both GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY')
  const token = appToken(id, key)
  const { slug } = await get<{ slug: string }>('/app', token)
  const installations = await get<{ id: number; account: { login: string } }[]>('/app/installations', token)
  const installation = installations[0]
  if (!installation) return fail(`${slug} is not installed on any account: install it at https://github.com/apps/${slug}`)
  if (installations.length > 1) fail(`${slug} is installed on ${installations.map((i) => i.account.login).join(', ')}, and a host can use one account only`)
  const bot = await get<{ id: number }>(`/users/${encodeURIComponent(`${slug}[bot]`)}`)
  return { id, key, slug, installation: installation.id, bot: bot.id }
}

// The GitHub name of the developer, from AGENTBOX_CO_AUTHOR or their git config.
export const developerLogin = () => (process.env.AGENTBOX_CO_AUTHOR ?? gitHubUser()).trim()

const gitHubUser = () => (onPath('git') ? attempt('git', ['config', 'github.user']).stdout : '')

// The developer AGENTBOX_CO_AUTHOR or their git config names, with the address GitHub gives every account.
export async function coAuthor(): Promise<string> {
  const login = developerLogin()
  if (!login) return ''
  const without = (why: string) => (console.error(`${why}, so commits in this session name no co-author`), '')
  const response = await fetch(`${api}/users/${encodeURIComponent(login)}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'agentbox' },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined)
  if (response?.status === 404) return without(`GitHub has no user ${login}`)
  const user = response?.ok ? ((await response.json().catch(() => undefined)) as { id?: number; login?: string } | undefined) : undefined
  if (!Number.isInteger(user?.id) || !/^[\w-]+$/.test(user?.login ?? '')) return without(`Cannot look up ${login} on GitHub`)
  return `${user?.login} <${user?.id}+${user?.login}@users.noreply.github.com>`
}

// Its controller only, in the namespace of the sessions' Secrets only.
const operatorValues = {
  image: { tag: `v${operatorVersion}@${operatorImage}` },
  scopedNamespace: 'default',
  scopedRBAC: true,
  processClusterStore: false,
  processClusterExternalSecret: false,
  processClusterGenerator: false,
  processClusterPushSecret: false,
  processPushSecret: false,
  webhook: { create: false },
  certController: { create: false },
}

const appSecret = ({ id, key }: GitHubApp) => ({
  apiVersion: 'v1',
  kind: 'Secret',
  metadata: { name: 'github-app' },
  type: 'Opaque',
  data: { id: Buffer.from(id).toString('base64'), key: Buffer.from(`${key}\n`).toString('base64') },
})

const tokenGenerator = ({ installation }: GitHubApp) => ({
  apiVersion: 'generators.external-secrets.io/v1alpha1',
  kind: 'GithubAccessToken',
  metadata: { name: 'github-token' },
  spec: {
    url: api,
    appIDRef: { name: 'github-app', key: 'id' },
    installID: String(installation),
    auth: { privateKey: { secretRef: { name: 'github-app', key: 'key' } } },
  },
})

const tokenSecret = ({ slug, bot }: GitHubApp) => ({
  apiVersion: 'external-secrets.io/v1',
  kind: 'ExternalSecret',
  metadata: { name: 'github-token' },
  spec: {
    refreshInterval: '30m',
    target: {
      name: 'github-token',
      template: {
        engineVersion: 'v2',
        data: {
          token: '{{ .token }}',
          app: slug,
          gitconfig: `[user]\n\tname = ${slug}[bot]\n\temail = ${bot}+${slug}[bot]@users.noreply.github.com\n`,
        },
      },
    },
    dataFrom: [
      { sourceRef: { generatorRef: { apiVersion: 'generators.external-secrets.io/v1alpha1', kind: 'GithubAccessToken', name: 'github-token' } } },
    ],
  },
})

// Known on the developer's machine, as a session must not decide what it gets of the developer's own access.
const appRecord = (host: string) => join(hosts, host, 'github-app')

export const hasGitHubApp = (host: string): boolean => existsSync(appRecord(host))

export async function giveGitHubApp(host: string, app: GitHubApp): Promise<void> {
  writeFileSync(appRecord(host), `${app.slug}\n`)
  await withCluster(host, async (cluster) => {
    cluster.run(
      'helm',
      [
        ...['upgrade', '--install', 'external-secrets', `oci://ghcr.io/external-secrets/charts/external-secrets@${operatorChart}`],
        ...['--namespace', 'external-secrets', '--create-namespace', '--wait', '--timeout', '5m', '-f', '-'],
      ],
      JSON.stringify(operatorValues),
    )
    const kinds = ['externalsecrets.external-secrets.io', 'githubaccesstokens.generators.external-secrets.io']
    cluster.run('kubectl', ['wait', '--for=condition=Established', '--timeout=1m', ...kinds.map((kind) => `crd/${kind}`)])
    const items = [appSecret(app), tokenGenerator(app), tokenSecret(app)]
    const apply = ['apply', '--server-side', '--force-conflicts', '--field-manager=agentbox', '-f', '-']
    cluster.run('kubectl', apply, JSON.stringify({ apiVersion: 'v1', kind: 'List', items }))
    const made = cluster.attempt('kubectl', ['wait', 'externalsecret/github-token', '--for=condition=Ready', '--timeout=2m'])
    if (made.status !== 0) fail(`${host} got no token for ${app.slug} from GitHub: kubectl describe externalsecret github-token to look`)
  })
  console.log(`Sessions on ${host} reach GitHub as ${app.slug}`)
}
