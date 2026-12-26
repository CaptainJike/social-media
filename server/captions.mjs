import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const base = fileURLToPath(new URL('../', import.meta.url))

const routes = {
  GET: /^\/(jobs|(?:video|status)\/[a-f0-9]{8}|drafts(?:\/[a-f0-9]{24}(?:\/video)?|\/export\/[a-f0-9]{32}(?:\/(?:mp4|srt|csv))?)?)$/,
  POST: /^\/(process|cancel\/[a-f0-9]{8}|drafts\/(?:sprite|[a-f0-9]{24}\/export))$/,
  PUT: /^\/drafts\/[a-f0-9]{24}$/,
}
function worker(dir, preset) {
  // Each workbench owns a private Unix socket, never a second browser-facing server.
  const tmp = mkdtempSync('/tmp/moli-')
  const socketPath = join(tmp, 'worker.sock')
  const drafts = join(dir, 'drafts')
  const child = spawn(
    join(base, '.venv/bin/python'),
    ['-u', '-m', 'server.caption_worker', socketPath, resolve(dir), resolve(drafts)],
    {
      cwd: base,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        STUDIO_PRESET: preset,
        MOLICAT_PLATE: resolve(dir, 'brand/AI.png'),
        PYTHONDONTWRITEBYTECODE: '1',
        HF_HUB_OFFLINE: '1',
        HF_HUB_DISABLE_TELEMETRY: '1',
        HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  const cleanup = () => rmSync(tmp, { force: true, recursive: true })
  const ready = new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      child.kill()
      fail(Error('本地字幕引擎启动超时'))
    }, 30000)
    child.stdout.once('data', () => {
      clearTimeout(timer)
      ok(socketPath)
    })
    child.once('error', () => {
      clearTimeout(timer)
      fail(Error('请在项目根目录运行 npm run setup 安装处理环境'))
    })
    child.once('close', () => {
      clearTimeout(timer)
      cleanup()
      fail(Error('本地字幕引擎没有启动，请检查 Python 依赖'))
    })
  })
  return { child, ready }
}
export function captions(dir, preset) {
  let engine
  function connect() {
    if (!engine) {
      const current = worker(dir, preset)
      engine = current
      current.child.once('close', () => {
        if (engine === current) engine = undefined
      })
    }
    return engine.ready
  }
  return {
    close() {
      engine?.child.stdin.end()
    },
    async handle(req, res, path, json) {
      const route = path.slice('/api/captions'.length)
      if (!routes[req.method === 'HEAD' ? 'GET' : req.method]?.test(route))
        return json({ error: '无效的字幕请求' }, 404)
      try {
        const socketPath = await connect()
        if (res.destroyed) return
        const headers = { host: 'localhost' }
        for (const h of ['content-length', 'content-type', 'range', 'if-range'])
          if (req.headers[h]) headers[h] = req.headers[h]
        const upstream = http.request({
          socketPath,
          path: '/api' + route,
          method: req.method,
          headers,
          agent: false,
        })
        upstream.on('error', () => {
          if (!res.headersSent && !res.destroyed) json({ error: '字幕引擎连接中断，请重试' }, 502)
          else res.destroy()
        })
        res.on('close', () => upstream.destroy())
        upstream.on('response', (incoming) => {
          for (const h of [
            'content-length',
            'content-type',
            'content-range',
            'accept-ranges',
            'content-disposition',
            'x-hud-width',
          ])
            if (incoming.headers[h]) res.setHeader(h, incoming.headers[h])
          res.writeHead(incoming.statusCode)
          incoming.on('error', () => res.destroy())
          incoming.pipe(res)
        })
        req.pipe(upstream)
      } catch (err) {
        return json({ error: err.message }, 503)
      }
    },
  }
}
