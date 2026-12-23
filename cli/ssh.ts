import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasGitHubApp } from './github.ts'
import { home, hosts, sessions } from './paths.ts'

const onPath = Bun.which('agentbox')
const agentbox = onPath && realpathSync(onPath) === realpathSync(process.execPath) ? onPath : process.execPath

const sessionsBlock = `Host *.agentbox
  User node
  ProxyCommand "${agentbox}" proxy %h
  ForwardAgent yes
  StrictHostKeyChecking no
  UserKnownHostsFile /dev/null
  LogLevel error
`

// OpenSSH takes the first value it finds, so these come before the block for every session.
function withoutAgent(): string {
  const ids = existsSync(sessions) ? readdirSync(sessions).filter((id) => hasGitHubApp(readFileSync(join(sessions, id), 'utf8').trim())) : []
  return ids.length ? `Host ${ids.map((id) => `${id}.agentbox`).join(' ')}\n  ForwardAgent no\n\n` : ''
}

export function writeSshConfig(): void {
  const dir = join(home, '.ssh')
  mkdirSync(join(dir, 'cm'), { recursive: true, mode: 0o700 })
  const entries = existsSync(hosts)
    ? readdirSync(hosts)
        .sort()
        .map((name) => join(hosts, name, 'ssh_config'))
        .filter((file) => existsSync(file))
        .map((file) => readFileSync(file, 'utf8'))
    : []
  writeFileSync(join(dir, 'agentbox.conf'), [...entries, withoutAgent(), sessionsBlock].join(''))
  const config = join(dir, 'config')
  const rest = existsSync(config) ? readFileSync(config, 'utf8') : ''
  if (!rest.split('\n').includes('Include agentbox.conf')) {
    writeFileSync(config, `Include agentbox.conf\n\n${rest}`)
  }
}
