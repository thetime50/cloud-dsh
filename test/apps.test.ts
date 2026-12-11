import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { defaultApp, listApps } from '../src/apps.ts'

test('只有带 app 标志的插件会出现，默认是 base', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apps-'))
  fs.cpSync(path.resolve(import.meta.dirname, '../apps'), root, { recursive: true })
  fs.mkdirSync(path.join(root, 'dep'))
  fs.writeFileSync(path.join(root, 'dep', 'package.json'), '{"name":"dep"}\n')
  const apps = listApps(root)
  assert.deepEqual(apps.map((app) => app.id).sort(), ['base', 'rag-blank'])
  assert.equal(defaultApp(apps)?.id, 'base')
  assert.match(fs.readFileSync(path.join(root, 'rag-blank', 'prompt.txt'), 'utf8'), /不要编造出处/)
  assert.match(fs.readFileSync(path.join(root, 'base', 'prompt.txt'), 'utf8'), /沙箱/)
})
