import { fail } from '../lib/process.ts'
import { withCluster, type Cluster } from './cluster.ts'
import { appToken, get, hasGitHubApp } from './github.ts'

const github = process.env.GITHUB_SERVER_URL || 'https://github.com'

const charts = 'oci://ghcr.io/actions/actions-runner-controller-charts'
const controllerVersion = '0.15.1'
const controllerChart = 'sha256:c2497a6dedaaa723322abfe9ea2f5a81b9b8fbb90b38e45d7835b6c7629a3aae'
const controllerImage = 'sha256:4b51a20db717b194e2f3fa96cfe2ddcb21602811f79053c75fd1a383517b9f90'
const scaleSetChart = 'sha256:2ae7e43db61047aa3c4182e73c8f58ace35e796fa07d41b64fb3c39e81e1f365'
const runnerImage = 'ghcr.io/actions/actions-runner:2.339.1@sha256:c42d2486c3e48af611257202bf1616cceaa916d5b56d5a1c84a5a138d206e84f'

const controllerNamespace = 'arc-systems'
const runnerNamespace = 'arc-runners'
const controllerAccount = 'arc'

// It sees the runners' namespace only, so not the sessions' Secrets.
const controllerValues = {
  fullnameOverride: controllerAccount,
  image: { tag: `${controllerVersion}@${controllerImage}` },
  serviceAccount: { name: controllerAccount },
  flags: { watchSingleNamespace: runnerNamespace },
}

type App = { id: string; key: string; installation: string }

const scaleSetValues = (host: string, organization: string, { id, key, installation }: App) => ({
  githubConfigUrl: `${github}/${organization}`,
  githubConfigSecret: { github_app_id: id, github_app_installation_id: installation, github_app_private_key: key },
  runnerScaleSetName: host,
  controllerServiceAccount: { namespace: controllerNamespace, name: controllerAccount },
  template: { spec: { containers: [{ name: 'runner', image: runnerImage, command: ['/home/runner/run.sh'] }] } },
})

function installedApp(cluster: Cluster): App {
  const { data } = JSON.parse(cluster.run('kubectl', ['get', 'secret', 'github-app', '-o', 'json'])) as { data: { id: string; key: string } }
  const installation = cluster.run('kubectl', ['get', 'githubaccesstoken', 'github-token', '-o', 'jsonpath={.spec.installID}'])
  const decode = (value: string) => Buffer.from(value, 'base64').toString()
  return { id: decode(data.id), key: decode(data.key), installation }
}

export async function giveRunner(host: string): Promise<void> {
  if (!hasGitHubApp(host)) fail(`${host} has no GitHub App, which it needs to take issues: create a host with GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY set`)
  const organization = await withCluster(host, async (cluster) => {
    const app = installedApp(cluster)
    const { account } = await get<{ account: { login: string } }>(`/app/installations/${app.installation}`, appToken(app.id, app.key))
    const install = (release: string, chart: string, namespace: string, values: object) =>
      cluster.run('helm', ['upgrade', '--install', release, `${charts}/${chart}`, '--namespace', namespace, '--wait', '--timeout', '5m', '-f', '-'], JSON.stringify(values))
    const namespaces = [controllerNamespace, runnerNamespace].map((name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } }))
    cluster.run('kubectl', ['apply', '--server-side', '--field-manager=agentbox', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'List', items: namespaces }))
    install('arc', `gha-runner-scale-set-controller@${controllerChart}`, controllerNamespace, controllerValues)
    install(host, `gha-runner-scale-set@${scaleSetChart}`, runnerNamespace, scaleSetValues(host, account.login, app))
    const listening = ['wait', `autoscalingrunnerset/${host}`, '--namespace', runnerNamespace, '--for=jsonpath={.status.phase}=Running', '--timeout=3m']
    if (cluster.attempt('kubectl', listening).status !== 0) {
      fail(`${host} is not yet a runner of ${account.login} after 3 minutes: check that its GitHub App has the organization permission "Self-hosted runners: read and write"`)
    }
    return account.login
  })
  console.log(`${host} now takes issues from ${organization}`)
}
