import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const root = path.resolve(import.meta.dirname, '..')
const bin = path.join(root, 'src', 'sandbox-run.ts')

function setup(): { dir: string, users: string, log: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-dsh-'))
  const users = path.join(dir, 'users')
  for (const name of ['alice', 'bob']) fs.mkdirSync(path.join(users, name, 'workspace'), { recursive: true })
  return { dir, users, log: path.join(dir, 'sandbox.log') }
}

function run(users: string, log: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<{ code: number, stdout: string, stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', bin, ...args], {
      env: { ...process.env, DSH_USERS_DIR: users, CLOUD_DSH_SANDBOX_LOG: log, DEEPSEEK_API_KEY: 'secret-key', ...extraEnv },
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

test('写入只落在该用户 workspace，密钥不进环境', async () => {
  const { users, log } = setup()
  const result = await run(users, log, ['--user', 'alice', '--timeout', '5s', '--', process.execPath, '-e', "require('fs').writeFileSync('hello.txt','hi'); process.stdout.write(process.env.DEEPSEEK_API_KEY || '')"])
  assert.equal(result.code, 0)
  assert.equal(result.stdout, '')
  assert.equal(fs.readFileSync(path.join(users, 'alice', 'workspace', 'hello.txt'), 'utf8'), 'hi')
  const logged = JSON.parse(fs.readFileSync(log, 'utf8').trim()) as { userId: string }
  assert.equal(logged.userId, 'dsh-alice')
})

test('工作区以外的路径被拒绝，另一个用户的目录写不进去', async () => {
  const { users, log } = setup()
  const outside = path.join(users, 'bob', 'workspace', 'nope.txt')
  const result = await run(users, log, ['--user', 'alice', '--timeout', '5s', '--', process.execPath, outside])
  assert.notEqual(result.code, 0)
  assert.match(result.stderr, /路径超出工作区/)
  assert.equal(fs.existsSync(outside), false)
})

test('超时后这次执行结束', async () => {
  const { users, log } = setup()
  const started = Date.now()
  const result = await run(users, log, ['--user', 'alice', '--timeout', '200ms', '--', process.execPath, '-e', 'setTimeout(() => {}, 10000)'])
  assert.notEqual(result.code, 0)
  assert.ok(Date.now() - started < 5000)
})
