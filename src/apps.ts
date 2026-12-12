import fs from 'node:fs'
import path from 'node:path'

export type AppInfo = {
  id: string
  name: string
  kind: string
  description: string
  dir: string
}

export function listApps(root = path.join(process.cwd(), 'apps')): AppInfo[] {
  if (!fs.existsSync(root)) return []
  const apps: AppInfo[] = []
  for (const name of fs.readdirSync(root)) {
    const dir = path.join(root, name)
    const file = path.join(dir, 'cd-app.json')
    if (!fs.statSync(dir).isDirectory() || !fs.existsSync(file)) continue
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as AppInfo
    if (!data.kind) continue
    apps.push({ id: data.id, name: data.name, kind: data.kind, description: data.description, dir })
  }
  return apps
}

export function defaultApp(apps: AppInfo[]): AppInfo | undefined {
  return apps.find((app) => app.kind === 'base') || apps[0]
}
