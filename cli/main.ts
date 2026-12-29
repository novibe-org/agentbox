import { Command, Option } from 'commander'
import { version } from '../package.json'
import { createHost, providers, updateHost } from './host.ts'
import { Exit } from '../lib/process.ts'
import { listSessions, newSession, openExisting, proxy, removeSession } from './session.ts'

const program = new Command('agentbox')
  .description('One container per coding-agent session, on a host of your own.')
  .version(version)
  .addHelpText(
    'after',
    `
Environment:
  AGENTBOX_MACHINE  SSH host for sessions created without --host
  AGENTBOX_REPO     workspace repo to create sessions from
  AGENTBOX_PUBKEY   key to authorize in new sessions (default: ~/.ssh/id_ed25519.pub)
  AGENTBOX_MULTIPLEXER
                    none to open sessions in a plain shell instead of tmux
  HCLOUD_TOKEN      API token of the Hetzner project that hosts are created in
  TAILSCALE_OAUTH_CLIENT_ID, TAILSCALE_OAUTH_CLIENT_SECRET
                    OAuth client of the tailnet that --tailnet hosts join
  CLAUDE_CODE_OAUTH_TOKEN
                    token from claude setup-token that host create and host update give the host,
                    for Claude Code in every session on it
  GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY
                    GitHub App that host create gives the host: its sessions reach GitHub as the app`,
  )

program
  .command('new')
  .description('create a session and open it')
  .argument('<id>', 'session id: lowercase letters, digits and hyphens')
  .argument('[repo]', "workspace repo: a git URL or GitHub owner/name (default: AGENTBOX_REPO, then this directory's origin)")
  .option('--host <name>', 'host to create the session on (default: AGENTBOX_MACHINE)')
  .action((id: string, repo: string | undefined, options: { host?: string }) => newSession(id, repo, options.host))

program
  .command('open')
  .description('open a session, in its tmux when there is a terminal')
  .argument('<id>')
  .action(openExisting)

program.command('ls').description('list sessions').action(listSessions)

program
  .command('rm')
  .description('delete a session (refuses if work is not pushed)')
  .argument('<id>')
  .action(removeSession)

const host = program.command('host').description('manage the hosts that run sessions')

host
  .command('update')
  .description('check that a host runs sessions of this agentbox, give it CLAUDE_CODE_OAUTH_TOKEN when set, with --runner have it take issues, and with --tailnet put it on your tailnet')
  .argument('<name>')
  .option('--tailnet', 'put the host on your tailnet and close it to the internet; its sessions keep running')
  .option('--runner', 'have the host take the issues you label, as a self-hosted runner of the organization its GitHub App is installed on')
  .action((name: string, options: { tailnet?: boolean; runner?: boolean }) => updateHost(name, options))

host
  .command('create')
  .description('create a host for sessions')
  .argument('<name>', 'host name: lowercase letters, digits and hyphens')
  .addOption(new Option('--provider <provider>', 'where to create it').choices(providers).makeOptionMandatory())
  .option('--tailnet', 'put the host on your tailnet, closed to the internet')
  .action((name: string, options: { provider: string; tailnet?: boolean }) => createHost(name, options.provider, options.tailnet ?? false))

program.command('proxy', { hidden: true }).argument('<host>').action(proxy)

try {
  await program.parseAsync()
} catch (error) {
  if (!(error instanceof Exit)) throw error
  if (error.message) console.error(error.message)
  process.exit(error.status)
}
