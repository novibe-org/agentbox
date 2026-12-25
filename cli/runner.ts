import { version } from '../package.json'
import { fail, succeeds } from '../lib/process.ts'
import { sessionTemplate } from './chart.ts'
import { withCluster, type Cluster } from './cluster.ts'
import { api, appToken, coAuthor, developerLogin, get, hasGitHubApp } from './github.ts'
import { publicKey } from './session.ts'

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

// The Kubernetes API takes a job for the issue workflow only if GitHub signed that it is: agentbox's
// workflow of this release, started by an issue event that the host's owner caused (ADR 0010).
const issueWorkflow = 'github:issue-workflow'
const authentication = (host: string, owner: number) => ({
  apiVersion: 'apiserver.config.k8s.io/v1',
  kind: 'AuthenticationConfiguration',
  jwt: [
    {
      issuer: { url: 'https://token.actions.githubusercontent.com', audiences: [`agentbox:${host}`] },
      claimValidationRules: [
        { expression: `claims.actor_id == '${owner}'`, message: 'the job was not started by the owner of the host' },
        { expression: "claims.event_name == 'issues'", message: 'the job was not started by an issue' },
        {
          expression: `claims.?job_workflow_ref.orValue('') == 'novibe-org/agentbox/.github/workflows/issue.yml@refs/tags/v${version}'`,
          message: `the job is not the issue workflow of agentbox v${version}`,
        },
      ],
      claimMappings: { username: { expression: `'${issueWorkflow}'` } },
    },
  ],
})

// Restarts the API only when something changed, and puts it back as it was if it does not come up again.
const configureApi = (config: object) => `set -eu
config=/etc/rancher/k3s/agentbox-authentication.json
dropin=/etc/rancher/k3s/config.yaml.d/agentbox-issues.yaml
umask 077
mkdir -p /etc/rancher/k3s/config.yaml.d
echo ${Buffer.from(JSON.stringify(config)).toString('base64')} | base64 -d > "$config.new"
printf '"kube-apiserver-arg+":\\n  - authentication-config=%s\\n' "$config" > "$config.dropin"
if cmp -s "$config.new" "$config" && cmp -s "$config.dropin" "$dropin"; then rm "$config.new" "$config.dropin"; exit 0; fi
ready() { for i in $(seq 60); do k3s kubectl get --raw /readyz >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }
for file in "$config" "$dropin"; do rm -f "$file.old"; [ ! -f "$file" ] || cp -p "$file" "$file.old"; done
mv "$config.new" "$config"
mv "$config.dropin" "$dropin"
if timeout 180 systemctl restart k3s && ready; then rm -f "$config.old" "$dropin.old"; exit 0; fi
for file in "$config" "$dropin"; do if [ -f "$file.old" ]; then mv "$file.old" "$file"; else rm -f "$file"; fi; done
systemctl restart k3s
ready
exit 1
`

// All that the issue workflow may do: read the session template, and create a session from it.
const permissions = [
  {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'Role',
    metadata: { name: 'issue-workflow' },
    rules: [
      { apiGroups: [''], resources: ['configmaps'], resourceNames: ['issue-session'], verbs: ['get'] },
      { apiGroups: [''], resources: ['configmaps'], verbs: ['create'] },
      { apiGroups: ['agents.x-k8s.io'], resources: ['sandboxes'], verbs: ['create'] },
    ],
  },
  {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'RoleBinding',
    metadata: { name: 'issue-workflow' },
    roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'issue-workflow' },
    subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: issueWorkflow }],
  },
]

// A job can be someone else's, so it reaches the internet and the Kubernetes API, but not the sessions,
// the host, its cloud provider's metadata or the tailnet.
function runnerNetwork(cluster: Cluster) {
  const nodes = JSON.parse(cluster.run('kubectl', ['get', 'nodes', '-o', 'json'])) as { items: { status: { addresses: { type: string; address: string }[] } }[] }
  const addresses = nodes.items.flatMap(({ status }) => status.addresses).filter(({ type, address }) => type !== 'Hostname' && !address.includes(':'))
  const hostAddresses = [...new Set(addresses.map(({ address }) => `${address}/32`))]
  const kubeDns = { namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } }, podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }
  const notInternet = ['10.0.0.0/8', '100.64.0.0/10', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16']
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name: 'runners', namespace: runnerNamespace },
    spec: {
      podSelector: {},
      policyTypes: ['Ingress', 'Egress'],
      egress: [
        { to: [kubeDns], ports: [{ port: 53, protocol: 'UDP' }, { port: 53, protocol: 'TCP' }] },
        { to: hostAddresses.map((cidr) => ({ ipBlock: { cidr } })), ports: [{ port: 6443, protocol: 'TCP' }] },
        { to: [{ ipBlock: { cidr: '0.0.0.0/0', except: [...notInternet, ...hostAddresses] } }] },
      ],
    },
  }
}

type App = { id: string; key: string; installation: string }

// Its label is the owner's, so an issue goes to the host of whoever labels it.
const scaleSetValues = (host: string, owner: string, organization: string, { id, key, installation }: App) => ({
  githubConfigUrl: `${github}/${organization}`,
  githubConfigSecret: { github_app_id: id, github_app_installation_id: installation, github_app_private_key: key },
  runnerScaleSetName: host,
  maxRunners: 2,
  scaleSetLabels: [`agentbox-${owner}`],
  controllerServiceAccount: { namespace: controllerNamespace, name: controllerAccount },
  template: {
    spec: {
      runtimeClassName: 'sysbox-runc',
      hostUsers: false,
      automountServiceAccountToken: false,
      containers: [
        {
          name: 'runner',
          image: runnerImage,
          command: ['/home/runner/run.sh'],
          env: [{ name: 'AGENTBOX_HOST', value: host }],
          resources: { limits: { cpu: '1', memory: '2Gi', 'ephemeral-storage': '5Gi' }, requests: { cpu: '100m', memory: '256Mi' } },
          volumeMounts: [{ name: 'kubernetes-ca', mountPath: '/etc/agentbox', readOnly: true }],
        },
      ],
      volumes: [{ name: 'kubernetes-ca', configMap: { name: 'kube-root-ca.crt' } }],
    },
  },
})

function installedApp(cluster: Cluster): App {
  const { data } = JSON.parse(cluster.run('kubectl', ['get', 'secret', 'github-app', '-o', 'json'])) as { data: { id: string; key: string } }
  const installation = cluster.run('kubectl', ['get', 'githubaccesstoken', 'github-token', '-o', 'jsonpath={.spec.installID}'])
  const decode = (value: string) => Buffer.from(value, 'base64').toString()
  return { id: decode(data.id), key: decode(data.key), installation }
}

export async function giveRunner(host: string): Promise<void> {
  if (!hasGitHubApp(host)) fail(`${host} has no GitHub App, which it needs to take issues: create a host with GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY set`)
  const login = developerLogin()
  if (!login) fail(`${host} takes only the issues you label, so agentbox needs your GitHub name: set AGENTBOX_CO_AUTHOR, or github.user in your git config`)
  const owner = await get<{ id: number; login: string }>(`/users/${encodeURIComponent(login)}`)
  if (!Number.isInteger(owner.id) || !/^[\w-]+$/.test(owner.login)) fail(`Cannot look up ${login} on GitHub`)
  const sessionValues = { authorizedKey: publicKey(), githubApp: true, coAuthor: await coAuthor() }
  console.log(`Having the Kubernetes API of ${host} check who starts a session`)
  if (!succeeds('ssh', ['-o', 'ControlPath=none', host, 'sudo sh -s'], { input: configureApi(authentication(host, owner.id)) })) {
    fail(`${host} takes no issues: its Kubernetes API did not start with the new configuration, and has the one from before again`)
  }
  const organization = await withCluster(host, async (cluster) => {
    const app = installedApp(cluster)
    const { account } = await get<{ account: { login: string } }>(`/app/installations/${app.installation}`, appToken(app.id, app.key))
    const install = (release: string, chart: string, namespace: string, values: object) =>
      cluster.run('helm', ['upgrade', '--install', release, `${charts}/${chart}`, '--namespace', namespace, '--wait', '--timeout', '5m', '-f', '-'], JSON.stringify(values))
    const template = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'issue-session' }, data: { 'session.json': sessionTemplate(cluster, sessionValues, api) } }
    const namespaces = [controllerNamespace, runnerNamespace].map((name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } }))
    cluster.run('kubectl', ['apply', '--server-side', '--force-conflicts', '--field-manager=agentbox', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [...namespaces, runnerNetwork(cluster), ...permissions, template] }))
    install('arc', `gha-runner-scale-set-controller@${controllerChart}`, controllerNamespace, controllerValues)
    install(host, `gha-runner-scale-set@${scaleSetChart}`, runnerNamespace, scaleSetValues(host, owner.login, account.login, app))
    const listening = ['wait', `autoscalingrunnerset/${host}`, '--namespace', runnerNamespace, '--for=jsonpath={.status.phase}=Running', '--timeout=3m']
    if (cluster.attempt('kubectl', listening).status !== 0) {
      fail(`${host} is not yet a runner of ${account.login} after 3 minutes: check that its GitHub App has the organization permission "Self-hosted runners: read and write"`)
    }
    return account.login
  })
  console.log(`${host} now takes issues from ${organization}`)
}
