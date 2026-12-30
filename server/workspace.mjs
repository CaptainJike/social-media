import { firstBy, groupEpisodes } from '../modules/topics/records.mjs'
import { check, readJSON } from '../modules/input.mjs'
import { douyin } from './douyin.mjs'
import { monitor } from './returns.mjs'
import { setDestination } from '../storage/returns.mjs'
import { capabilities } from '../tools/runtime.mjs'
import { install } from './runtime.mjs'
import { listConnections, preferences, savePreferences, updateConnection } from '../integrations/manage.mjs'
import { agenda } from '../storage/agenda.mjs'
import { production, recordSession } from '../modules/analytics/sessions.mjs'
import { listTopicScores, saveTopicScore } from '../storage/scores.mjs'
import { analyze } from '../modules/editor/inspection.mjs'
import { assetVideo } from './asset-video.mjs'
import { upload } from '../storage/assets.mjs'
import { concatProjects } from '../integrations/concat/index.mjs'
import { extname } from 'node:path'
import { localServer, servePage, stream } from './http.mjs'
export { localRequest, serveAsset } from './http.mjs'
import { loadLibrary } from './library.mjs'
import { feed } from '../modules/topics/feed.mjs'
import { retireReturns } from '../storage/returns.mjs'
import { retainAssembly, retainLatest } from '../storage/retention.mjs'
import { render } from './render.mjs'
import { saveBoard } from '../storage/storyboards.mjs'
import { boardView, buildEdit, localEditors, revealEdit } from './storyboard.mjs'
import { store } from './store.mjs'
import { distillation, templates } from '../storage/distillation.mjs'
import { models } from '../storage/models.mjs'
import { graph, saveKnowledge } from '../storage/knowledge.mjs'
import { captions } from './captions.mjs'
import { creator } from './agent.mjs'
import { mediaParser, savedMedia } from '../modules/extraction/media-parser.mjs'
import { breakdowns } from '../modules/extraction/breakdowns.mjs'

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
async function withSignal(res, task) {
  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  res.once('close', cancel)
  try {
    return await task(ctrl.signal)
  } finally {
    res.off('close', cancel)
  }
}

// Imported records are read only. Full snapshots remain the default for older clients.
function history(db, view) {
  const rows = (table, order) => db.all('SELECT * FROM ' + table + ' ORDER BY ' + order)
  const data = { production: {} }
  if (!view || view === 'topics') {
    data.research = rows('research_items', "collected DESC, (batch='候选') DESC, batch, position")
    data.production.examples = rows('screening_examples', 'asset,position')
  }
  if (!view || view === 'report')
    data.observations = rows('work_observations', 'published_day DESC,published_time DESC')
  if (!view || view === 'fees') {
    data.generationRuns = rows('generation_runs', 'submitted DESC')
    data.production.events = rows('production_events', 'recorded DESC')
    data.production.samples = rows('export_samples', 'asset,run')
  }
  return data
}

export function workspace(
  root,
  dir,
  account,
  registry,
  { online = canvasOnline, mediaWorker, recognize, douyinWorker, analysisTransport, agentInference } = {},
) {
  const db = store(dir)
  const sql = db.db
  const ai = distillation(sql, dir, analysisTransport)
  const planning = models(sql, 'planner', analysisTransport)
  const writing = models(sql, 'agent', analysisTransport)
  const returns = account.id ? monitor(sql, dir) : null
  let rendering = false,
    lib
  const probes = new Map()
  const refresh = () => (lib = loadLibrary(root, dir, sql, account, probes))
  const current = () => lib ?? refresh()
  const profile = () => sql.get('SELECT platform,audience,style,revision FROM profile')
  const settings = () => preferences(sql, account)
  function published(key) {
    lib = undefined
    try {
      retainLatest(sql, dir, key, probes)
      retireReturns(sql, dir, key)
    } catch {
      console.warn('新成片已保存，旧版未能全部清理。请检查账号目录。')
    }
  }
  const processor = captions(dir, account.preset, published)
  function acquire() {
    check(!rendering, '当前账号已有合成任务，请稍后再试', 409)
    rendering = true
    return () => { rendering = false }
  }
  function retain(episode, draft) {
    try {
      retainAssembly(sql, dir, episode, draft, probes)
    } catch {
      console.warn('剪辑已生成，旧底片未能全部清理。')
    }
  }
  const agent = creator({ store: db, dir, refresh, settings, profile, processor, acquire, retain,
    writing, planning, infer: agentInference })
  const publisher = account.id && douyin(sql, dir, refresh, douyinWorker)
  const parser = mediaParser(dir, mediaWorker)
  const references = breakdowns(sql, mediaWorker, recognize, () => settings().options)

  function run(action) {
    const needsMedia =
      (action.type === 'topic' && (action.asset || action.knowledge != null)) ||
      ['bind', 'attach', 'note', 'review', 'publication'].includes(action.type)
    const state = db.run(action, needsMedia ? refresh() : undefined, settings().options, (changes) => {
      if (changes.reviews) agent.review(changes.reviews)
    })
    if (action.type === 'review' && action.result === '通过') published(action.version)
    const binding = action.type === 'bind' || action.type === 'unbind'
    if (binding || action.type === 'attach') state.captionVersions = refresh().captionVersions
    if (binding) {
      state.projects = lib.projects
      state.returns = returns?.state()
    }
    return state
  }

  function updateProfile({ platform, audience, style, revision }) {
    check(
      [platform, audience, style].every((x) => typeof x === 'string' && x.length <= 500) &&
        Number.isSafeInteger(revision),
      '请核对账号资料',
    )
    const result = sql.run(
      'UPDATE profile SET platform=?,audience=?,style=?,revision=revision+1 WHERE revision=?',
      platform.trim(),
      audience.trim(),
      style.trim(),
      revision,
    )
    check(result.changes, '账号设置已更新，请刷新', 409)
    return profile()
  }

  async function media(kind, action, json, res) {
    const release = acquire()
    try {
      const library = refresh()
      if (kind === 'assemble') {
        const result = await withSignal(res, (signal) =>
          buildEdit(sql, library, dir, action, settings().options, signal),
        )
        if (action.kind === 'local' && !result.reused) retain(action.episode, result.target)
        refresh()
        return json(result)
      }
      if (kind === 'inspect') {
        try {
          return json(await withSignal(res, (signal) => analyze(library, action, signal)))
        } catch (error) {
          if (res.destroyed) return
          if (error.status) throw error
          return json({ error: '读取画面失败，请检查文件是否完整以及 FFmpeg 是否可用。' }, 422)
        }
      }
      if (kind === 'render') {
        const id = await render(library, dir, action, db.episode(action))
        published(id)
        return json({ id })
      }
      return await assetVideo(library, res, action, false, kind === 'splice')
    } finally {
      release()
    }
  }

  // One dispatch table per account. Only these endpoints accept a JSON POST.
  const posts = {
    action: run,
    agent: (a) => a.mode === 'cancel' ? agent.cancel(a.id) : agent.enqueue(a),
    'agent/model'(a, res) {
      check(a.purpose == null || ['agent', 'planner'].includes(a.purpose), '无效的创作模型用途。')
      const model = a.purpose === 'planner' ? planning : writing
      if (['test', 'list'].includes(a.type)) return withSignal(res, (signal) => model.test(a, signal))
      check(a.type === 'configure', '无效模型设置操作。')
      return model.configure(a)
    },
    profile: updateProfile,
    settings: (a) => savePreferences(sql, account, a),
    session: (a) => recordSession(sql, a, registry, account),
    agenda: (a) => agenda(registry, a.ids),
    'topic-scores': (a) => saveTopicScore(sql, a),
    'concat-route': (a) => (returns ? setDestination(sql, a) : run(a)),
    'reveal-edit': (a) => revealEdit(sql, dir, a),
    install: (a) => install(a.part),
    board: (a) => saveBoard(sql, refresh(), a),
    douyin(a) {
      check(publisher, '请从账号工作台进入', 403)
      return publisher.handle(a)
    },
    connections(a) {
      check(registry, '请从账号入口管理集成')
      check(!rendering, '请等待当前合成完成', 409)
      const result = updateConnection(registry, account, sql, a)
      refresh()
      return result
    },
    knowledge(a, res) {
      if (['test', 'list'].includes(a.type)) return withSignal(res, (signal) => ai.test(a, signal))
      if (a.type === 'configure') return ai.configure(a)
      if (a.type === 'distill') return withSignal(res, (signal) => ai.run(a, signal))
      return saveKnowledge(sql, refresh(), a)
    },
    'media-parser/parse': (a) => parser.parse(a),
    async 'media-parser/import'(a) {
      const result = await parser.save(a)
      refresh()
      return result
    },
  }
  const videoActions = new Set(['assemble', 'inspect', 'overlay', 'render', 'splice'])

  async function handle(req, res, path, json) {
    if (path === '/api/knowledge/templates' && req.method === 'GET') return json(templates(sql))
    if (path === '/api/knowledge' && req.method === 'GET') {
      refresh()
      return json({
        ...graph(sql, lib, settings().options.currency),
        ai: ai.config(),
      })
    }
    const marks = path.match(/^\/api\/assets\/([\w-]+)\/markers$/)
    if (marks && req.method === 'GET') {
      const rows = sql.all(
        'SELECT kind,start,end,label FROM production_markers WHERE asset=? ORDER BY start,kind',
        marks[1],
      )
      return rows.length ? json(rows) : json({ error: '时间线不存在' }, 404)
    }
    const playback = path.match(/^\/api\/returns\/([a-f0-9-]+)\/preview$/)
    if (playback && req.method === 'GET')
      return await assetVideo(current(), res, { asset: playback[1] }, 'return')
    const preview = path.match(/^\/api\/assets\/([a-zA-Z0-9-]+)\/preview$/)
    if (preview && req.method === 'GET') return await assetVideo(current(), res, { asset: preview[1] }, true)
    if (path === '/api/assets' && req.method === 'POST') {
      const result = await upload(req, dir, sql)
      refresh()
      return json(result, 201)
    }
    if (path === '/api/breakdowns' || path.startsWith('/api/breakdowns/'))
      return await references(req, path, json)
    if (path.startsWith('/api/captions/')) {
      let asset
      if (path === '/api/captions/process' && req.headers['x-asset-id']) {
        refresh()
        const row = lib.assets.find((x) => x.id === req.headers['x-asset-id'] && x.type === 'video')
        const file = row && lib.files.get(row.url?.split('/').pop())
        if (!file || extname(file).toLowerCase() !== '.mp4')
          return json({ error: '当前账号无此 MP4 素材' }, 404)
        asset = { file, name: row.title.slice(0, 210) }
      }
      return processor.handle(req, res, path, json, asset)
    }
    if (req.method === 'POST' && path.startsWith('/api/')) {
      const key = path.slice(5)
      if (!Object.hasOwn(posts, key) && !videoActions.has(key)) return json({ error: '不支持此操作' }, 405)
      const limit = key === 'render' ? 2000000 : key === 'board' ? 120000 : 32768
      const action = await readJSON(req, limit)
      check(action && typeof action === 'object' && !Array.isArray(action), '请求数据格式无效')
      if (videoActions.has(key)) return media(key, action, json, res)
      const result = await posts[key](action, res)
      const created = key === 'topic-scores' || (key === 'media-parser/import' && !result.duplicate)
      return json(result, created ? 201 : 200)
    }
    if (!['GET', 'HEAD'].includes(req.method)) return json({ error: '不支持此操作' }, 405)
    if (path === '/api/returns' && returns) return json({ token: returns.state().token })
    if (path === '/api/editors') return json(localEditors())
    const original = path.match(/^\/api\/agent\/topic\/([\w-]+)$/)
    if (original) {
      const source = sql.get('SELECT original FROM topics LEFT JOIN topic_scripts ON topic=topics.id WHERE topics.id=?', original[1])
      check(source, '选题不存在，请重新选择本账号的选题。', 404)
      return json(source)
    }
    const task = path.match(/^\/api\/agent\/(status\/)?([\w-]{1,128})$/)
    if (task) return json(task[1] ? agent.status(task[2]) : agent.view(task[2]))
    const board = path.match(/^\/api\/board\/([\w-]+)$/)
    if (board) {
      refresh()
      return json(boardView(sql, lib, dir, board[1], settings().options))
    }
    if (path === '/api/feed' && req.headers['x-social-media'] === 'read')
      return json(await feed(settings().options.feed, account.id))
    if (path === '/api/media-parser/platforms') return json(await parser.platforms())
    if (path === '/api/media-parser/library') return json({ assets: savedMedia(dir) })
    const document = path.match(/^\/api\/assets\/([\w-]+)\/text$/)
    if (document) {
      const row = sql.get('SELECT body FROM document_text WHERE asset=?', document[1])
      return row ? json(row) : json({ error: '找不到文档' }, 404)
    }
    if (path === '/api/state') {
      const view = req.url.match(/\?view=(topics|report|fees|desk)$/)?.[1]
      if (view && view !== 'desk') return json(history(sql, view))
      refresh()
      const { projects, assets, warnings } = lib
      const connections = listConnections(sql)
      const { options, revision: settingsRevision } = settings()
      const hasCanvas =
        connections.some((x) => x.kind === 'opentv' && x.available) || (!account.id && projects.length > 0)
      const past = view ? {} : history(sql)
      return json({
        account,
        profile: profile(),
        agentRuns: agent.recent(),
        agentModel: writing.config(),
        plannerModel: planning.config(),
        ...past,
        production: { ...production(sql), ...past.production },
        topicScores: listTopicScores(sql),
        projects,
        assets,
        warnings,
        concat: concatProjects(sql),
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
      const topics = firstBy(s.topics, 'id')
      const notes = groupEpisodes(s.notes.filter((n) => !n.resolved))
      const reviews = groupEpisodes(s.reviews)
      const fees = groupEpisodes(s.fees)
      return json({
        account,
        profile: profile(),
        revision: s.revision,
        episodes: s.episodes.map((e) => ({
          ...e,
          brief: topics.get(e.topic),
          notes: notes.get(e.id) ?? [],
          reviews: reviews.get(e.id) ?? [],
          fees: fees.get(e.id) ?? [],
        })),
      })
    }
    if (path.startsWith('/media/')) {
      const file = current().files.get(path.slice(7))
      if (file) return stream(req, res, file)
    }
    return servePage(req, res, path)
  }
  function close() {
    agent.close()
    publisher?.close()
    returns?.close()
    processor.close()
    sql.close()
  }
  return { account, handle, close }
}

// Single-workspace clients still use the original entry point.
export function server(
  root,
  dir,
  online,
  mediaWorker,
  recognize,
  account = { name: '本地工作台', preset: 'standard' },
  registry,
  douyinWorker,
  analysisTransport,
) {
  const options = { online, mediaWorker, recognize, douyinWorker, analysisTransport }
  return Object.assign(localServer(workspace(root, dir, account, registry, options)), { account })
}
