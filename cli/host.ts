import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { version } from '../package.json'
import { hostName } from '../lib/names.ts'
import { fail, onPath, run, succeeds } from '../lib/process.ts'
import { fetchKubeconfig, withCluster } from './cluster.ts'
import { giveGitHubApp, githubApp } from './github.ts'
import { hosts } from './paths.ts'
import { giveRunner, hasOutdatedSessionTemplate } from './runner.ts'
import { writeSshConfig } from './ssh.ts'

export const providers = ['hetzner']

const hostChecks = 120
const hostCheckMs = 5000

export async function createHost(name: string, _provider: string, tailnet: boolean): Promise<void> {
  hostName(name)
  const d = join(hosts, name)
  if (existsSync(d)) fail(`Host ${name} already exists`)
  if (!process.env.HCLOUD_TOKEN) {
    fail(
      'agentbox needs an API token for a Hetzner project: create one in the Hetzner Console under Security > API tokens, with read and write access, and set HCLOUD_TOKEN',
    )
  }
  if (tailnet) requireTailnetAccess()
  if (!onPath('tofu')) fail('agentbox needs OpenTofu to create hosts: https://opentofu.org/docs/intro/install/')
  const app = await githubApp()

  mkdirSync(d, { recursive: true })
  run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `agentbox-${name}`, '-f', join(d, 'id_ed25519')])
  run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', join(d, 'ssh_host_ed25519_key')])
  const hostKey = readFileSync(join(d, 'ssh_host_ed25519_key.pub'), 'utf8').split(' ').slice(0, 2).join(' ')
  writeFileSync(join(d, 'known_hosts'), `${name} ${hostKey}\n`)
  writeFileSync(join(d, 'main.tf'), rootModule(name, tailnet))
  console.log(`Creating server ${name} on Hetzner`)
  run('tofu', [`-chdir=${d}`, 'init', '-input=false'], { stdout: 'ignore' })
  run('tofu', [`-chdir=${d}`, 'apply', '-input=false', '-auto-approve'], { stdout: 'ignore' })
  const address = await hostAddress(d)
  if (!/^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$|^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(address)) fail(`OpenTofu gave no address for ${name}: ${address}`)
  console.log(`Server ${name} is up at ${address}, setting it up`)
  writeEntry(name, d, address)

  const once = ['-o', 'ConnectTimeout=5', '-o', 'ControlPath=none']
  console.log(`Waiting for ${name} to set up k3s and Sysbox`)
  for (let check = 0; check < hostChecks; check++) {
    if (succeeds('ssh', [...once, name, 'sudo k3s kubectl get runtimeclass sysbox-runc'], { stderr: 'ignore' })) {
      console.log(`Replacing the host key of ${name}`)
      await rotateHostKey(name, d)
      fetchKubeconfig(name)
      await giveClaudeToken(name)
      if (app) await giveGitHubApp(name, app)
      console.log(`Host ${name} is ready: agentbox new <id> <repo> --host ${name}`)
      return
    }
    await sleep(hostCheckMs)
  }
  fail(`Host ${name} was created but is not ready after ${(hostChecks * hostCheckMs) / 60000} minutes: ssh ${name} to look`)
}

// Tailscale's device list can lag behind the joined device, leaving the address null until a refresh.
function writeEntry(name: string, d: string, address: string): void {
  writeFileSync(
    join(d, 'ssh_config'),
    `Host ${name}
  HostName ${address}
  User agentbox
  IdentityFile ${d}/id_ed25519
  IdentitiesOnly yes
  HostKeyAlias ${name}
  UserKnownHostsFile ${d}/known_hosts
  StrictHostKeyChecking yes
  ControlMaster auto
  ControlPath ~/.ssh/cm/%r@%h:%p
  ControlPersist 30m
  ServerAliveInterval 5
  ServerAliveCountMax 2

`,
  )
  writeSshConfig()
}

async function hostAddress(d: string): Promise<string> {
  for (let i = 0; i < 12; i++) {
    const outputs = JSON.parse(run('tofu', [`-chdir=${d}`, 'output', '-json'])) as Record<string, { value: unknown }>
    const address = outputs.address?.value
    if (typeof address === 'string' && address) return address
    await sleep(5000)
    run('tofu', [`-chdir=${d}`, 'apply', '-refresh-only', '-input=false', '-auto-approve'], { stdout: 'ignore' })
  }
  return ''
}

function moduleSource(module: string): string {
  const local = process.env.AGENTBOX_MODULE_SOURCE
  return local ? join(local, module) : `git::https://github.com/novibe-org/agentbox.git//modules/${module}?ref=v${version}`
}

// A host joins the tailnet at its first boot, or, already running, over SSH while its firewall still opens SSH.
function rootModule(name: string, tailnet: boolean, joining = false): string {
  const onTailnet = tailnet && !joining ? '\n  tailnet          = true\n  tailnet_auth_key = module.tailnet.auth_key' : ''
  const join = joining
    ? `
  tailnet_auth_key  = module.tailnet.auth_key
  join_running_host = true
  ssh_private_key   = file("\${path.module}/id_ed25519")
  ssh_host_key      = join(" ", slice(split(" ", trimspace(file("\${path.module}/known_hosts"))), 1, 3))`
    : ''
  const host = `module "host" {
  source         = "${moduleSource('hetzner')}"
  name           = "${name}"
  ssh_public_key = file("\${path.module}/id_ed25519.pub")
  host_key       = file("\${path.module}/ssh_host_ed25519_key")
  host_key_pub   = file("\${path.module}/ssh_host_ed25519_key.pub")${onTailnet}${join}
}

output "ipv4" {
  value = module.host.ipv4
}
`
  if (!tailnet) return `${host}
output "address" {
  value = module.host.ipv4
}
`
  return `${host}
module "tailnet" {
  source    = "${moduleSource('tailscale')}"
  name      = "${name}"
  server_id = module.host.server_id
}

output "address" {
  value = module.tailnet.dns_name
}
`
}

async function giveClaudeToken(name: string): Promise<void> {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()
  if (!token) return
  const secret = {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'claude-token' },
    type: 'Opaque',
    data: { token: Buffer.from(token).toString('base64') },
  }
  await withCluster(name, async (cluster) => {
    cluster.run('kubectl', ['apply', '--server-side', '--force-conflicts', '--field-manager=agentbox', '-f', '-'], JSON.stringify(secret))
  })
  console.log(`${name} has your Claude token`)
}

function requireTailnetAccess(): void {
  if (!(process.env.TAILSCALE_OAUTH_CLIENT_ID && process.env.TAILSCALE_OAUTH_CLIENT_SECRET)) {
    fail(
      'agentbox needs an OAuth client for your tailnet: create one in the Tailscale admin console under Settings > Trust credentials, with write access to auth keys for tag:agentbox, and set TAILSCALE_OAUTH_CLIENT_ID and TAILSCALE_OAUTH_CLIENT_SECRET',
    )
  }
}

// The firewall closes only once the host answers over the tailnet, so the developer is never locked out.
export async function updateHost(name: string, { tailnet = false, runner = false }: { tailnet?: boolean; runner?: boolean }): Promise<void> {
  hostName(name)
  const d = join(hosts, name)
  if (!existsSync(d)) fail(`No host ${name}: agentbox host create ${name} --provider hetzner`)
  if (!existsSync(join(d, 'kubeconfig'))) fail(`${name} is too old to run sessions: it was created by an agentbox before 0.5, so create it again`)
  await giveClaudeToken(name)
  if (runner) await giveRunner(name)
  const templateIsOutdated = await withCluster(name, async (cluster) => hasOutdatedSessionTemplate(cluster))
  if (templateIsOutdated) console.error(`${name} still starts sessions for issues as another agentbox version did: agentbox host update ${name} --runner`)
  if (!tailnet) {
    if (!templateIsOutdated) console.log(`${name} is up to date`)
    return
  }
  requireTailnetAccess()
  if (readFileSync(join(d, 'main.tf'), 'utf8').includes('module "tailnet"')) return console.log(`${name} is on your tailnet`)

  const tofu = (...args: string[]) => run('tofu', [`-chdir=${d}`, ...args], { stdout: 'ignore' })
  const ip = run('tofu', [`-chdir=${d}`, 'output', '-raw', 'ipv4']).trim()
  console.log(`Putting ${name} on your tailnet`)
  writeFileSync(join(d, 'main.tf'), rootModule(name, true, true))
  tofu('init', '-input=false', '-upgrade')
  tofu('apply', '-input=false', '-auto-approve')
  const status = JSON.parse(run('ssh', ['-o', 'ControlPath=none', name, 'sudo tailscale status --json'])) as { Self?: { DNSName?: string } }
  const address = status.Self?.DNSName?.replace(/\.$/, '')
  if (!address) fail(`${name} did not join your tailnet: it has no MagicDNS name`)
  writeEntry(name, d, address)
  if (!succeeds('ssh', ['-o', 'ConnectTimeout=10', '-o', 'ControlPath=none', name, 'true'], { stderr: 'ignore' })) {
    writeEntry(name, d, ip)
    fail(`${name} cannot be reached over your tailnet at ${address}, so it stays open to the internet: check that your tailnet policy lets you reach tag:agentbox on port 22`)
  }
  writeFileSync(join(d, 'main.tf'), rootModule(name, true))
  tofu('apply', '-input=false', '-auto-approve')
  console.log(`${name} is on your tailnet at ${address}, and closed to the internet`)
}

const rotation = `set -euo pipefail
k=/etc/ssh/ssh_host_ed25519_key
rm -f "$k.new" "$k.new.pub"
ssh-keygen -q -t ed25519 -N '' -C '' -f "$k.new"
mv "$k.new" "$k" && mv "$k.new.pub" "$k.pub"
if [ -s /run/sshd.pid ]; then kill -HUP "$(cat /run/sshd.pid)"; else systemctl reload ssh; fi
cut -d' ' -f1,2 "$k.pub"
`

async function rotateHostKey(name: string, d: string): Promise<void> {
  const key = run('ssh', ['-o', 'ControlPath=none', name, 'sudo bash -s'], { input: rotation }).trim()
  if (!/^ssh-ed25519 [A-Za-z0-9+/]+=*$/.test(key)) fail(`Host ${name} gave no new host key: ${key}`)
  // The first host key stays: main.tf reads it on destroy.
  writeFileSync(join(d, 'known_hosts'), `${name} ${key}\n`)
  for (let i = 0; i < 10; i++) {
    if (succeeds('ssh', ['-o', 'ConnectTimeout=5', '-o', 'ControlPath=none', name, 'true'], { stderr: 'ignore' })) return
    await sleep(1000)
  }
  fail(`Host ${name} does not answer with its new host key: ssh ${name} to look`)
}
