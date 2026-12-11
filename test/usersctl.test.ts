import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { dsdUsers } from '../src/usersctl.ts'

function fakeBin(dir: string): string {
  const log = path.join(dir, 'log.txt')
  if (process.platform === 'win32') {
    const bin = path.join(dir, 'dsh-users.cmd')
    fs.writeFileSync(bin, `@echo off\r\necho %*>>"${log}"\r\nif "%~1"=="add" if "%~2"=="taken" (\r\necho error: user already exists: taken 1>&2\r\nexit /b 1\r\n)\r\nif "%~1"=="add" if "%~2"=="fail" (\r\necho boom 1>&2\r\nexit /b 2\r\n)\r\nexit /b 0\r\n`)
    return bin
  }
  const bin = path.join(dir, 'dsh-users.sh')
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nif [ "$1" = add ] && [ "$2" = taken ]; then echo 'error: user already exists: taken' >&2; exit 1; fi\nif [ "$1" = add ] && [ "$2" = fail ]; then echo boom >&2; exit 2; fi\nexit 0\n`)
  fs.chmodSync(bin, 0o755)
  return bin
}

test('dsdUsers 执行 dsh-users.sh 的建号、删号、改密和写 key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usersctl-'))
  const users = dsdUsers(fakeBin(dir))
  await users.add('alice', 'pw')
  await users.add('taken', 'pw')
  await users.del('alice')
  await users.passwd('alice', 'next')
  await users.setKey('alice', 'sk-1')
  const log = fs.readFileSync(path.join(dir, 'log.txt'), 'utf8')
  assert.match(log, /add alice pw/)
  assert.match(log, /del alice --yes/)
  assert.match(log, /passwd alice next/)
  assert.match(log, /set-key alice sk-1/)
  await assert.rejects(() => users.add('fail', 'pw'), /boom/)
})
