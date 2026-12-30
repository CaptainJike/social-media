import http from 'node:http'
import { createReadStream, statSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, fail } from '../modules/input.mjs'

const here = fileURLToPath(new URL('../', import.meta.url))
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mov': 'video/quicktime',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.csv': 'text/csv; charset=utf-8',
  '.srt': 'application/x-subrip; charset=utf-8',
}
for (const ext of ['py', 'swift', 'sh', 'yaml', 'jsonl', 'json', 'txt', 'md'])
  mime['.' + ext] = 'text/plain; charset=utf-8'

// Only precompress public build artifacts. Media ranges and private responses keep their original bytes.
export function serveAsset(req, res, path) {
  if (!/^\/assets\/[\w.-]+\.(js|css)$/.test(path) && path !== '/brand.svg') return false
  const file = join(here, 'dist', path)
  if (!existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain;charset=utf-8' }).end('请重新构建工作台')
    return true
  }
  if (/-[\w-]{8}\.(js|css)$/.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.setHeader('Vary', 'Accept-Encoding')
  const accepted = req.headers['accept-encoding']
    ?.toLowerCase()
    .split(',')
    .map((v) => v.trim())
  if (accepted && !req.headers.range) {
    for (const encoding of ['br', 'gzip']) {
      const compressed = file + (encoding === 'br' ? '.br' : '.gz')
      if (!accepted.includes(encoding) || !existsSync(compressed)) continue
      res.setHeader('Content-Encoding', encoding)
      stream(req, res, compressed, file)
      return true
    }
  }
  stream(req, res, file)
  return true
}
export function stream(req, res, path, original = path) {
  const size = statSync(path).size,
    ext = extname(original).toLowerCase()
  const headers = {
    'Content-Type': mime[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
  }
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/)
  let start = 0,
    end = size - 1
  if (range) {
    if (!range[1]) start = Math.max(0, size - Number(range[2]))
    else {
      start = Number(range[1])
      if (range[2]) end = Math.min(+range[2], end)
    }
    if (start > end || start >= size) return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  }
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 })
  if (req.method === 'HEAD' || !size) return res.end()
  const src = createReadStream(path, { start, end })
  res.on('close', () => src.destroy())
  src.on('error', () => res.destroy())
  src.pipe(res)
}
export function localRequest(req) {
  const { host, origin } = req.headers
  const port = req.socket.localPort
  return (
    (host === '127.0.0.1:' + port || host === 'localhost:' + port) &&
    (req.url === '/' || req.headers['sec-fetch-site'] !== 'cross-site') &&
    (!origin || origin === 'http://' + host)
  )
}

// Share transport policy between the account index, workspaces and the standalone local adapter.
export function localServer({ handle, close }) {
  const app = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    )
    const path = req.url.split('?')[0]
    const scope = path.match(/^\/w\/[a-f0-9-]{36}(?=\/)/)?.[0]
    function json(value, status = 200) {
      const data = JSON.stringify(
        value,
        scope
          ? (key, v) =>
              typeof v === 'string' && v.startsWith('/media/') && mediaFields.has(key) ? scope + v : v
          : undefined,
      )
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(data)
    }
    try {
      check(localRequest(req), '仅允许本机同源访问', 403)
      if (!scope && serveAsset(req, res, path)) return
      await handle(req, res, path, json, scope)
    } catch (err) {
      if (res.headersSent) return res.destroy()
      if (err.status) return json({ error: err.message, code: err.code }, err.status)
      if (err.code === 'ENOENT') return json({ error: '文件不存在，请刷新' }, 404)
      if (err instanceof SyntaxError && req.method === 'POST') return json({ error: '数据格式无效' }, 400)
      console.error(err.message)
      json({ error: '读取本地数据失败，请核对工作台文件' }, 500)
    }
  })
  app.once('close', close)
  return app
}
const mediaFields = new Set(['url', 'cover', 'srt', 'csv', 'media'])

export function servePage(req, res, path) {
  if (path === '/' || path === '/media/logo')
    return stream(req, res, join(here, 'dist', path === '/' ? 'index.html' : 'brand.svg'))
  if (!serveAsset(req, res, path)) fail('找不到文件', 404)
}
