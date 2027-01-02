import { version } from '../package.json'
import { fail, succeeds } from '../lib/process.ts'
import { apiGroup, installController, sessionTemplate } from './chart.ts'
import { withCluster, type Cluster } from './cluster.ts'
import { api, coAuthor, developerLogin, get, hasGitHubApp } from './github.ts'
import { publicKey } from './session.ts'

const github = process.env.GITHUB_SERVER_URL || 'https://github.com'

const charts = 'oci://ghcr.io/actions/actions-runner-controller-charts'
const runnerControllerVersion = '0.15.1'
const runnerControllerChart = 'sha256:c2497a6dedaaa723322abfe9ea2f5a81b9b8fbb90b38e45d7835b6c7629a3aae'
const runnerControllerImage = 'sha256:4b51a20db717b194e2f3fa96cfe2ddcb21602811f79053c75fd1a383517b9f90'
const scaleSetChart = 'sha256:2ae7e43db61047aa3c4182e73c8f58ace35e796fa07d41b64fb3c39e81e1f365'
const runnerImage = 'ghcr.io/actions/actions-runner:2.339.1@sha256:c42d2486c3e48af611257202bf1616cceaa916d5b56d5a1c84a5a138d206e84f'

const runnerControllerNamespace = 'arc-systems'
const runnerNamespace = 'arc-runners'
const runnerControllerAccount = 'arc'

// It sees the runners' namespace only, so not the sessions' Secrets.
const runnerControllerValues = {
  fullnameOverride: runnerControllerAccount,
  image: { tag: `${runnerControllerVersion}@${runnerControllerImage}` },
  serviceAccount: { name: runnerControllerAccount },
  flags: { watchSingleNamespace: runnerNamespace },
}

// The Kubernetes API takes a job for the issue workflow only if GitHub signed that it is: agentbox's
// workflow of this release, started by an issue event that the host's owner caused, in a repo the GitHub App
// is installed on. Others can run a job again, still in the owner's name, so only its first attempt counts.
const issueWorkflow = 'github:issue-workflow'
const repositoryClaim = 'github.com/repository'
export const authentication = (host: string, owner: number, repositories: number[]) => ({
  apiVersion: 'apiserver.config.k8s.io/v1',
  kind: 'AuthenticationConfiguration',
  jwt: [
    {
      issuer: { url: 'https://token.actions.githubusercontent.com', audiences: [`agentbox:${host}`] },
      claimValidationRules: [
        { expression: `claims.actor_id == '${owner}'`, message: 'the job was not started by the owner of the host' },
        { expression: "claims.event_name == 'issues'", message: 'the job was not started by an issue' },
        { expression: "claims.run_attempt == '1'", message: 'the job was run again' },
        { expression: `claims.repository_id in [${repositories.map((id) => `'${id}'`).join(', ')}]`, message: 'the GitHub App of the host is not installed on the repo' },
        {
          expression: `claims.?job_workflow_ref.orValue('') == 'novibe-org/agentbox/.github/workflows/issue.yml@refs/tags/v${version}'`,
          message: `the job is not the issue workflow of agentbox v${version}`,
        },
      ],
      claimMappings: { username: { expression: `'${issueWorkflow}'` }, extra: [{ key: repositoryClaim, valueExpression: 'claims.repository' }] },
    },
  ],
})

// The API reads a changed configuration by itself, and says by its hash which one it uses, but has to restart
// once to be told of it. If it does not take the new one, it is put back as it was.
export const configureApi = (config: object) => `set -eu
config=/etc/rancher/k3s/agentbox-authentication.json
dropin=/etc/rancher/k3s/config.yaml.d/agentbox-issues.yaml
umask 077
mkdir -p /etc/rancher/k3s/config.yaml.d
echo ${Buffer.from(JSON.stringify(config)).toString('base64')} | base64 -d > "$config.new"
printf '"kube-apiserver-arg+":\\n  - authentication-config=%s\\n' "$config" > "$config.dropin"
if cmp -s "$config.dropin" "$dropin"; then
  rm "$config.dropin"
  cp -p "$config" "$config.old"
  mv "$config.new" "$config"
  hash=$(sha256sum "$config" | cut -d ' ' -f 1)
  for i in $(seq 60); do
    if k3s kubectl get --raw /metrics 2>/dev/null | grep "^apiserver_authentication_config_controller_last_config_info{.*$hash" >/dev/null; then rm "$config.old"; exit 0; fi
    sleep 2
  done
  mv "$config.old" "$config"
  exit 1
fi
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

// The runner's controller needs the GitHub App's key beside the runners. The key goes there on the host itself.
const copyAppKey = `set -eu
installation=$(k3s kubectl get githubaccesstoken github-token -o 'jsonpath={.spec.installID}')
k3s kubectl get secret github-app -o json | jq --arg installation "$installation" '{
  apiVersion: "v1", kind: "Secret", metadata: {name: "github-app", namespace: "${runnerNamespace}"},
  data: {github_app_id: .data.id, github_app_installation_id: ($installation | @base64), github_app_private_key: .data.key}
}' | k3s kubectl apply --server-side --force-conflicts --field-manager=agentbox -f - >/dev/null
`

// A job creates issues of its own repo only, the one GitHub signed it for.
const admission = [
  {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingAdmissionPolicy',
    metadata: { name: 'issue-workflow' },
    spec: {
      failurePolicy: 'Fail',
      matchConstraints: { resourceRules: [{ apiGroups: [apiGroup], apiVersions: ['*'], operations: ['CREATE'], resources: ['issues'] }] },
      matchConditions: [{ name: 'issue-workflow', expression: `request.userInfo.username == '${issueWorkflow}'` }],
      validations: [
        {
          expression: `object.spec.url.startsWith(${JSON.stringify(`${github}/`)} + request.userInfo.extra['${repositoryClaim}'][0] + '/issues/')`,
          message: 'the issue is not of the repo GitHub signed the job for',
        },
      ],
    },
  },
  {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingAdmissionPolicyBinding',
    metadata: { name: 'issue-workflow' },
    spec: { policyName: 'issue-workflow', validationActions: ['Deny'] },
  },
]

// All that the issue workflow may do.
const permissions = [
  {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'Role',
    metadata: { name: 'issue-workflow' },
    rules: [{ apiGroups: [apiGroup], resources: ['issues'], verbs: ['create'] }],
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

// Its label is the owner's, so an issue goes to the host of whoever labels it.
const scaleSetValues = (host: string, owner: string, organization: string) => ({
  githubConfigUrl: `${github}/${organization}`,
  githubConfigSecret: 'github-app',
  runnerScaleSetName: host,
  maxRunners: 2,
  scaleSetLabels: [`agentbox-${owner}`],
  controllerServiceAccount: { namespace: runnerControllerNamespace, name: runnerControllerAccount },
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

type Repository = { id: number; owner: { login: string } }

// The repos the host's GitHub App is installed on, by the token its sessions use.
async function installedRepositories(cluster: Cluster): Promise<Repository[]> {
  const token = Buffer.from(cluster.run('kubectl', ['get', 'secret', 'github-token', '-o', 'jsonpath={.data.token}']), 'base64').toString()
  const all: Repository[] = []
  for (let page = 1; ; page++) {
    const { repositories } = await get<{ repositories: Repository[] }>(`/installation/repositories?per_page=100&page=${page}`, token)
    if (!repositories.length) return all
    all.push(...repositories)
  }
}

export async function giveRunner(host: string): Promise<void> {
  if (!hasGitHubApp(host)) fail(`${host} has no GitHub App, which it needs to take issues: create a host with GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY set`)
  const login = developerLogin()
  if (!login) fail(`${host} takes only the issues you label, so agentbox needs your GitHub name: set AGENTBOX_CO_AUTHOR, or github.user in your git config`)
  const owner = await get<{ id: number; login: string }>(`/users/${encodeURIComponent(login)}`)
  if (!Number.isInteger(owner.id) || !/^[\w-]+$/.test(owner.login)) fail(`Cannot look up ${login} on GitHub`)
  const repositories = await withCluster(host, installedRepositories)
  const organization = repositories[0]?.owner.login
  if (!organization) return fail(`The GitHub App of ${host} is not installed on any repo`)
  const asRoot = (script: string) => succeeds('ssh', ['-o', 'ControlPath=none', host, 'sudo sh -s'], { input: script })
  const sessionValues = { authorizedKey: publicKey(), githubApp: true, coAuthor: await coAuthor() }
  console.log(`Having ${host} start sessions for the issues that ${owner.login} labels, and nobody else`)
  if (!asRoot(configureApi(authentication(host, owner.id, repositories.map(({ id }) => id))))) {
    fail(`${host} takes no issues: its Kubernetes API did not take the new configuration, and has the one from before again`)
  }
  await withCluster(host, async (cluster) => {
    const install = (release: string, chart: string, namespace: string, values: object) =>
      cluster.run('helm', ['upgrade', '--install', release, `${charts}/${chart}`, '--namespace', namespace, '--wait', '--timeout', '5m', '-f', '-'], JSON.stringify(values))
    const session = sessionTemplate(cluster, sessionValues, github, api)
    const template = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'issue-session' }, data: { 'session.json': JSON.stringify(session) } }
    const namespaces = [runnerControllerNamespace, runnerNamespace].map((name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } }))
    cluster.run('kubectl', ['apply', '--server-side', '--force-conflicts', '--field-manager=agentbox', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [...namespaces, runnerNetwork(cluster), ...admission, ...permissions, template] }))
    installController(cluster)
    if (!asRoot(copyAppKey)) fail(`${host} takes no issues: its runner did not get the key of its GitHub App`)
    install('arc', `gha-runner-scale-set-controller@${runnerControllerChart}`, runnerControllerNamespace, runnerControllerValues)
    install(host, `gha-runner-scale-set@${scaleSetChart}`, runnerNamespace, scaleSetValues(host, owner.login, organization))
    const listening = ['wait', `autoscalingrunnerset/${host}`, '--namespace', runnerNamespace, '--for=jsonpath={.status.phase}=Running', '--timeout=3m']
    if (cluster.attempt('kubectl', listening).status !== 0) {
      fail(`${host} is not yet a runner of ${organization} after 3 minutes: check that its GitHub App has the organization permission "Self-hosted runners: read and write"`)
    }
  })
  console.log(`${host} now takes issues from ${organization}`)
}
