import { version } from '../package.json'
import { fail, succeeds } from '../lib/process.ts'
import { issuePlaceholders, sessionTemplate, type KubernetesObject } from './chart.ts'
import { withCluster, type Cluster } from './cluster.ts'
import { api, coAuthor, developerLogin, get, hasGitHubApp } from './github.ts'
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
// workflow of this release, started by an issue or a comment of the host's owner, in a repo the GitHub App
// is installed on. Others can run a job again, still in the owner's name, so only its first attempt counts.
const issueWorkflow = 'github:issue-workflow'
const issueComment = 'github:issue-comment'
const issueSession = 'issue-session'
const repositoryClaim = 'github.com/repository'
export const authentication = (host: string, owner: number, repositories: number[]) => ({
  apiVersion: 'apiserver.config.k8s.io/v1',
  kind: 'AuthenticationConfiguration',
  jwt: [
    {
      issuer: { url: 'https://token.actions.githubusercontent.com', audiences: [`agentbox:${host}`] },
      claimValidationRules: [
        { expression: `claims.actor_id == '${owner}'`, message: 'the job was not started by the owner of the host' },
        { expression: "claims.event_name in ['issues', 'issue_comment']", message: 'the job was not started by an issue or a comment' },
        { expression: "claims.run_attempt == '1'", message: 'the job was run again' },
        { expression: `claims.repository_id in [${repositories.map((id) => `'${id}'`).join(', ')}]`, message: 'the GitHub App of the host is not installed on the repo' },
        {
          expression: `claims.?job_workflow_ref.orValue('') == 'novibe-org/agentbox/.github/workflows/issue.yml@refs/tags/v${version}'`,
          message: `the job is not the issue workflow of agentbox v${version}`,
        },
      ],
      claimMappings: { username: { expression: `claims.event_name == 'issues' ? '${issueWorkflow}' : '${issueComment}'` }, extra: [{ key: repositoryClaim, valueExpression: 'claims.repository' }] },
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

// A value as a CEL expression, with the issue's own values in place of the placeholders.
function cel(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => `dyn(${cel(item)})`).join(', ')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: dyn(${cel(item)})`).join(', ')}}`
  if (typeof value !== 'string') return JSON.stringify(value)
  const { id, repository, number } = issuePlaceholders
  const own: Record<string, string> = { [id]: 'variables.id', [repository]: 'variables.repository', [number]: 'variables.number' }
  const parts = value.split(new RegExp(`(${Object.keys(own).join('|')})`)).filter(Boolean)
  return parts.map((part) => own[part] ?? JSON.stringify(part)).join(' + ') || '""'
}

// Creating a pod is as good as being root on the host, so what the issue workflow creates has to be the
// session template, for an issue of the repo that GitHub signed the job for.
export function admission(template: KubernetesObject[]) {
  const sandbox = template.find(({ kind }) => kind === 'Sandbox')?.spec as { podTemplate: unknown; volumeClaimTemplates: unknown }
  const files = Object.entries(template.find(({ kind }) => kind === 'ConfigMap')?.data ?? {})
  const sameFiles = files.map(([name, text]) => `object.data[${JSON.stringify(name)}] == ${JSON.stringify(text)}`).join(' && ')
  const isSandbox = "object.kind == 'Sandbox'"
  return [
    {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind: 'ValidatingAdmissionPolicy',
      metadata: { name: 'issue-workflow' },
      spec: {
        failurePolicy: 'Fail',
        matchConstraints: {
          resourceRules: [
            { apiGroups: [''], apiVersions: ['*'], operations: ['CREATE'], resources: ['configmaps'] },
            { apiGroups: ['agents.x-k8s.io'], apiVersions: ['*'], operations: ['CREATE'], resources: ['sandboxes'] },
          ],
        },
        matchConditions: [{ name: 'issue-workflow', expression: `request.userInfo.username == '${issueWorkflow}'` }],
        variables: [
          { name: 'id', expression: 'object.metadata.name' },
          { name: 'number', expression: "object.metadata.name.split('-')[size(object.metadata.name.split('-')) - 1]" },
          { name: 'repository', expression: `request.userInfo.extra['${repositoryClaim}'][0]` },
        ],
        validations: [
          { expression: `!(${isSandbox}) || object.spec.podTemplate == ${cel(sandbox.podTemplate)}`, message: "the pod is not the host's session template" },
          { expression: `!(${isSandbox}) || object.spec.volumeClaimTemplates == ${cel(sandbox.volumeClaimTemplates)}`, message: "the volume is not the host's session template" },
          {
            expression: `${isSandbox} || (object.metadata.name.endsWith('-setup') && !has(object.binaryData) && object.data.all(file, file in ${JSON.stringify([...files.map(([name]) => name), 'issue.md'])}) && ${sameFiles})`,
            message: "the setup is not the host's session template",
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
}

// A reply of the host's owner to a question NoVibe asked on an issue. It names the issue by its link, so one from
// another tracker fits too. Stored replies are read by later releases, so its fields only grow.
const issueComments = 'issuecomments'
const group = 'agentbox.novibe.org'
const commentDefinition = {
  apiVersion: 'apiextensions.k8s.io/v1',
  kind: 'CustomResourceDefinition',
  metadata: { name: `${issueComments}.${group}` },
  spec: {
    group,
    scope: 'Namespaced',
    names: { kind: 'IssueComment', plural: issueComments, singular: 'issuecomment' },
    versions: [
      {
        name: 'v1alpha1',
        served: true,
        storage: true,
        schema: {
          openAPIV3Schema: {
            type: 'object',
            required: ['spec'],
            properties: {
              spec: {
                type: 'object',
                required: ['issue', 'author', 'createdAt', 'body'],
                properties: {
                  issue: { type: 'string', format: 'uri', maxLength: 2048 },
                  author: { type: 'string', maxLength: 256 },
                  createdAt: { type: 'string', format: 'date-time' },
                  body: { type: 'string', minLength: 1, maxLength: 65536 },
                },
              },
            },
          },
        },
      },
    ],
  },
}

// GitHub signs the repo of a comment but not its issue, so for that the host trusts the issue workflow.
const commentAdmission = [
  {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingAdmissionPolicy',
    metadata: { name: 'issue-comment' },
    spec: {
      failurePolicy: 'Fail',
      matchConstraints: { resourceRules: [{ apiGroups: [group], apiVersions: ['*'], operations: ['CREATE'], resources: [issueComments] }] },
      matchConditions: [{ name: 'issue-comment', expression: `request.userInfo.username == '${issueComment}'` }],
      variables: [
        { name: 'issues', expression: `'${github}/' + request.userInfo.extra['${repositoryClaim}'][0] + '/issues/'` },
        { name: 'session', expression: "object.metadata.?labels['agentbox.session'].orValue('')" },
      ],
      validations: [
        { expression: "object.spec.issue.startsWith(variables.issues) && object.spec.issue.substring(size(variables.issues)).matches('^[0-9]+$')", message: 'the issue is not one of the repo the job is for' },
        { expression: "variables.session.endsWith('-' + object.spec.issue.substring(size(variables.issues)))", message: 'the session is not for the issue' },
        { expression: "object.metadata.name.matches('^comment-[0-9]+$')", message: 'it is not named for a comment' },
      ],
    },
  },
  {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingAdmissionPolicyBinding',
    metadata: { name: 'issue-comment' },
    spec: { policyName: 'issue-comment', validationActions: ['Deny'] },
  },
]

const rbac = 'rbac.authorization.k8s.io'
type Subject = { kind: 'User'; apiGroup: string; name: string } | { kind: 'ServiceAccount'; namespace: string; name: string }
const allow = (name: string, subject: Subject, rules: object[]) => [
  { apiVersion: `${rbac}/v1`, kind: 'Role', metadata: { name }, rules },
  { apiVersion: `${rbac}/v1`, kind: 'RoleBinding', metadata: { name }, roleRef: { apiGroup: rbac, kind: 'Role', name }, subjects: [subject] },
]

// All that a job and a session may do. For a label a job reads the session template and creates a session from it,
// for a comment it creates the reply, and a session waits for the replies.
const permissions = [
  ...allow('issue-workflow', { kind: 'User', apiGroup: rbac, name: issueWorkflow }, [
    { apiGroups: [''], resources: ['configmaps'], resourceNames: ['issue-session'], verbs: ['get'] },
    { apiGroups: [''], resources: ['configmaps'], verbs: ['create'] },
    { apiGroups: ['agents.x-k8s.io'], resources: ['sandboxes'], verbs: ['create'] },
  ]),
  ...allow('issue-comment', { kind: 'User', apiGroup: rbac, name: issueComment }, [{ apiGroups: [group], resources: [issueComments], verbs: ['create'] }]),
  { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { name: issueSession }, automountServiceAccountToken: false },
  ...allow(issueSession, { kind: 'ServiceAccount', namespace: 'default', name: issueSession }, [{ apiGroups: [group], resources: [issueComments], verbs: ['list', 'watch'] }]),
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
  const sessionValues = { authorizedKey: publicKey(), githubApp: true, coAuthor: await coAuthor(), owner: owner.login }
  console.log(`Having ${host} start sessions for the issues that ${owner.login} labels, and nobody else`)
  if (!asRoot(configureApi(authentication(host, owner.id, repositories.map(({ id }) => id))))) {
    fail(`${host} takes no issues: its Kubernetes API did not take the new configuration, and has the one from before again`)
  }
  await withCluster(host, async (cluster) => {
    const install = (release: string, chart: string, namespace: string, values: object) =>
      cluster.run('helm', ['upgrade', '--install', release, `${charts}/${chart}`, '--namespace', namespace, '--wait', '--timeout', '5m', '-f', '-'], JSON.stringify(values))
    const session = sessionTemplate(cluster, sessionValues, github, api)
    const template = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'issue-session' }, data: { 'session.json': JSON.stringify(session) } }
    const namespaces = [controllerNamespace, runnerNamespace].map((name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } }))
    cluster.run('kubectl', ['apply', '--server-side', '--force-conflicts', '--field-manager=agentbox', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [...namespaces, runnerNetwork(cluster), ...admission(session), commentDefinition, ...commentAdmission, ...permissions, template] }))
    if (!asRoot(copyAppKey)) fail(`${host} takes no issues: its runner did not get the key of its GitHub App`)
    install('arc', `gha-runner-scale-set-controller@${controllerChart}`, controllerNamespace, controllerValues)
    install(host, `gha-runner-scale-set@${scaleSetChart}`, runnerNamespace, scaleSetValues(host, owner.login, organization))
    const listening = ['wait', `autoscalingrunnerset/${host}`, '--namespace', runnerNamespace, '--for=jsonpath={.status.phase}=Running', '--timeout=3m']
    if (cluster.attempt('kubectl', listening).status !== 0) {
      fail(`${host} is not yet a runner of ${organization} after 3 minutes: check that its GitHub App has the organization permission "Self-hosted runners: read and write"`)
    }
  })
  console.log(`${host} now takes issues from ${organization}`)
}
