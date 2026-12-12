import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sites, startBridge } from '../src/bridge.ts'
import type { UsersCtl } from '../src/usersctl.ts'

type Call = string[]

function listen(handler: http.RequestListener): Promise<{ url: string, close: () => Promise<void> }> {
  const server = http.createServer(handler)
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = address && typeof address === 'object' ? address.port : 0
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done, reject) => server.close((error) => error ? reject(error) : done())),
      })
    })
  })
}

test('未登录 toast 请登录后在当前窗口打开登录页；通过后种 cookie，再次访问不再问主站', async () => {
  const calls: Call = []
  const meHits = { n: 0 }
  let dsdUser = ''
  let session = ''
  const play = await listen((req, res) => {
    if (req.url === '/api/auth/me') {
      meHits.n += 1
      const cookie = req.headers.cookie || ''
      if (!cookie.includes('play_site_token=good')) {
        res.writeHead(401)
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ user: { id: 'alice', username: 'bob', dsdUser } }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  const dsd = await listen((req, res) => {
    if (req.url === '/__gw/status') {
      const ok = (req.headers.cookie || '').includes(`dsh_session=${session}`) && session !== ''
      res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok }))
      return
    }
    if (req.url === '/login' && req.method === 'GET') {
      res.writeHead(200, { 'Set-Cookie': 'dsh_csrf=csrf; Path=/' })
      res.end('login')
      return
    }
    if (req.url === '/login' && req.method === 'POST') {
      session = 'sess-alice'
      res.writeHead(302, { 'Set-Cookie': 'dsh_session=sess-alice; Path=/; HttpOnly', Location: '/' })
      res.end()
      return
    }
    if ((req.headers.cookie || '').includes('dsh_session=sess-alice')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('dsh-page')
      return
    }
    res.writeHead(401)
    res.end()
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'))
  const users: UsersCtl = {
    add: async (user, password) => { calls.push(['add', user, password]) },
    del: async (user) => { calls.push(['del', user, '--yes']) },
    passwd: async (user, password) => { calls.push(['passwd', user, password]) },
    setKey: async (user, key) => { calls.push(['set-key', user, key]) },
  }
  const bridge = await startBridge({
    playSiteUrl: play.url,
    dsdUrl: dsd.url,
    publicOrigin: sites.prod.playOrigin,
    bridgeToken: 'token',
    secretsFile: path.join(dir, 'secrets.json'),
    users,
  })
  try {
    const anon = await fetch(bridge.url, { headers: { accept: 'text/html' } })
    const html = await anon.text()
    assert.equal(anon.status, 401)
    assert.match(html, /请登录/)
    assert.match(html, /setTimeout/)
    assert.match(html, /window\.open\([^)]*'_self'\)/)
    assert.match(html, /from=cloud-dsh/)
    const here = encodeURIComponent(bridge.url + '/')
    assert.match(html, new RegExp(`redirect=${here.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    const esc = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const devHost = new URL(sites.dev.dshOrigin).host
    const prodHost = new URL(sites.prod.dshOrigin).host
    const dev = await fetch(bridge.url, { headers: { accept: 'text/html', 'x-forwarded-proto': 'https', 'x-forwarded-host': devHost } })
    assert.match(await dev.text(), new RegExp(`redirect=${esc(encodeURIComponent(`${sites.dev.dshOrigin}/`))}`))
    const prod = await fetch(bridge.url, { headers: { accept: 'text/html', 'x-forwarded-proto': 'https', 'x-forwarded-host': prodHost } })
    assert.match(await prod.text(), new RegExp(`redirect=${esc(encodeURIComponent(`${sites.prod.dshOrigin}/`))}`))
    assert.equal(calls.length, 0)

    const unbound = await fetch(bridge.url, { headers: { cookie: 'play_site_token=good', accept: 'text/html' } })
    assert.equal(unbound.status, 502)
    assert.match(await unbound.text(), /还没有 DSD 账号/)
    assert.equal(calls.length, 0)

    const created = await fetch(`${bridge.url}/bridge/users`, {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice' }),
    })
    assert.equal(created.status, 200)
    assert.equal(calls[0][0], 'add')
    assert.equal(calls[0][1], 'alice')
    dsdUser = 'alice'

    const first = await fetch(bridge.url, { headers: { cookie: 'play_site_token=good', accept: 'text/html' } })
    const page = await first.text()
    assert.equal(first.status, 200)
    assert.equal(page, 'dsh-page')
    const planted = first.headers.get('set-cookie') || ''
    assert.match(planted, /cloud_dsh=/)
    assert.match(planted, /HttpOnly/)
    assert.doesNotMatch(planted, /Domain=/)
    assert.equal(calls.filter((call) => call[0] === 'add').length, 1)

    const cookie = planted.split(';', 1)[0]
    const second = await fetch(bridge.url, { headers: { cookie, accept: 'text/html' } })
    assert.equal(second.status, 200)
    assert.equal(await second.text(), 'dsh-page')
    assert.equal(meHits.n, 2)

    const config = await fetch(`${bridge.url}/bridge/config`, {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', dskey: 'sk-test' }),
    })
    assert.equal(config.status, 200)
    assert.deepEqual(calls.at(-1), ['set-key', 'alice', 'sk-test'])
    assert.doesNotMatch(html, /sk-test/)

    const logout = await fetch(`${bridge.url}/bridge/logout`, {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice' }),
    })
    assert.equal(logout.status, 200)
    assert.equal(calls.at(-1)?.[0], 'passwd')

    const removed = await fetch(`${bridge.url}/bridge/users/alice`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer token' },
    })
    assert.equal(removed.status, 200)
    assert.deepEqual(calls.at(-1), ['del', 'alice', '--yes'])
  } finally {
    await bridge.close()
    await play.close()
    await dsd.close()
  }
})
