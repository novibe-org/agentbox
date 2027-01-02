// Stands in for GitHub: git over HTTPS and the REST API, as github.com and api.github.com, for the
// GitHub App "acme-agent", installed on acme/app and acme/workspace but not on acme/billing, and for
// the developer "dev-42", who can reach every repo. Like a GitHub Enterprise Server it also answers under
// /api/v3, and registers the self-hosted runners of "acme" as GitHub's runner controller asks it to. The scenarios block on their commands, so it runs
// in a process of its own.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createPublicKey, createSign, createVerify, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const app = { id: '4242', slug: 'acme-agent', installation: 77, bot: 9001 }
export const developer = { login: 'dev-42', id: 42, token: 'gho_agentboxTestDeveloper' }
export const colleague = { login: 'dev-24', id: 24, token: 'gho_agentboxTestColleague' }
const repos = ['acme/app', 'acme/billing', 'acme/workspace']
const installedOn = ['acme/app', 'acme/workspace']
export const repositoryId = (repo) => 501 + repos.indexOf(repo)
const apiPort = 8480
const issuer = 'token.actions.githubusercontent.com'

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
  // GitHub signs each job's identity with a key of its own.
  const signing = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
  writeFileSync(join(dir, 'signing.key'), signing, { mode: 0o600 })
  const names = `subjectAltName=DNS:github.com,DNS:api.github.com,DNS:${issuer}`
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
  const runners = join(dir, 'runners.json')
  const comments = join(dir, 'comments.json')
  const issues = join(dir, 'issues.json')
  return {
    address,
    api: `http://${address}:${apiPort}`,
    certificate: readFileSync(join(dir, 'tls.crt'), 'utf8'),
    privateKey,
    pulls: () => (existsSync(pulls) ? JSON.parse(readFileSync(pulls, 'utf8')) : []),
    issuer,
    // Where a job gets its signed identity, with the claims GitHub would give it.
    identityUrl: (claims) => `http://${address}:${apiPort}/identity?claims=${encodeURIComponent(JSON.stringify(claims))}`,
    comments: () => (existsSync(comments) ? JSON.parse(readFileSync(comments, 'utf8')) : []),
    // An issue of acme/app as GitHub shows it, and when each label was last taken off it.
    issue: (number) => ({ labels: [], assignees: [], unlabelled: {}, ...(existsSync(issues) ? JSON.parse(readFileSync(issues, 'utf8')) : {})[`acme/app/${number}`] }),
    runners: () => (existsSync(runners) ? JSON.parse(readFileSync(runners, 'utf8')) : []),
    branches: (repo) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
    author: (repo, branch) => git(repo, 'log', '-1', '--format=%an <%ae>', branch),
    coAuthors: (repo, branch) => git(repo, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)', branch),
    pusher: (repo, branch) => git(repo, 'log', '-g', '-1', '--format=%gn', branch),
    uninstall: (repo) => writeFileSync(join(dir, 'uninstalled'), repo),
    reset() {
      rmSync(join(dir, 'uninstalled'), { force: true })
      rmSync(pulls, { force: true })
      rmSync(runners, { force: true })
      rmSync(comments, { force: true })
      rmSync(issues, { force: true })
      for (const repo of repos) for (const branch of this.branches(repo)) if (branch !== 'main') git(repo, 'branch', '-q', '-D', branch)
    },
    stop() {
      server.kill()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function serve(dir, address) {
  const tokens = new Map([developer, colleague].map(({ token, login }) => [token, { login, repos }]))
  const publicKey = readFileSync(join(dir, 'app.pub'), 'utf8')

  function isApp(jwt = '') {
    const [header, claims, signature] = jwt.split('.')
    if (!signature || !createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature, 'base64url')) return false
    const { iss, iat, exp } = JSON.parse(Buffer.from(claims, 'base64url'))
    const now = Date.now() / 1000
    return iss === app.id && iat <= now && exp > now && exp - iat <= 660
  }

  const registration = randomBytes(18).toString('hex')
  const unsigned = [{ alg: 'HS256', typ: 'JWT' }, { exp: Math.floor(Date.now() / 1000) + 86400 }].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
  const runnerAdmin = [...unsigned, randomBytes(32).toString('base64url')].join('.')
  const runnersFile = join(dir, 'runners.json')

  // The Actions service, which GitHub's runner controller registers a host's runners with.
  function actions(route, searchParams, body, credential, answer) {
    if (credential !== runnerAdmin) return answer(401, { message: 'Bad credentials' })
    const all = existsSync(runnersFile) ? JSON.parse(readFileSync(runnersFile, 'utf8')) : []
    const [, method, id, rest = ''] = route.match(/^(\w+) \/_apis\/runtime\/runnerscalesets(?:\/(\d+)(\/.*)?)?$/) ?? []
    const set = all.find((one) => one.id === Number(id))
    if (method === 'GET' && !id) {
      const value = all.filter(({ name }) => name === searchParams.get('name'))
      return answer(200, { count: value.length, value })
    }
    if (method === 'POST' && !id) {
      const made = { ...JSON.parse(body), id: all.length + 1, runnerGroupName: 'Default', organization: 'acme' }
      writeFileSync(runnersFile, JSON.stringify([...all, made]))
      return answer(200, made)
    }
    if (method && !set) return answer(404, { message: 'No such runner scale set' })
    if (method === 'GET' && !rest) return answer(200, set)
    if (method === 'DELETE' && !rest) {
      writeFileSync(runnersFile, JSON.stringify(all.filter((one) => one !== set)))
      return answer(204)
    }
    const statistics = { totalAvailableJobs: 0, totalAcquiredJobs: 0, totalAssignedJobs: 0, totalRunningJobs: 0, totalRegisteredRunners: 0, totalBusyRunners: 0, totalIdleRunners: 0 }
    const session = { sessionId: randomUUID(), ownerName: set?.name, runnerScaleSet: set, messageQueueUrl: `http://${address}:${apiPort}/_apis/messages`, messageQueueAccessToken: runnerAdmin, statistics }
    if (method === 'DELETE' && rest.startsWith('/sessions')) return answer(204)
    if (rest.startsWith('/sessions')) return answer(200, session)
    // A long poll without a job.
    if (route === 'GET /_apis/messages') return setTimeout(answer, 20_000, 202)
    answer(404, { message: 'Not Found' })
  }

  const signingKey = readFileSync(join(dir, 'signing.key'), 'utf8')
  function identity(claims, audience) {
    const now = Math.floor(Date.now() / 1000)
    const parts = [{ alg: 'RS256', typ: 'JWT', kid: 'actions' }, { iss: `https://${issuer}`, aud: audience, iat: now, nbf: now - 5, exp: now + 300, ...claims }]
    const unsignedIdentity = parts.map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')
    return `${unsignedIdentity}.${createSign('RSA-SHA256').update(unsignedIdentity).sign(signingKey, 'base64url')}`
  }

  function openIdConnect({ url }, answer) {
    if (url === '/.well-known/openid-configuration') return answer(200, { issuer: `https://${issuer}`, jwks_uri: `https://${issuer}/.well-known/jwks`, response_types_supported: ['id_token'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'] })
    answer(200, { keys: [{ ...createPublicKey(signingKey).export({ format: 'jwk' }), kid: 'actions', use: 'sig', alg: 'RS256' }] })
  }

  function api(request, body, answer) {
    const { pathname: path, searchParams } = new URL(request.url, 'https://api.github.com')
    const pathname = path.replace(/^\/api\/v3/, '')
    const credential = request.headers.authorization?.replace(/^(token|bearer|remoteauth) /i, '')
    const user = tokens.get(credential)
    const route = `${request.method} ${decodeURIComponent(pathname)}`
    if (route === `GET /users/${app.slug}[bot]`) return answer(200, { login: `${app.slug}[bot]`, id: app.bot })
    if (route === `GET /users/${developer.login}`) return answer(200, { login: developer.login, id: developer.id })
    if (route === 'GET /identity') return answer(200, { value: identity(JSON.parse(searchParams.get('claims')), searchParams.get('audience')) })
    if (pathname.startsWith('/_apis/')) return actions(route.replace(/\/$/, ''), searchParams, body, credential, answer)
    if (route === 'POST /actions/runner-registration' && credential === registration) return answer(200, { url: `http://${address}:${apiPort}/`, token: runnerAdmin })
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
    if (route === 'POST /orgs/acme/actions/runners/registration-token' && user.login === `${app.slug}[bot]`) {
      return answer(201, { token: registration, expires_at: new Date(Date.now() + 3600e3).toISOString() })
    }
    if (route === 'DELETE /installation/token') {
      tokens.delete(credential)
      return answer(204)
    }
    if (route === 'GET /installation/repositories') {
      const uninstalled = existsSync(join(dir, 'uninstalled')) ? readFileSync(join(dir, 'uninstalled'), 'utf8') : ''
      const installed = user.repos.filter((repo) => repo !== uninstalled)
      const page = searchParams.get('page') === '1' ? installed : []
      return answer(200, { total_count: installed.length, repositories: page.map((full_name) => ({ id: repositoryId(full_name), full_name, owner: { login: 'acme' } })) })
    }
    const asGitHubShows = ({ id, body: text, login, at }) => ({ id, body: text, user: { login }, created_at: new Date(at).toISOString().replace(/\.\d+/, '') })
    const [, listed, listedIssue] = route.match(/^GET \/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/) ?? []
    if (listed && user.repos.includes(listed)) {
      const file = join(dir, 'comments.json')
      const comments = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
      return answer(200, comments.filter((one) => one.repo === listed && one.issue === Number(listedIssue)).map(asGitHubShows))
    }
    const [, commented, issue] = route.match(/^POST \/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/) ?? []
    if (commented && user.repos.includes(commented)) {
      const file = join(dir, 'comments.json')
      const comments = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
      const comment = { id: 3_000_000_001 + comments.length, repo: commented, issue: Number(issue), body: JSON.parse(body).body, login: user.login, at: Date.now() }
      writeFileSync(file, JSON.stringify([...comments, comment]))
      return answer(201, asGitHubShows(comment))
    }
    const [, change, changed, number, kind, name] = route.match(/^(POST|DELETE) \/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/(labels|assignees)(?:\/(.+))?$/) ?? []
    if (changed && user.repos.includes(changed)) {
      const file = join(dir, 'issues.json')
      const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
      const one = (all[`${changed}/${number}`] ??= { labels: [], assignees: [], unlabelled: {} })
      if (change === 'POST') {
        const added = JSON.parse(body)
        one[kind] = [...new Set([...one[kind], ...(added[kind] ?? added)])]
      } else if (!one[kind].includes(name)) return answer(404, { message: 'Label does not exist' })
      else {
        one[kind] = one[kind].filter((other) => other !== name)
        one.unlabelled[name] = Date.now()
      }
      writeFileSync(file, JSON.stringify(all))
      return answer(200, kind === 'labels' ? one.labels.map((label) => ({ name: label })) : {})
    }
    const repo = route.match(/^POST \/repos\/([^/]+\/[^/]+)\/pulls$/)?.[1]
    if (repo && user.repos.includes(repo)) {
      const file = join(dir, 'pulls.json')
      const pulls = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
      const pull = { number: pulls.length + 1, repo, head: JSON.parse(body).head, user: { login: user.login } }
      writeFileSync(file, JSON.stringify([...pulls, pull]))
      return answer(201, pull)
    }
    answer(404, { message: 'Not Found' })
  }

  function git(request, body, response) {
    const url = new URL(request.url, 'https://github.com')
    const repo = url.pathname.match(/^\/([^/]+\/[^/]+?)(\.git)?\//)?.[1]
    const [, password] = Buffer.from(request.headers.authorization?.replace(/^basic /i, '') ?? '', 'base64').toString().split(':')
    // As a GitHub Enterprise Server, it lets anyone read acme/app.
    const reads = request.headers.host !== 'github.com' && repo === 'acme/app' && (url.pathname.endsWith('/git-upload-pack') || url.search === '?service=git-upload-pack')
    const user = tokens.get(password) ?? (reads ? { login: '', repos: ['acme/app'] } : undefined)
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
      if (request.headers.host === 'github.com' || /^\/acme\/[^/]+\.git\//.test(request.url)) return git(request, body, response)
      const answer = (status, value) =>
        response.writeHead(status, { 'content-type': 'application/json', 'x-oauth-scopes': 'repo, read:org' }).end(JSON.stringify(value))
      if (request.headers.host === issuer) return openIdConnect(request, answer)
      api(request, body, answer)
    })
  }
  createHttpServer(handle).listen(apiPort)
  createHttpsServer({ key: readFileSync(join(dir, 'tls.key')), cert: readFileSync(join(dir, 'tls.crt')) }, handle).listen(443, address)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) serve(process.argv[2], process.argv[3])
