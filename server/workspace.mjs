import { douyin } from './douyin.mjs'
import { monitor } from './returns.mjs'
import { setDestination } from '../storage/returns.mjs'
import { capabilities } from '../tools/runtime.mjs'
import { install } from './runtime.mjs'
import {
  listConnections,
  preferences,
  savePreferences,
  updateConnection,
} from '../integrations/manage.mjs'
import { agenda } from '../storage/agenda.mjs'
import { production, recordSession } from '../modules/analytics/sessions.mjs'
import { listTopicScores, saveTopicScore } from '../storage/scores.mjs'
import { analyze } from '../modules/editor/inspection.mjs'
import { assetVideo } from './asset-video.mjs'
import { upload } from '../storage/assets.mjs'
import { concatProjects } from '../integrations/concat/index.mjs'
import http from 'node:http'
import { createReadStream, statSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLibrary } from './library.mjs'
import { feed } from '../modules/topics/feed.mjs'
import { render } from './render.mjs'
import { saveBoard } from '../storage/storyboards.mjs'
import { boardView, buildEdit, localEditors, revealEdit } from './storyboard.mjs'
import { store } from './store.mjs'
import { distillation, templates } from '../storage/distillation.mjs'
import { graph, saveKnowledge } from '../storage/knowledge.mjs'
import { captions } from './captions.mjs'
import { mediaParser, savedMedia } from '../modules/extraction/media-parser.mjs'
import { breakdowns } from '../modules/extraction/breakdowns.mjs'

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
  '.py': 'text/plain; charset=utf-8',
  '.swift': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.jsonl': 'text/plain; charset=utf-8',
  '.json': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.srt': 'application/x-subrip; charset=utf-8',
}
// Only precompress public build artifacts. Media ranges and private responses keep their original bytes.
export function serveAsset(req, res, path) {
  if (!/^\/assets\/[\w.-]+\.(js|css)$/.test(path) && path !== '/brand.svg') return false
  const file = join(here, 'dist', path)
  if (!existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain;charset=utf-8' }).end('请重新构建工作台')
    return true
  }
  if (/-[\w-]{8}\.(js|css)$/.test(path))
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.setHeader('Vary', 'Accept-Encoding')
  const gzip = req.headers['accept-encoding']
    ?.split(',')
    .some((x) => x.trim().toLowerCase() === 'gzip')
  if (gzip && !req.headers.range && existsSync(file + '.gz')) {
    res.setHeader('Content-Encoding', 'gzip')
    stream(req, res, file + '.gz', file)
  } else stream(req, res, file)
  return true
}
function stream(req, res, path, original = path) {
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
    if (start > end || start >= size)
      return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  }
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 })
  if (req.method === 'HEAD' || !size) return res.end()
  const src = createReadStream(path, { start, end })
  res.on('close', () => src.destroy())
  src.on('error', () => res.destroy())
  src.pipe(res)
}
async function canvasOnline(port) {
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/', {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(800),
    })
    return r.ok
  } catch {
    return false
  }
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

export function server(
  root,
  dir,
  online = canvasOnline,
  mediaWorker,
  recognize,
  account = { name: '本地工作台', preset: 'standard' },
  registry,
  douyinWorker,
  analysisTransport,
) {
  const db = store(dir)
  const ai = distillation(db.db, dir, analysisTransport)
  const returns = account.id ? monitor(db.db, dir) : null
  let rendering = false,
    lib
  const refresh = () => (lib = loadLibrary(root, dir, db.db, account))
  const current = () => lib ?? refresh()
  const profile = () => db.db.prepare('SELECT platform,audience,style,revision FROM profile').get()
  const settings = () => preferences(db.db, account)
  const processor = captions(dir, account.preset)
  const publisher = account.id && douyin(db.db, dir, refresh, douyinWorker)
  const parser = mediaParser(dir, mediaWorker)
  const references = breakdowns(db.db, mediaWorker, recognize, () => settings().options)
  const app = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    )
    const scope = account.id ? '/w/' + account.id : ''
    const json = (value, status = 200) =>
      res
        .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
        .end(
          JSON.stringify(value, (key, v) =>
            scope &&
            ['url', 'cover', 'srt', 'csv', 'media'].includes(key) &&
            typeof v === 'string' &&
            v.startsWith('/media/')
              ? scope + v
              : v,
          ),
        )
    try {
      if (!localRequest(req)) return json({ error: '仅允许本机同源访问' }, 403)
      const path = req.url.split('?')[0]
      if (path === '/api/knowledge/templates' && req.method === 'GET') return json(templates(db.db))
      if (path === '/api/knowledge' && req.method === 'GET') {
        refresh()
        return json({
          ...graph(db.db, lib, db.read(), settings().options.currency),
          ai: ai.config(),
        })
      }
      const marks = path.match(/^\/api\/assets\/([\w-]+)\/markers$/)
      if (marks && req.method === 'GET') {
        const rows = db.db
          .prepare(
            'SELECT kind,start,end,label FROM production_markers WHERE asset=? ORDER BY start,kind',
          )
          .all(marks[1])
        return rows.length ? json(rows) : json({ error: '时间线不存在' }, 404)
      }
      const playback = path.match(/^\/api\/returns\/([a-f0-9-]+)\/preview$/)
      if (playback && req.method === 'GET')
        return await assetVideo(current(), res, { asset: playback[1] }, 'return')
      const preview = path.match(/^\/api\/assets\/([a-zA-Z0-9-]+)\/preview$/)
      if (preview && req.method === 'GET')
        return await assetVideo(current(), res, { asset: preview[1] }, true)
      if (path === '/api/assets' && req.method === 'POST') {
        const result = await upload(req, dir, db.db)
        refresh()
        return json(result, 201)
      }
      if (path === '/api/breakdowns' || path.startsWith('/api/breakdowns/'))
        return await references(req, path, json)
      if (path.startsWith('/api/captions/')) {
        let asset
        if (path === '/api/captions/process' && req.headers['x-asset-id']) {
          refresh()
          const row = lib.assets.find(
            (x) => x.id === req.headers['x-asset-id'] && x.type === 'video',
          )
          const file = row && lib.files.get(row.url?.split('/').pop())
          if (!file || extname(file).toLowerCase() !== '.mp4')
            return json({ error: '当前账号无此 MP4 素材' }, 404)
          asset = { file, name: row.title.slice(0, 210) }
        }
        return processor.handle(req, res, path, json, asset)
      }
      if (
        [
          '/api/install',
          '/api/douyin',
          '/api/settings',
          '/api/connections',
          '/api/concat-route',
          '/api/profile',
          '/api/action',
          '/api/knowledge',
          '/api/render',
          '/api/overlay',
          '/api/inspect',
          '/api/session',
          '/api/agenda',
          '/api/topic-scores',
          '/api/splice',
          '/api/board',
          '/api/assemble',
          '/api/reveal-edit',
          '/api/media-parser/parse',
          '/api/media-parser/import',
        ].includes(path) &&
        req.method === 'POST'
      ) {
        if (req.headers['content-type'] !== 'application/json')
          return json({ error: '需要 JSON' }, 415)
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (
            body.length >
            (path === '/api/render' ? 2000000 : path === '/api/board' ? 120000 : 32768)
          )
            return json({ error: '请求过长' }, 413)
        }
        const action = JSON.parse(body)
        if (!action || typeof action !== 'object' || Array.isArray(action))
          return json({ error: '请求数据格式无效' }, 400)
        if (path === '/api/knowledge' && action.type === 'configure')
          return json(ai.configure(action))
        if (path === '/api/knowledge' && action.type === 'distill') {
          const ctrl = new AbortController()
          res.once('close', () => ctrl.abort())
          return json(await ai.run(action, ctrl.signal))
        }
        if (path === '/api/douyin') {
          if (!publisher) return json({ error: '请从账号工作台进入' }, 403)
          return json(publisher.handle(action))
        }
        if (path === '/api/reveal-edit') return json(await revealEdit(db.db, dir, action))
        if (path === '/api/agenda') return json(agenda(registry, action.ids))
        if (path === '/api/session') return json(recordSession(db.db, action, registry, account))
        if (path === '/api/topic-scores') return json(saveTopicScore(db.db, action), 201)
        if (path === '/api/install') return json(await install(action.part))
        if (path === '/api/settings') return json(savePreferences(db.db, account, action))
        if (path === '/api/concat-route' && returns) return json(setDestination(db.db, action))
        if (path === '/api/connections') {
          if (!registry) return json({ error: '请从账号入口管理集成' }, 400)
          if (rendering) return json({ error: '请等待当前合成完成' }, 409)
          const result = updateConnection(registry, account, db.db, action)
          refresh()
          return json(result)
        }
        if (path === '/api/profile') {
          const { platform, audience, style, revision } = action
          if (
            ![platform, audience, style].every((x) => typeof x === 'string' && x.length <= 500) ||
            !Number.isSafeInteger(revision)
          )
            return json({ error: '请核对账号资料' }, 400)
          const result = db.db
            .prepare(
              'UPDATE profile SET platform=?,audience=?,style=?,revision=revision+1 WHERE revision=?',
            )
            .run(platform.trim(), audience.trim(), style.trim(), revision)
          if (!result.changes) return json({ error: '账号设置已更新，请刷新' }, 409)
          return json(profile())
        }
        if (path === '/api/media-parser/parse') return json(await parser.parse(action))
        if (path === '/api/media-parser/import') {
          const result = await parser.save(action)
          refresh()
          return json(result, result.duplicate ? 200 : 201)
        }
        refresh()
        if (path === '/api/knowledge') return json(saveKnowledge(db.db, lib, action))
        if (path === '/api/board') return json(saveBoard(db.db, lib, action))
        if (
          ['/api/render', '/api/overlay', '/api/inspect', '/api/splice', '/api/assemble'].includes(
            path,
          )
        ) {
          if (rendering) return json({ error: '本机已有合成任务，请稍后再试' }, 409)
          rendering = true
          try {
            if (path === '/api/assemble') {
              const controller = new AbortController()
              const abort = () => controller.abort()
              res.once('close', abort)
              try {
                const result = await buildEdit(
                  db.db,
                  lib,
                  dir,
                  action,
                  settings().options,
                  controller.signal,
                )
                refresh()
                return json(result)
              } finally {
                res.off('close', abort)
              }
            }
            if (path === '/api/inspect') {
              const ctrl = new AbortController()
              const cancel = () => ctrl.abort()
              res.once('close', cancel)
              try {
                return json(await analyze(lib, action, ctrl.signal))
              } catch (e) {
                if (res.destroyed) return
                if (e.status) throw e
                return json(
                  { error: '读取画面失败，请检查文件是否完整以及 FFmpeg 是否可用。' },
                  422,
                )
              } finally {
                res.off('close', cancel)
              }
            }
            if (path === '/api/splice') return await assetVideo(lib, res, action, false, true)
            if (path === '/api/overlay') return await assetVideo(lib, res, action)
            return json({ id: await render(lib, dir, action, db.read().episodes) })
          } finally {
            rendering = false
          }
        }
        const state = db.run(action, lib, settings().options)
        if (action.type === 'bind' || action.type === 'unbind') {
          refresh()
          state.projects = lib.projects
          state.captionVersions = lib.captionVersions
          state.returns = returns?.state()
        }
        if (action.type === 'attach') {
          refresh()
          state.captionVersions = lib.captionVersions
        }
        return json(state)
      }
      if (!['GET', 'HEAD'].includes(req.method)) return json({ error: '不支持此操作' }, 405)
      if (path === '/api/returns' && returns) return json({ token: returns.state().token })
      if (path === '/api/editors') return json(localEditors())
      const board = path.match(/^\/api\/board\/([\w-]+)$/)
      if (board) {
        refresh()
        return json(boardView(db.db, lib, dir, board[1], settings().options))
      }
      if (path === '/api/feed' && req.headers['x-social-media'] === 'read')
        return json(await feed(settings().options.feed, account.id))
      if (path === '/api/media-parser/platforms') return json(await parser.platforms())
      if (path === '/api/media-parser/library') return json({ assets: savedMedia(dir) })
      const document = path.match(/^\/api\/assets\/([\w-]+)\/text$/)
      if (document) {
        const row = db.db.prepare('SELECT body FROM document_text WHERE asset=?').get(document[1])
        return row ? json(row) : json({ error: '找不到文档' }, 404)
      }
      if (path === '/api/state') {
        refresh()
        const { projects, assets, warnings } = lib
        const connections = listConnections(db.db)
        const { options, revision: settingsRevision } = settings()
        const hasCanvas =
          connections.some((x) => x.kind === 'opentv' && x.available) ||
          (!account.id && projects.length > 0)
        return json({
          account,
          profile: profile(),
          production: production(db.db),
          topicScores: listTopicScores(db.db),
          research: db.db
            .prepare(
              "SELECT * FROM research_items ORDER BY collected DESC, (batch='候选') DESC, batch, position",
            )
            .all(),
          observations: db.db
            .prepare(
              'SELECT * FROM work_observations ORDER BY published_day DESC,published_time DESC',
            )
            .all(),
          generationRuns: db.db
            .prepare('SELECT * FROM generation_runs ORDER BY submitted DESC')
            .all(),
          projects,
          assets,
          warnings,
          concat: concatProjects(db.db),
          captionVersions: lib.captionVersions,
          returns: returns?.state(),
          options,
          settingsRevision,
          connections,
          runtime: capabilities(dir),
          online: hasCanvas ? await online(options.port) : false,
          ...db.read(),
        })
      }
      if (path === '/api/queue') {
        if (!settings().options.codex) return json({ error: '此账号未启用 Codex 接续' }, 403)
        const s = db.read()
        return json({
          account,
          profile: profile(),
          revision: s.revision,
          episodes: s.episodes.map((e) => ({
            ...e,
            brief: s.topics.find((t) => t.id === e.topic),
            notes: s.notes.filter((n) => n.episode === e.id && !n.resolved),
            reviews: s.reviews.filter((r) => r.episode === e.id),
            fees: s.fees.filter((f) => f.episode === e.id),
          })),
        })
      }
      if (path.startsWith('/media/')) {
        const file = current().files.get(path.slice(7))
        if (file) return stream(req, res, file)
        if (path === '/media/logo') return stream(req, res, join(here, 'dist/brand.svg'))
      }
      if (path === '/') return stream(req, res, join(here, 'dist/index.html'))
      if (serveAsset(req, res, path)) return
      json({ error: '找不到文件' }, 404)
    } catch (err) {
      if (res.headersSent) return res.destroy()
      if (err.status) return json({ error: err.message, code: err.code }, err.status)
      if (err.code === 'ENOENT') return json({ error: '文件不存在，请刷新' }, 404)
      if (err instanceof SyntaxError && req.method === 'POST')
        return json({ error: '数据格式无效' }, 400)
      console.error(err.message)
      json({ error: '读取本地数据失败，请核对工作台文件' }, 500)
    }
  })
  app.once('close', () => {
    publisher?.close()
    returns?.close()
    processor.close()
    db.db.close()
  })
  app.account = account
  return app
}
