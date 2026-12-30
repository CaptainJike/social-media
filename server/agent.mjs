import { check } from '../modules/input.mjs'
import { direct } from '../modules/topics/director.mjs'
import { arrange } from '../modules/editor/arrange.mjs'
import { splitScript } from '../modules/editor/script.mjs'
import { getEpisode, readBoard, saveBoard, sources } from '../storage/storyboards.mjs'
import { boardView, buildEdit } from './storyboard.mjs'
import { capabilities } from '../tools/runtime.mjs'

const active = "phase IN ('writing','cutting','exporting')"
const columns = 'id,episode,created,prompt,phase,reply,revision,draft,version,title,description'
const inProgress = ['writing', 'cutting', 'exporting']
const idOK = (s) => typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s)
const projectId = (s) => typeof s === 'string' && /^[\w-]{1,128}$/.test(s)
const titleOf = (text) => Array.from(text.split(/\r?\n/)[0]).slice(0, 40).join('')
const durations = (shots) => +(shots.reduce((n, s) => n + s.frames, 0) / 30).toFixed(2)

// Bind the confirmed account model before accepting work. Only prose can come back from it.
export function creator({ store, dir, refresh, settings, profile, processor, acquire, retain, writing, infer }) {
  const db = store.db
  let running, closed = false
  db.run("UPDATE agent_runs SET phase='stopped',reply='本机服务已重启。请核对已保存的进度后继续。' WHERE " + active)
  const last = (episode) => db.get('SELECT * FROM agent_runs WHERE episode=? ORDER BY rowid DESC LIMIT 1', episode)
  const history = (episode, n) => db.all(
    'SELECT ' + columns + ' FROM agent_runs WHERE episode=? ORDER BY rowid DESC LIMIT ?', episode, n,
  ).reverse()
  function recent() {
    return db.all(
      'SELECT episode,phase,created,title FROM agent_runs WHERE rowid IN (SELECT MAX(rowid) FROM agent_runs GROUP BY episode) ORDER BY rowid DESC',
    )
  }
  function view(episode) {
    const board = boardView(db, refresh(), dir, episode, settings().options)
    const turns = history(episode, 40)
    const row = last(episode)
    const request = row ? JSON.parse(row.request) : {}
    return {
      board, turns, mode: request.mode, ideas: request.ideas || [],
      model: request.model,
      retryWrites: row && row.revision === request.revision && ['write', 'talk'].includes(request.mode),
      retryable: !!row && ['failed', 'stopped'].includes(row.phase) && row.revision === board.revision,
      selected: request.assets || [],
    }
  }
  function commit(id, phase, reply, fields = {}) {
    if (closed) return
    const values = { phase, reply, ...fields }
    db.run('UPDATE agent_runs SET ' + Object.keys(values).map((k) => k + '=?').join(',') + ' WHERE id=?',
      ...Object.values(values), id)
  }
  function enqueue(action) {
    const { id } = action
    check(idOK(id), '需要有效的请求编号')
    const existing = db.get('SELECT episode FROM agent_runs WHERE id=?', id)
    if (existing) return { id, episode: existing.episode }
    check(!running, '当前账号已有任务在执行，请等待完成后再试。', 409)
    const lib = refresh()
    const opts = settings().options
    let { episode, topic, prompt, mode, focus, assets = [], revision, ratio, seconds, scriptOnly } = action
    if (action.retry) {
      check(projectId(episode), '请选择本账号作品')
      const prev = last(episode)
      check(prev && prev.id === action.retry && ['failed', 'stopped'].includes(prev.phase),
        '只能继续上次中断的任务。', 409)
      const request = JSON.parse(prev.request)
      revision = prev.revision
      prompt = prev.prompt
      if (revision !== request.revision) {
        // A successful save is a checkpoint. Do not ask the model to rewrite it again.
        mode = 'cut'
        assets = []
        focus = null
        seconds = null
        ratio = null
        scriptOnly = false
      } else {
        ;({ mode, focus, assets, ratio, seconds, scriptOnly } = request)
      }
    }
    check(['write', 'talk', 'script', 'cut', 'line', 'title'].includes(mode), '不支持该创作操作')
    check(typeof prompt === 'string' && prompt.trim() && prompt.length <= 6000 && !prompt.includes('\0'), '请输入 1 至 6000 字。')
    prompt = prompt.trim()
    check(Array.isArray(assets) && assets.length <= 40 && assets.every((a) => typeof a === 'string'),
      '每次最多添加 40 份本机素材。')
    check(!episode || projectId(episode), '作品编号无效')
    check(!topic || (projectId(topic) && !episode), '选题编号无效')
    const current = episode ? getEpisode(db, episode) : {}
    const catalog = sources(lib, current)
    check(assets.every((a) => catalog.has(a)), '请从当前账号选择可用素材。', 404)
    const before = episode ? readBoard(db, episode, opts.ratio) : { revision: 0, shots: [], ratio: opts.ratio }
    check(before.revision === revision, '分镜已更新，请重新载入本作品。', 409)
    let generate = infer, model
    if (mode === 'write' || mode === 'talk') {
      const config = writing.config()
      const { provider, revision, protocol, endpoint, effort } = config
      const local = provider === 'local'
      check((local && action.modelRevision == null) || action.modelRevision === revision,
        '写作模型已变更，请刷新页面后重新确认。', 409)
      if (local) check(infer || capabilities(dir).distill, '请先设置写作模型，或切换到原稿模式。', 503)
      else {
        check(action.allowCloud === true, '请确认本次调用所选模型。', 403)
        generate = writing.infer(config)
      }
      model = { provider, model: config.model, protocol, endpoint, effort, revision }
      check(prompt.length <= 2000, '一次写作要求最多 2000 字，长稿请使用原稿模式。')
    }
    if (mode === 'write' && focus == null && before.shots.length) {
      const target = prompt.match(/第\s*(\d+)\s*(?:镜|句)/)
      if (target) focus = Number(target[1]) - 1
      else if (/开头|首句|第一[句镜]|前[三3]秒/.test(prompt) && !/全文|整篇|全部/.test(prompt)) focus = 0
    }
    if (focus != null || mode === 'line') {
      check(['line', 'write'].includes(mode) && Number.isInteger(focus) && before.shots[focus],
        '请先选择要改写的镜头。')
      check(!assets.length, '改一句时请先移除新选素材，替换素材请单独剪辑。')
    }
    if (mode === 'line') check(prompt.length <= 24 && !/[\r\n]/.test(prompt), '每镜字幕最多 24 字。')
    if (mode === 'title') {
      check(episode && prompt.length <= 90 && !/[\r\n]/.test(prompt), '标题最多 90 字。')
      check(!assets.length, '改标题时请先移除新选素材。')
    }
    if (mode === 'write' && focus == null) check(assets.length <= 12, 'Agent 写稿最多 12 镜。更多素材请用原稿模式。')
    if (mode === 'cut') check(episode && before.shots.length, '请先生成分镜。')
    if (mode === 'script') check(splitScript(prompt).length <= 40, '原稿分句后超过 40 镜，请分段制作。')
    if (mode !== 'talk' && before.revision && mode !== 'script' && mode !== 'title')
      check(before.script === before.shots.map((s) => s.line).join('\n'), '原脚本有改动，请先在分镜编辑器中更新分镜。', 409)
    if (seconds == null && mode === 'write' && focus == null) {
      const match = prompt.match(/(?<![前第头\d.])(\d+(?:\.\d+)?)\s*秒/)
      if (match) seconds = +match[1]
    }
    if (seconds != null) check(Number.isFinite(seconds) && seconds >= 0.2 && seconds <= 300, '时长需在 0.2 到 300 秒之间。')
    ratio ??= before.ratio
    check(['horizontal', 'vertical', 'source', 'square'].includes(ratio), '画幅不正确。')
    const request = {
      mode, focus, assets, revision, ratio, seconds, scriptOnly: !!scriptOnly, model,
      nameProject: !topic && !episode && ['write', 'talk'].includes(mode) ? action.workspaceRevision + 1 : null,
    }
    if (episode && mode === 'write') {
      const prev = last(episode)
      const past = prev && JSON.parse(prev.request)
      const selection = prompt.match(/(?:[选用做拍按]\s*第|[选用])\s*([一二三123])\s*(?:[个条种号]|$|[，。,])/)
      if (action.retry) {
        request.choice = past.choice
        request.nameProject = past.nameProject
      } else if (past?.ideas?.length && selection) {
        const n = Number(selection[1]) || ' 一二三'.indexOf(selection[1])
        request.choice = past.ideas[n - 1]
        request.nameProject = past.nameProject
      }
    }
    const insert = (key) => {
      episode = key
      db.run("INSERT INTO agent_runs(id,episode,created,prompt,request,phase,revision) VALUES(?,?,?,?,?,'writing',?)",
        id, episode, Date.now(), prompt, JSON.stringify(request), revision)
    }
    if (episode) insert(episode)
    else {
      const state = { revision: action.workspaceRevision, delta: true }
      store.run(topic ? { ...state, type: 'choose', id: topic } : {
        ...state, type: 'topic', title: titleOf(prompt), createProject: true,
        kind: opts.kinds.includes('经验分享') ? '经验分享' : opts.kinds[0], budget: opts.budget,
        original: mode === 'script' ? prompt : undefined,
      }, lib, opts, (changes) => insert(changes.episodes.id))
    }
    const controller = new AbortController()
    running = { id, controller, percent: 0 }
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1800000)])
    execute({ id, episode, prompt, opts, before, request, signal, generate }).catch((e) => {
      const cancelled = controller.signal.aborted
      const error = cancelled ? '已停止。此前保存的内容仍在。' :
        signal.aborted ? '本地处理超时，请检查上次进度。' :
          e.status ? e.message : '本地处理未完成，请检查素材、字幕组件和可用空间后重试。'
      commit(id, cancelled ? 'stopped' : 'failed', error)
    }).finally(() => { if (running?.id === id) running = null })
    return { id, episode }
  }

  async function execute({ id, episode, prompt, opts, before, request, signal, generate }) {
    const e = getEpisode(db, episode)
    const lib = refresh()
    const catalog = sources(lib, e)
    const { mode, focus, assets, ratio, seconds, scriptOnly } = request
    const previous = history(episode, 8).filter((r) => r.id !== id)
    const copy = db.get("SELECT title,description FROM agent_runs WHERE episode=? AND title<>'' ORDER BY rowid DESC LIMIT 1", episode)
    let title = copy?.title || e.title, description = copy?.description || ''
    if (mode === 'title') {
      commit(id, 'script', '已改发布标题，成片和定稿状态保持不变。已在平台保存的文案需另行核对。', { title: prompt, description })
      return
    }
    let rows = before.shots
    if (mode === 'write' || mode === 'talk') {
      const account = profile()
      const context = {
        要求: request.choice ? prompt + ' 仅围绕这个选题写稿：' + request.choice : prompt,
        选题: request.choice || title, 风格: account.style, 受众: account.audience,
        参考: request.model.provider === 'local'
          ? db.get('SELECT hook,evidence FROM topics JOIN episodes ON topics.id=episodes.topic WHERE episodes.id=?', episode)
          : undefined,
        最近对话: request.choice ? [] : previous.slice(-4).map((t) => [t.prompt.slice(0, 400), t.reply.slice(0, 400)]),
        现有台词: rows.map((r) => r.line), 只改第几镜: focus == null ? undefined : focus + 1,
        素材名称: request.model.provider === 'local' ? assets.map((a) => catalog.get(a).title.slice(0, 80)) : undefined,
        素材数量: assets.length, 目标秒数: seconds,
      }
      const count = Math.min(12, (assets.length > 1 && assets.length) || rows.length || 4)
      const result = await direct({ dir, signal, context, count, focus, talk: mode === 'talk', infer: generate })
      signal.throwIfAborted()
      if (mode === 'write' && focus == null && request.model.provider !== 'local')
        check(result.shots.length === count, '模型没有按要求返回 ' + count + ' 个分镜，请重试或更换模型。', 422)
      if (mode === 'talk') {
        const options = (result.ideas || []).map((idea, i) => (i + 1) + '. ' + idea)
        return commit(id, 'script', [...options, result.answer].join('\n'), {
          title, description, request: JSON.stringify({ ...request, ideas: result.ideas }),
        })
      }
      if (focus != null) rows = rows.map((row, i) => i === focus ? { ...row, line: result.line } : row)
      else {
        title = result.title
        description = result.description
        rows = result.shots
      }
    } else if (mode === 'script') rows = splitScript(prompt).map((line) => ({ line }))
    else if (mode === 'line') rows = rows.map((row, i) => i === focus ? { ...row, line: prompt } : row)
    const remap = assets.length || !before.shots.length
    const target = seconds ?? (before.shots.length ? durations(before.shots) : null)
    if (remap) rows = await arrange(lib, catalog, rows, assets, target, signal)
    else if (!['line', 'cut'].includes(mode) && focus == null) {
      if (before.shots.some((s) => s.asset)) check(rows.length === before.shots.length,
        '镜头数量变了。为保留原剪辑，请选中单镜改写或重新选择素材。', 409)
      if (rows.length === before.shots.length)
        rows = rows.map((row, i) => ({ ...before.shots[i], ...row }))
      else rows = await arrange(lib, catalog, rows, [], target, signal)
    }
    if (!remap && focus == null && seconds != null && durations(rows) !== seconds) {
      check(!rows.some((s) => s.asset), '要按新时长剪辑，请重新选择素材，避免覆盖已有剪辑点。')
      rows = await arrange(lib, catalog, rows, [], seconds, signal)
    }
    signal.throwIfAborted()
    const script = rows.map((s) => s.line).join('\n')
    const missing = rows.filter((s) => !s.asset).length
    const cut = !scriptOnly && !missing
    const note = focus == null ? '' : '只改第 ' + (focus + 1) + ' 镜字幕。'
    const info = rows.length + ' 镜 · ' + durations(rows) + ' 秒。'
    const reply = note + info + (missing ? '还有 ' + missing + ' 镜缺素材，请按顺序选入后剪辑。' : '已保存脚本。')
    const board = saveBoard(db, refresh(), { episode, revision: before.revision, script, shots: rows, ratio }, (saved) => {
      // Replace only our own temporary title. A concurrent manual change always wins.
      if (request.nameProject === db.get('SELECT revision FROM workspace').revision) {
        db.run('UPDATE topics SET title=? WHERE id=(SELECT topic FROM episodes WHERE id=?)', title, episode)
        db.run('UPDATE episodes SET title=? WHERE id=?', title, episode)
        db.run('UPDATE workspace SET revision=revision+1')
      }
      commit(id, cut ? 'cutting' : 'script', reply, { revision: saved.revision, title, description })
      return saved
    })
    if (!cut) return
    check(capabilities(dir).captions, '脚本已保存，请安装视频与字幕组件，然后继续剪辑。', 503)
    const release = acquire()
    try {
      const out = await buildEdit(db, refresh(), dir, { episode, revision: board.revision, kind: 'local' }, opts, signal)
      signal.throwIfAborted()
      if (!out.reused) retain(episode, out.target)
      const draft = out.target
      const rev = db.get('SELECT rev FROM drafts WHERE id=?', draft)?.rev
      check(rev === 1, '字幕已由你手动修改，请在字幕编辑器里核对后导出。', 409)
      commit(id, 'exporting', note + '正在合成字幕。', { draft })
      const existing = refresh().captionVersions.find((v) => v.episodeId === episode && v.draft === draft && v.revision === rev)
      const version = existing?.key ?? await processor.exportBoard(draft, episode, signal, (percent) => { running.percent = percent })
      signal.throwIfAborted()
      check(readBoard(db, episode).revision === board.revision && db.get('SELECT rev FROM drafts WHERE id=?', draft)?.rev === rev,
        '剪辑期间原稿已变化，请核对新版。', 409)
      const file = refresh().captionVersions.find((v) => v.key === version && v.draft === draft && v.episodeId === episode)
      check(file?.url && file.srt && file.frames === rows.reduce((n, s) => n + s.frames, 0),
        '未找到匹配的成片或帧数异常，请检查导出。', 422)
      const short = target && durations(rows) + 0.02 < target ? '素材短于目标时长，已按可用长度剪辑。' : ''
      commit(id, 'ready', note + info + short + '请播放检查画面、原声和字幕。', { version })
    } finally { release() }
  }
  return {
    enqueue, recent, view,
    status(id) {
      const row = db.get('SELECT episode,phase FROM agent_runs WHERE id=?', id)
      check(row, '任务不存在', 404)
      return { ...row, percent: running?.id === id ? running.percent : 0 }
    },
    cancel(id) {
      const row = db.get('SELECT phase FROM agent_runs WHERE id=?', id)
      check(row && running?.id === id && inProgress.includes(row.phase), '任务已结束。', 409)
      check(row.phase !== 'exporting', '字幕已开始编码，请等待本地导出完成。', 409)
      running.controller.abort()
      return { ok: true }
    },
    close() {
      closed = true
      running?.controller.abort()
    },
  }
}
