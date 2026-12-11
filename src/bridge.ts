import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dsdUsers, type UsersCtl } from './usersctl.ts'

const USER_RE = /^[A-Za-z0-9_-]+$/
const COOKIE = 'cloud_dsh'
const COOKIE_MAX_AGE = 4 * 60 * 60

export type BridgeOptions = {
  playSiteUrl: string
  dsdUrl: string
  publicOrigin: string
  bridgeToken: string
  secretsFile: string
  host?: string
  port?: number
  users?: UsersCtl
}

type Secrets = Record<string, string>

export function startBridge(options: BridgeOptions): Promise<{ url: string, close: () => Promise<void> }> {
  const users = options.users || dsdUsers()
  const server = http.createServer((req, res) => {
    handle(req, res, options, users).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, 502, { ok: false, error: message })
    })
  })
  const host = options.host || '127.0.0.1'
  const port = options.port ?? 0
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const address = server.address()
      const bound = address && typeof address === 'object' ? address.port : port
      resolve({
        url: `http://${host}:${bound}`,
        close: () => new Promise((done, reject) => server.close((error) => error ? reject(error) : done())),
      })
    })
  })
}

async function handle(req: IncomingMessage, res: ServerResponse, options: BridgeOptions, users: UsersCtl): Promise<void> {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname.startsWith('/bridge/')) {
    await handleService(req, res, url, options, users)
    return
  }
  const token = readCookie(req, COOKIE)
  if (token && await dsdAccepts(options.dsdUrl, token)) {
    await proxy(req, res, options.dsdUrl, token)
    return
  }
  const play = readCookie(req, 'play_site_token')
  if (!play) {
    loginRequired(req, res, options.publicOrigin)
    return
  }
  const me = await playSiteMe(options.playSiteUrl, play)
  if (!me) {
    loginRequired(req, res, options.publicOrigin)
    return
  }
  const dsdUser = me.dsdUser || ''
  const name = dsdUser || me.id
  if (!USER_RE.test(name)) {
    sendJson(res, 502, { ok: false, error: '用户名不能建 DSD 账号' })
    return
  }
  if (!dsdUser) {
    const password = loadSecret(options.secretsFile, name) || newPassword()
    saveSecret(options.secretsFile, name, password)
    await users.add(name, password)
    const bound = await playSiteBind(options.playSiteUrl, play, name)
    if (!bound) {
      sendJson(res, 502, { ok: false, error: '主站没有记下绑定' })
      return
    }
  }
  const password = loadSecret(options.secretsFile, name)
  if (!password) {
    sendJson(res, 502, { ok: false, error: '向 DSD 换会话失败' })
    return
  }
  const session = await dsdLogin(options.dsdUrl, name, password)
  if (!session) {
    sendJson(res, 502, { ok: false, error: '向 DSD 换会话失败' })
    return
  }
  res.setHeader('Set-Cookie', sessionCookie(session))
  await proxy(req, res, options.dsdUrl, session)
}

async function handleService(req: IncomingMessage, res: ServerResponse, url: URL, options: BridgeOptions, users: UsersCtl): Promise<void> {
  const header = req.headers.authorization || ''
  if (header !== `Bearer ${options.bridgeToken}`) {
    sendJson(res, 403, { ok: false, error: 'forbidden' })
    return
  }
  const match = /^\/bridge\/users\/([^/]+)$/.exec(url.pathname)
  if (req.method === 'DELETE' && match) {
    const name = decodeURIComponent(match[1])
    if (!USER_RE.test(name)) {
      sendJson(res, 400, { ok: false, error: '用户名无效' })
      return
    }
    await users.del(name)
    dropSecret(options.secretsFile, name)
    sendJson(res, 200, { ok: true })
    return
  }
  const body = await readJson(req)
  if (req.method === 'POST' && url.pathname === '/bridge/users') {
    const name = String(body.username || '')
    if (!USER_RE.test(name)) {
      sendJson(res, 400, { ok: false, error: '用户名无效' })
      return
    }
    const password = newPassword()
    saveSecret(options.secretsFile, name, password)
    await users.add(name, password)
    sendJson(res, 200, { ok: true, username: name })
    return
  }
  if (req.method === 'POST' && url.pathname === '/bridge/logout') {
    const name = String(body.username || '')
    if (!USER_RE.test(name)) {
      sendJson(res, 400, { ok: false, error: '用户名无效' })
      return
    }
    const password = newPassword()
    saveSecret(options.secretsFile, name, password)
    await users.passwd(name, password)
    sendJson(res, 200, { ok: true })
    return
  }
  if (req.method === 'POST' && url.pathname === '/bridge/config') {
    const name = String(body.username || '')
    const dskey = String(body.dskey || '')
    if (!USER_RE.test(name) || !dskey) {
      sendJson(res, 400, { ok: false, error: '配置无效' })
      return
    }
    await users.setKey(name, dskey)
    sendJson(res, 200, { ok: true })
    return
  }
  sendJson(res, 404, { ok: false, error: 'not found' })
}

function loginRequired(req: IncomingMessage, res: ServerResponse, playSiteOrigin: string): void {
  const login = `${playSiteOrigin}/login?from=cloud-dsh&redirect=${encodeURIComponent(currentAddress(req))}`
  const accept = String(req.headers.accept || '')
  if (accept.includes('text/html') || accept.includes('*/*') || accept === '') {
    res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(`<!doctype html><meta charset="utf-8"><title>cloud-dsh</title>
<body><script>
const tip = document.createElement('div');
tip.textContent = '请登录';
tip.setAttribute('role', 'status');
document.body.appendChild(tip);
setTimeout(function () { window.open(${JSON.stringify(login)}, '_self'); }, 1200);
</script>`)
    return
  }
  sendJson(res, 401, { ok: false, error: '请登录', login })
}

function currentAddress(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-proto']
  const proto = String(Array.isArray(forwarded) ? forwarded[0] : forwarded || 'http').split(',')[0].trim() || 'http'
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1'
  const host = String(Array.isArray(hostHeader) ? hostHeader[0] : hostHeader).split(',')[0].trim()
  return `${proto}://${host}${req.url || '/'}`
}

function sessionCookie(token: string): string {
  return `${COOKIE}=${encodeURIComponent(token)}; Max-Age=${COOKIE_MAX_AGE}; Path=/; HttpOnly; SameSite=Lax`
}

async function dsdAccepts(dsdUrl: string, token: string): Promise<boolean> {
  const response = await fetch(`${dsdUrl}/__gw/status`, { headers: { cookie: `dsh_session=${token}` } })
  return response.status === 200
}

async function dsdLogin(dsdUrl: string, username: string, password: string): Promise<string | null> {
  const page = await fetch(`${dsdUrl}/login`, { redirect: 'manual' })
  const csrf = cookieFrom(page.headers.getSetCookie?.() || [], 'dsh_csrf')
  if (!csrf) return null
  const body = new URLSearchParams({ username, password, csrf })
  const posted = await fetch(`${dsdUrl}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `dsh_csrf=${csrf}`,
    },
    body,
  })
  return cookieFrom(posted.headers.getSetCookie?.() || [], 'dsh_session')
}

type Me = { id: string, dsdUser: string }

async function playSiteMe(playSiteUrl: string, token: string): Promise<Me | null> {
  const response = await fetch(`${playSiteUrl}/api/auth/me`, {
    headers: { cookie: `play_site_token=${token}` },
  })
  if (response.status === 401) return null
  if (!response.ok) throw new Error('主站鉴权接口失败')
  const data = await response.json() as { user?: { id?: string, dsdUser?: string } }
  const id = data.user?.id || ''
  if (!id) return null
  return { id, dsdUser: data.user?.dsdUser || '' }
}

async function playSiteBind(playSiteUrl: string, token: string, dsdUser: string): Promise<boolean> {
  const response = await fetch(`${playSiteUrl}/api/auth/dsd-bind`, {
    method: 'POST',
    headers: {
      cookie: `play_site_token=${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ dsdUser }),
  })
  return response.ok
}

async function proxy(req: IncomingMessage, res: ServerResponse, dsdUrl: string, token: string): Promise<void> {
  const target = new URL(req.url || '/', dsdUrl)
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined || key === 'host' || key === 'cookie' || key === 'connection') continue
    headers.set(key, Array.isArray(value) ? value.join(', ') : value)
  }
  headers.set('cookie', `dsh_session=${token}`)
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.from(await readRaw(req))
  const response = await fetch(target, { method: req.method, headers, body, redirect: 'manual' })
  const out: Record<string, string | number | string[]> = {}
  response.headers.forEach((value, key) => {
    if (key === 'set-cookie' || key === 'content-encoding' || key === 'transfer-encoding') return
    out[key] = value
  })
  const setCookie = res.getHeader('Set-Cookie')
  if (setCookie) out['set-cookie'] = setCookie as string
  res.writeHead(response.status, out)
  const bytes = Buffer.from(await response.arrayBuffer())
  res.end(bytes)
}

function cookieFrom(list: string[], name: string): string | null {
  for (const item of list) {
    const part = item.split(';', 1)[0]
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return null
}

function readCookie(req: IncomingMessage, name: string): string {
  const header = req.headers.cookie || ''
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return ''
}

function newPassword(): string {
  return crypto.randomBytes(24).toString('base64url')
}

function loadSecrets(file: string): Secrets {
  if (!fs.existsSync(file)) return {}
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Secrets
}

function loadSecret(file: string, user: string): string {
  return loadSecrets(file)[user] || ''
}

function saveSecret(file: string, user: string, password: string): void {
  const all = loadSecrets(file)
  all[user] = password
  fs.mkdirSync(pathDir(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(all), 'utf8')
}

function dropSecret(file: string, user: string): void {
  const all = loadSecrets(file)
  delete all[user]
  if (fs.existsSync(pathDir(file))) fs.writeFileSync(file, JSON.stringify(all), 'utf8')
}

function pathDir(file: string): string {
  const index = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
  return index < 0 ? '.' : file.slice(0, index)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

function readRaw(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRaw(req)
  if (raw.length === 0) return {}
  return JSON.parse(raw.toString('utf8')) as Record<string, unknown>
}

if (process.argv[1] && process.argv[1].endsWith('bridge.ts')) {
  const bridge = await startBridge({
    playSiteUrl: process.env.CLOUD_DSH_PLAY_SITE_URL || 'http://127.0.0.1:3000',
    dsdUrl: process.env.CLOUD_DSH_DSD_URL || 'http://127.0.0.1:3100',
    publicOrigin: process.env.CLOUD_DSH_PLAY_SITE_ORIGIN || 'http://xx.yy.com',
    bridgeToken: process.env.CLOUD_DSH_BRIDGE_TOKEN || '',
    secretsFile: process.env.CLOUD_DSH_SECRETS || 'bridge-secrets.json',
    host: process.env.CLOUD_DSH_HOST || '127.0.0.1',
    port: process.env.CLOUD_DSH_PORT ? Number(process.env.CLOUD_DSH_PORT) : 0,
  })
  process.stdout.write(`${bridge.url}\n`)
}
