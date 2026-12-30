import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { check } from '../modules/input.mjs'
import { defaults } from '../modules/topics/preferences.mjs'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { python, runtimeEnv, windows } from '../tools/runtime.mjs'
import { fileURLToPath } from 'node:url'

const base = fileURLToPath(new URL('../', import.meta.url))

const routes = {
  GET: /^\/(jobs|(?:video|status)\/[a-f0-9]{8}|drafts(?:\/[a-f0-9]{24}(?:\/video)?|\/export\/[a-f0-9]{32}(?:\/(?:mp4|srt|csv))?)?)$/,
  POST: /^\/(process|cancel\/[a-f0-9]{8}|drafts\/(?:sprite|[a-f0-9]{24}\/export))$/,
  PUT: /^\/drafts\/[a-f0-9]{24}$/,
}
function worker(dir, preset, published) {
  // Prefer private sockets. Long temporary paths and Windows use authenticated loopback.
  const network =
    windows || process.env.SOCIAL_MEDIA_IPC === 'loopback' || Buffer.byteLength(tmpdir()) > 65
  const tmp = network ? null : mkdtempSync(join(tmpdir(), 'studio-'))
  const socketPath = tmp ? join(tmp, 'worker.sock') : 'loopback'
  const nonce = randomUUID()
  const drafts = join(dir, 'drafts')
  const child = spawn(
    python,
    ['-u', '-m', 'server.caption_worker', socketPath, resolve(dir), resolve(drafts)],
    {
      cwd: base,
      env: {
        ...runtimeEnv(),
        STUDIO_NONCE: nonce,
        STUDIO_DEFAULTS: JSON.stringify(defaults(preset)),
        STUDIO_PLATE: resolve(dir, 'brand/AI.png'),
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  const cleanup = () => tmp && rmSync(tmp, { force: true, recursive: true })
  const ready = new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      child.kill()
      fail(Error('本地字幕引擎启动超时'))
    }, 30000)
    const lines = createInterface({ input: child.stdout })
    lines.once('line', (line) => {
      clearTimeout(timer)
      const port = Number(line)
      if (!Number.isInteger(port) || (network && !(port > 0 && port <= 65535))) {
        child.kill()
        fail(Error('字幕服务未就绪'))
        return
      }
      ok({ connection: network ? { host: '127.0.0.1', port } : { socketPath }, nonce })
    })
    lines.on('line', (line) => {
      if (/^published [a-f0-9-]{36}$/.test(line)) published(line.slice(10))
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
export function captions(dir, preset, published = () => {}) {
  let engine
  function connect() {
    if (!engine) {
      const current = worker(dir, preset, published)
      engine = current
      current.child.once('close', () => {
        if (engine === current) engine = undefined
      })
    }
    return engine.ready
  }
  // Use the same account-private worker, revision checks and publish callback as the manual editor.
  async function exchange(route, body, signal) {
    const { connection, nonce } = await connect()
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const headers = { host: 'localhost', 'x-studio-nonce': nonce, 'content-type': 'application/json' }
      const req = http.request({
        ...connection, path: '/api/drafts/' + route, method: body ? 'POST' : 'GET', headers,
        agent: false, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      }, (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => { data += chunk })
        res.on('error', reject)
        res.on('end', () => {
          try {
            const reply = JSON.parse(data)
            check(res.statusCode === 200, reply.error || '无法读取导出状态', res.statusCode)
            resolve(reply)
          } catch (error) { reject(error) }
        })
      })
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  }
  return {
    async exportBoard(draft, episode, signal, progress) {
      check(/^[a-f0-9]{24}$/.test(draft), '草稿编号不正确')
      const { token } = await exchange(draft + '/export', { episode, rev: 1 }, signal)
      check(/^[a-f0-9]{32}$/.test(token), '未取得导出任务', 502)
      for (;;) {
        const row = await exchange('export/' + token, null, signal)
        if (row.status === 'done') return row.version
        check(row.status === 'processing', '字幕导出失败，请检查草稿与本机空间。', 422)
        progress(row.percent)
        await sleep(400, undefined, { signal })
      }
    },
    close() {
      engine?.child.stdin.end()
    },
    async handle(req, res, path, json, asset) {
      const route = path.slice('/api/captions'.length)
      if (!routes[req.method === 'HEAD' ? 'GET' : req.method]?.test(route))
        return json({ error: '无效的字幕请求' }, 404)
      try {
        const { connection, nonce } = await connect()
        if (res.destroyed) return
        const headers = { host: 'localhost', 'x-studio-nonce': nonce }
        if (asset) headers['x-studio-input'] = Buffer.from(JSON.stringify(asset)).toString('base64')
        for (const h of ['content-length', 'content-type', 'range', 'if-range'])
          if (req.headers[h]) headers[h] = req.headers[h]
        const upstream = http.request({
          ...connection,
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
