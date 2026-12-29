import http from 'node:http'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { createReadStream, existsSync } from 'node:fs'
import { registry } from '../storage/accounts.mjs'
import { server as workspace } from './workspace.mjs'

export const base = fileURLToPath(new URL('../', import.meta.url))
export const defaultData = resolve(process.env.SOCIAL_MEDIA_DATA || join(base, 'data'))
// Identify a local checkout and data root without returning either path or any account.
export function instanceId(directory = defaultData) {
  return createHash('sha256')
    .update(JSON.stringify([base, resolve(directory)]))
    .digest('hex')
}
export function server(directory = defaultData, overrides = {}) {
  const accounts = registry(directory)
  const apps = new Map()
  if (!accounts.list().length) accounts.create('我的账号')
  const app = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const json = (value, status = 200) =>
      res
        .writeHead(status, { 'Content-Type': 'application/json;charset=utf-8' })
        .end(JSON.stringify(value))
    try {
      const host = req.headers.host,
        port = req.socket.localPort
      if (
        !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
        (req.headers.origin && req.headers.origin !== 'http://' + host) ||
        (req.url !== '/' && req.headers['sec-fetch-site'] === 'cross-site')
      )
        return json({ error: '仅允许本机同源访问' }, 403)
      const path = req.url.split('?')[0]
      if (path === '/api/health' && req.method === 'GET')
        return json({ app: 'social-media', instance: instanceId(directory) })
      if (path === '/api/accounts') {
        if (req.method === 'GET') return json({ accounts: accounts.list() })
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
          return json({ error: '需要 JSON' }, 415)
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 512) return json({ error: '名称过长' }, 413)
        }
        const body = JSON.parse(raw)
        if (!body || Object.keys(body).length !== 1 || typeof body.name !== 'string')
          return json({ error: '只允许输入账号名称' }, 400)
        return json(accounts.create(body.name), 201)
      }
      if (path === '/' && req.method === 'GET')
        return res.writeHead(302, { Location: '/w/' + accounts.list()[0].id + '/' }).end()
      if (/^\/assets\/[\w.-]+\.(js|css)$/.test(path) || path === '/brand.svg') {
        const asset = join(base, 'dist', path)
        if (!existsSync(asset)) return json({ error: '请重新构建' }, 404)
        res.setHeader(
          'Content-Type',
          path.endsWith('.js')
            ? 'text/javascript'
            : path.endsWith('.css')
              ? 'text/css'
              : 'image/svg+xml',
        )
        return createReadStream(asset)
          .on('error', () => res.destroy())
          .pipe(res)
      }
      const match = path.match(/^\/w\/([a-f0-9-]{36})(\/.*)$/)
      const profile = match && accounts.find(match[1])
      if (!profile) return json({ error: '运营账号不存在' }, 404)
      const from = req.headers.referer?.match(/\/w\/([a-f0-9-]{36})\//)
      if (match[2] !== '/' && from && from[1] !== profile.id)
        return json({ error: '请在所属账号内操作' }, 403)
      if (match[2] === '/api/rename' && req.method === 'POST') {
        if (req.headers['content-type'] !== 'application/json')
          return json({ error: '需要 JSON' }, 415)
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 512) return json({ error: '名称过长' }, 413)
        }
        const updated = accounts.rename(profile.id, JSON.parse(raw)?.name)
        if (apps.has(profile.id)) apps.get(profile.id).account.name = updated.name
        return json(updated)
      }
      if (!apps.has(profile.id)) {
        const root = accounts.root(profile.id)
        apps.set(
          profile.id,
          workspace(
            root,
            root,
            overrides.online,
            overrides.mediaWorker,
            overrides.recognize,
            profile,
            accounts,
            overrides.douyinWorker,
            overrides.analysisTransport,
          ),
        )
      }
      req.url = match[2]
      apps.get(profile.id).emit('request', req, res)
    } catch (e) {
      if (res.headersSent) return res.destroy()
      if (e instanceof SyntaxError) return json({ error: '请求数据有误' }, 400)
      return json(
        { error: e.status ? e.message : '无法读取账号数据，请检查目录和数据库' },
        e.status || 500,
      )
    }
  })
  app.once('close', () => {
    for (const tenant of apps.values()) tenant.emit('close')
    accounts.close()
  })
  return app
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.SOCIAL_MEDIA_PORT || 41732)
  server().listen(port, '127.0.0.1', () => console.log('Social Media · http://127.0.0.1:' + port))
}
