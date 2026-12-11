import { spawn } from 'node:child_process'

export type UsersCtl = {
  add(user: string, password: string): Promise<void>
  del(user: string): Promise<void>
  passwd(user: string, password: string): Promise<void>
  setKey(user: string, key: string): Promise<void>
}

export function dsdUsers(bin = process.env.CLOUD_DSH_USERS_SH || 'dsh-users.sh'): UsersCtl {
  return {
    add: (user, password) => run(bin, ['add', user, password], true),
    del: (user) => run(bin, ['del', user, '--yes']),
    passwd: (user, password) => run(bin, ['passwd', user, password]),
    setKey: (user, key) => run(bin, ['set-key', user, key]),
  }
}

async function run(bin: string, args: string[], allowExists = false): Promise<void> {
  const { code, stderr } = await exec(bin, args)
  if (code === 0) return
  if (allowExists && /already exists/i.test(stderr)) return
  throw new Error(stderr.trim() || `${bin} ${args[0]} 退出 ${code}`)
}

function exec(bin: string, args: string[]): Promise<{ code: number, stderr: string }> {
  return new Promise((resolve, reject) => {
    const batch = /\.(cmd|bat)$/i.test(bin)
    const child = spawn(batch ? process.env.ComSpec || 'cmd.exe' : bin, batch ? ['/d', '/s', '/c', bin, ...args] : args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }))
  })
}
