import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const USER_RE = /^[A-Za-z0-9_-]+$/
const LIMIT = 1024 * 1024

type Context = {
  user: string
  workspaceId: string
  sessionId: string
  agentId: string
  taskId: string
  workerId: string
  traceId: string
}

function usersDir(): string {
  if (process.env.DSH_USERS_DIR) return process.env.DSH_USERS_DIR
  const base = process.env.DSH_BASE_DIR || '/opt/deepseek-harness'
  return path.join(base, 'users')
}

function parseTimeout(value: string): number {
  const match = /^(\d+)(ms|s)$/.exec(value)
  if (!match) throw new Error('timeout 格式应为 30s')
  const n = Number(match[1])
  return match[2] === 'ms' ? n : n * 1000
}

function parseArgs(argv: string[]): { ctx: Context, timeoutMs: number, command: string[] } {
  let user = ''
  let timeoutMs = 30_000
  const ctx: Context = {
    user: '',
    workspaceId: '',
    sessionId: '',
    agentId: '',
    taskId: '',
    workerId: '',
    traceId: '',
  }
  const command: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      command.push(...argv.slice(i + 1))
      break
    }
    const next = argv[i + 1]
    if (arg === '--user') { user = next || ''; i++; continue }
    if (arg === '--timeout') { timeoutMs = parseTimeout(next || ''); i++; continue }
    if (arg === '--workspace') { ctx.workspaceId = next || ''; i++; continue }
    if (arg === '--session') { ctx.sessionId = next || ''; i++; continue }
    if (arg === '--agent') { ctx.agentId = next || ''; i++; continue }
    if (arg === '--task') { ctx.taskId = next || ''; i++; continue }
    if (arg === '--worker') { ctx.workerId = next || ''; i++; continue }
    if (arg === '--trace') { ctx.traceId = next || ''; i++; continue }
    throw new Error(`未知参数 ${arg}`)
  }
  if (!USER_RE.test(user)) throw new Error('用户名无效')
  if (command.length === 0) throw new Error('缺少要执行的命令')
  ctx.user = user
  if (!ctx.workspaceId) ctx.workspaceId = user
  return { ctx, timeoutMs, command }
}

function escapes(workspace: string, token: string): boolean {
  if (!token || token.includes('\0')) return true
  const looksPath = token === '..'
    || token.startsWith('../')
    || token.startsWith('..\\')
    || token.includes('/../')
    || token.includes('\\..\\')
    || path.isAbsolute(token)
    || /^[A-Za-z]:[\\/]/.test(token)
  if (!looksPath) return false
  const resolved = path.resolve(workspace, token)
  const rel = path.relative(workspace, resolved)
  return rel === '' ? false : rel.startsWith('..') || path.isAbsolute(rel)
}

function appendLog(ctx: Context): void {
  const file = process.env.CLOUD_DSH_SANDBOX_LOG
    || path.join(path.dirname(usersDir()), 'gateway', 'sandbox.log')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const line = {
    userId: `dsh-${ctx.user.toLowerCase()}`,
    workspaceId: ctx.workspaceId,
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    taskId: ctx.taskId,
    workerId: ctx.workerId,
    traceId: ctx.traceId,
  }
  fs.appendFileSync(file, `${JSON.stringify(line)}\n`, 'utf8')
}

function pipeLimited(source: NodeJS.ReadableStream, target: NodeJS.WritableStream): void {
  let sent = 0
  source.on('data', (chunk: Buffer) => {
    if (sent >= LIMIT) return
    const room = LIMIT - sent
    const slice = chunk.subarray(0, room)
    sent += slice.length
    target.write(slice)
  })
}

async function main(): Promise<number> {
  const { ctx, timeoutMs, command } = parseArgs(process.argv.slice(2))
  const workspace = path.join(usersDir(), ctx.user, 'workspace')
  if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
    throw new Error('用户工作区不存在')
  }
  for (const token of command.slice(1)) {
    if (escapes(workspace, token)) throw new Error('路径超出工作区')
  }
  const tmp = path.join(workspace, '.tmp')
  fs.mkdirSync(tmp, { recursive: true })
  appendLog(ctx)
  const child = spawn(command[0], command.slice(1), {
    cwd: workspace,
    windowsHide: true,
    env: {
      PATH: process.env.PATH || '',
      LANG: process.env.LANG || 'C.UTF-8',
      TMPDIR: tmp,
      HOME: workspace,
    },
  })
  pipeLimited(child.stdout, process.stdout)
  pipeLimited(child.stderr, process.stderr)
  const timer = setTimeout(() => child.kill(), timeoutMs)
  const code: number = await new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (status) => resolve(status ?? 1))
  })
  clearTimeout(timer)
  return code
}

main().then((code) => {
  process.exitCode = code
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
