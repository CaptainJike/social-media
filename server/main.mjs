import { readJSON } from '../modules/input.mjs'
import { localServer } from './http.mjs'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { registry } from '../storage/accounts.mjs'
import { workspace } from './workspace.mjs'

export const base = fileURLToPath(new URL('../', import.meta.url))
export const defaultData = resolve(process.env.SOCIAL_MEDIA_DATA || join(base, 'data'))
// Identify a local checkout and data root without returning either path or any account.
export function instanceId(directory = defaultData) {
  return createHash('sha256')
    .update(JSON.stringify([base, resolve(directory)]))
    .digest('hex')
}
const accountBody = (req) => readJSON(req, 512, '名称过长')

export function server(directory = defaultData, overrides = {}) {
  const accounts = registry(directory)
  const apps = new Map()
  if (!accounts.list().length) accounts.create('我的账号')
  async function handle(req, res, path, json, scope) {
    if (path === '/api/health' && req.method === 'GET')
      return json({ app: 'social-media', instance: instanceId(directory) })
    if (path === '/api/accounts') {
      if (req.method === 'GET') return json({ accounts: accounts.list() })
      if (req.method !== 'POST') return json({ error: '需要 JSON' }, 415)
      const body = await accountBody(req)
      if (!body || Object.keys(body).length !== 1 || typeof body.name !== 'string')
        return json({ error: '只允许输入账号名称' }, 400)
      return json(accounts.create(body.name), 201)
    }
    if (path === '/' && req.method === 'GET')
      return res.writeHead(302, { Location: '/w/' + accounts.list()[0].id + '/' }).end()
    const profile = scope && accounts.find(scope.slice(3))
    if (!profile) return json({ error: '运营账号不存在' }, 404)
    const route = path.slice(scope.length)
    const from = req.headers.referer?.match(/\/w\/([a-f0-9-]{36})\//)
    if (route !== '/' && from && from[1] !== profile.id) return json({ error: '请在所属账号内操作' }, 403)
    if (route === '/api/rename' && req.method === 'POST') {
      const updated = accounts.rename(profile.id, (await accountBody(req))?.name)
      if (apps.has(profile.id)) apps.get(profile.id).account.name = updated.name
      return json(updated)
    }
    if (!apps.has(profile.id)) {
      const root = accounts.root(profile.id)
      apps.set(profile.id, workspace(root, root, profile, accounts, overrides))
    }
    return apps.get(profile.id).handle(req, res, route, json)
  }
  function close() {
    for (const tenant of apps.values()) tenant.close()
    accounts.close()
  }
  return localServer({ handle, close })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.SOCIAL_MEDIA_PORT || 41732)
  server().listen(port, '127.0.0.1', () => console.log('Social Media · http://127.0.0.1:' + port))
}
