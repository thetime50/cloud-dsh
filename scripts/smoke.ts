import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listApps, defaultApp } from '../src/apps.ts'

const root = path.resolve(import.meta.dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-dsh-smoke-'))
const users = path.join(dir, 'users')
for (const name of ['alice', 'bob']) fs.mkdirSync(path.join(users, name, 'workspace'), { recursive: true })

function sandbox(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', path.join(root, 'src', 'sandbox-run.ts'), ...args], {
      env: { ...process.env, DSH_USERS_DIR: users, CLOUD_DSH_SANDBOX_LOG: path.join(dir, 'sandbox.log'), DEEPSEEK_API_KEY: 'secret-key' },
      stdio: 'ignore',
      windowsHide: true,
    })
    child.on('error', reject)
    child.on('close', (code) => resolve(code ?? 1))
  })
}

const apps = listApps(path.join(root, 'apps'))
if (defaultApp(apps)?.id !== 'base') throw new Error('默认 app 不是 base')
if (!apps.some((app) => app.id === 'rag-blank')) throw new Error('缺少 rag-blank')

const write = await sandbox(['--user', 'alice', '--timeout', '5s', '--', process.execPath, '-e', "require('fs').writeFileSync('hello.txt','hi')"])
if (write !== 0) process.exit(write)
if (fs.readFileSync(path.join(users, 'alice', 'workspace', 'hello.txt'), 'utf8') !== 'hi') {
  throw new Error('hello.txt 不在 alice 的 workspace')
}
const escaped = await sandbox(['--user', 'alice', '--timeout', '5s', '--', process.execPath, path.join(users, 'bob', 'workspace', 'nope.txt')])
if (escaped === 0) throw new Error('越界写入没有被拒绝')
process.stdout.write('smoke ok\n')
