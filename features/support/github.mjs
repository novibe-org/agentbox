// Stands in for GitHub: git over HTTPS and the REST API, as github.com and api.github.com, for the
// GitHub App "acme-agent", installed on acme/app and acme/workspace but not on acme/billing, and for
// the developer "dev-42", who can reach every repo, and for a workflow run on acme/app. The scenarios block on their commands, so it runs
// in a process of its own.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createVerify, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const app = { id: '4242', slug: 'acme-agent', installation: 77, bot: 9001 }
export const developer = { login: 'dev-42', id: 42, token: 'gho_agentboxTestDeveloper' }
export const run = { login: 'github-actions[bot]', token: 'ghs_agentboxTestRun' }
const repos = ['acme/app', 'acme/billing', 'acme/workspace']
const installedOn = ['acme/app', 'acme/workspace']
const apiPort = 8480

export function startGitHub(address, trees) {
  const dir = mkdtempSync(join(tmpdir(), 'agentbox-github-'))
  for (const repo of repos) {
    execFileSync('git', ['clone', '-q', '--bare', join(trees, repo), join(dir, `${repo}.git`)])
    execFileSync('git', ['-C', join(dir, `${repo}.git`), 'config', 'http.receivepack', 'true'])
    execFileSync('git', ['-C', join(dir, `${repo}.git`), 'config', 'core.logAllRefUpdates', 'true'])
  }
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  })
  writeFileSync(join(dir, 'app.pub'), publicKey)
  const names = 'subjectAltName=DNS:github.com,DNS:api.github.com'
  const files = ['-keyout', join(dir, 'tls.key'), '-out', join(dir, 'tls.crt')]
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=github.com', '-addext', names, ...files], { stdio: 'ignore' })
  if (process.getuid() !== 0 && Number(readFileSync('/proc/sys/net/ipv4/ip_unprivileged_port_start', 'utf8')) > 443) {
    execFileSync('sudo', ['sysctl', '-qw', 'net.ipv4.ip_unprivileged_port_start=443'])
  }
  // The runner sometimes has a listener on this port already.
  const taken = spawnSync('sudo', ['ss', '-Htlnp', 'sport = :443'], { encoding: 'utf8' }).stdout
  if (taken) console.error(`Port 443 is also used by:\n${taken}`)
  const server = spawn(process.execPath, [fileURLToPath(import.meta.url), dir, address], { stdio: ['ignore', 'inherit', 'inherit'] })
  execFileSync('curl', ['-s', '--retry', '20', '--retry-delay', '1', '--retry-connrefused', '-o', '/dev/null', `http://127.0.0.1:${apiPort}/`])

  const git = (repo, ...args) => execFileSync('git', ['-C', join(dir, `${repo}.git`), ...args], { encoding: 'utf8' }).trim()
  const pulls = join(dir, 'pulls.json')
  const comments = join(dir, 'comments.json')
  return {
    address,
    api: `http://${address}:${apiPort}`,
    certificate: readFileSync(join(dir, 'tls.crt'), 'utf8'),
    privateKey,
    pulls: () => (existsSync(pulls) ? JSON.parse(readFileSync(pulls, 'utf8')) : []),
    comments: () => (existsSync(comments) ? JSON.parse(readFileSync(comments, 'utf8')) : []),
    remote: (repo) => join(dir, `${repo}.git`),
    changes: (repo, branch) => git(repo, 'diff', '--name-only', `main...${branch}`).split('\n'),
    branches: (repo) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
    author: (repo, branch) => git(repo, 'log', '-1', '--format=%an <%ae>', branch),
    coAuthors: (repo, branch) => git(repo, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)', branch),
    pusher: (repo, branch) => git(repo, 'log', '-g', '-1', '--format=%gn', branch),
    reset() {
      rmSync(pulls, { force: true })
      rmSync(comments, { force: true })
      for (const repo of repos) for (const branch of this.branches(repo)) if (branch !== 'main') git(repo, 'branch', '-q', '-D', branch)
    },
    stop() {
      server.kill()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function serve(dir, address) {
  const tokens = new Map([
    [developer.token, { login: developer.login, repos }],
    [run.token, { login: run.login, repos: ['acme/app'] }],
  ])
  const publicKey = readFileSync(join(dir, 'app.pub'), 'utf8')

  function isApp(jwt = '') {
    const [header, claims, signature] = jwt.split('.')
    if (!signature || !createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature, 'base64url')) return false
    const { iss, iat, exp } = JSON.parse(Buffer.from(claims, 'base64url'))
    const now = Date.now() / 1000
    return iss === app.id && iat <= now && exp > now && exp - iat <= 660
  }

  function api(request, body, answer) {
    const { pathname, searchParams } = new URL(request.url, 'https://api.github.com')
    const credential = request.headers.authorization?.replace(/^(token|bearer) /i, '')
    const user = tokens.get(credential)
    const route = `${request.method} ${decodeURIComponent(pathname)}`
    if (route === `GET /users/${app.slug}[bot]`) return answer(200, { login: `${app.slug}[bot]`, id: app.bot })
    if (route === `GET /users/${developer.login}`) return answer(200, { login: developer.login, id: developer.id })
    if (pathname.startsWith('/users/')) return answer(404, { message: 'Not Found' })
    if (pathname.startsWith('/app')) {
      if (!isApp(credential)) return answer(401, { message: 'A JSON web token could not be decoded' })
      if (route === 'GET /app') return answer(200, { slug: app.slug })
      if (route === 'GET /app/installations') return answer(200, [{ id: app.installation, account: { login: 'acme' } }])
      if (route === `POST /app/installations/${app.installation}/access_tokens`) {
        const token = `ghs_${randomBytes(18).toString('hex')}`
        tokens.set(token, { login: `${app.slug}[bot]`, repos: installedOn })
        return answer(201, { token, expires_at: new Date(Date.now() + 3600e3).toISOString() })
      }
    }
    if (!user) return answer(401, { message: 'Bad credentials' })
    if (route === 'GET /') return answer(200, {})
    if (route === 'POST /graphql') return answer(200, { data: { viewer: { login: user.login } } })
    if (route === 'DELETE /installation/token') {
      tokens.delete(credential)
      return answer(204)
    }
    if (route === 'GET /installation/repositories') {
      const page = searchParams.get('page') === '1' ? user.repos : []
      return answer(200, { total_count: user.repos.length, repositories: page.map((full_name) => ({ full_name, owner: { login: 'acme' } })) })
    }
    const repo = route.match(/^POST \/repos\/([^/]+\/[^/]+)\/pulls$/)?.[1]
    if (repo && user.repos.includes(repo)) {
      const file = join(dir, 'pulls.json')
      const pulls = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
      const { head, base, draft, body: text } = JSON.parse(body)
      const pull = { number: pulls.length + 1, repo, head, base, draft, body: text, user: { login: user.login } }
      writeFileSync(file, JSON.stringify([...pulls, pull]))
      return answer(201, pull)
    }
    const [, commented, issue] = route.match(/^POST \/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/) ?? []
    if (commented && user.repos.includes(commented)) {
      const file = join(dir, 'comments.json')
      const comments = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
      const comment = { issue: `${commented}#${issue}`, body: JSON.parse(body).body, at: Date.now() }
      writeFileSync(file, JSON.stringify([...comments, comment]))
      return answer(201, comment)
    }
    answer(404, { message: 'Not Found' })
  }

  function git(request, body, response) {
    const url = new URL(request.url, 'https://github.com')
    const repo = url.pathname.match(/^\/([^/]+\/[^/]+?)(\.git)?\//)?.[1]
    const [, password] = Buffer.from(request.headers.authorization?.replace(/^basic /i, '') ?? '', 'base64').toString().split(':')
    const user = tokens.get(password)
    if (!user) return response.writeHead(401, { 'www-authenticate': 'Basic realm="GitHub"' }).end()
    if (!user.repos.includes(repo)) return response.writeHead(404).end('Repository not found.')
    const backend = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: dir,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname.replace(/^\/[^/]+\/[^/]+/, `/${repo}.git`),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        CONTENT_LENGTH: String(body.length),
        HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: request.headers['git-protocol'] ?? '',
        REMOTE_USER: user.login,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const out = []
    backend.stdout.on('data', (chunk) => out.push(chunk))
    backend.on('close', () => {
      const all = Buffer.concat(out)
      const end = all.indexOf('\r\n\r\n')
      const headers = Object.fromEntries(all.subarray(0, end).toString().split('\r\n').map((line) => line.split(/: (.*)/).slice(0, 2)))
      response.writeHead(Number.parseInt(headers.Status ?? '200', 10), headers).end(all.subarray(end + 4))
    })
    backend.stdin.end(body)
  }

  const handle = (request, response) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      if (request.headers.host === 'github.com') return git(request, body, response)
      api(request, body, (status, value) =>
        response.writeHead(status, { 'content-type': 'application/json', 'x-oauth-scopes': 'repo, read:org' }).end(JSON.stringify(value)),
      )
    })
  }
  createHttpServer(handle).listen(apiPort)
  createHttpsServer({ key: readFileSync(join(dir, 'tls.key')), cert: readFileSync(join(dir, 'tls.crt')) }, handle).listen(443, address)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) serve(process.argv[2], process.argv[3])
