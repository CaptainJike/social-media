import { check } from '../modules/input.mjs'
import { runToolLoop } from '../modules/topics/tool-loop.mjs'
import { loopLimits } from '../modules/topics/models.mjs'
import { direct } from '../modules/topics/director.mjs'
import { initialFlow, mark, planCreation, resume, waitForApproval } from '../modules/topics/planner.mjs'
import { videoSource } from '../modules/editor/inspection.mjs'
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

const describe = ({ provider, name, model, protocol, endpoint, effort, revision }) =>
  ({ provider, name, model, protocol, endpoint, effort, revision })

// Models propose operations. Only this account's worker can run them or consume an approval.
export function creator({ store, dir, refresh, settings, profile, processor, acquire, retain, writing, planning, infer }) {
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
    if (row?.phase === 'stopped') {
      if (request.flow) delete request.flow.current
      for (const step of request.flow?.steps || []) if (step.status === 'generating') step.status = 'cancelled'
    }
    return {
      board, turns, mode: request.mode, ideas: request.ideas || [],
      model: request.model, planner: request.planner, flow: request.flow,
      packet: db.get('SELECT p.* FROM agent_packets p JOIN reviews r ON r.version=p.version ' +
        "WHERE p.episode=? AND p.revision=? AND r.result='通过' ORDER BY p.created DESC LIMIT 1", episode, board.revision),
      retryLoop: !!request.loop,
      retryWrites: row && !request.prepared && row.revision === request.revision && ['auto', 'write', 'talk'].includes(request.mode),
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
    let flow, choice, nameProject, instruction, prepared, planner, loop
    if (action.decision) {
      check(projectId(episode) && !action.retry && !topic, '请选择待确认的作品。')
      const prev = last(episode)
      check(prev && action.parent === prev.id && prev.revision === revision && prev.phase === 'script',
        '本次确认已失效，请查看最新进度。', 409)
      const saved = JSON.parse(prev.request)
      flow = saved.flow
      planner = saved.planner
      check(['idea', 'draft', 'cloud'].includes(flow?.gate), '没有待确认的步骤。', 409)
      check(readBoard(db, episode, opts.ratio).revision === revision, '分镜已变化，请重新审核。', 409)
      if (action.decision === 'reject') {
        const pending = flow.steps.find((s) => s.status === 'waiting')
        pending.status = 'cancelled'
        delete flow.gate
        db.run("INSERT INTO agent_runs(id,episode,created,prompt,request,phase,revision,reply) VALUES(?,?,?,?,?,'script',?,?)",
          id, episode, Date.now(), '退回修改', JSON.stringify({ mode: 'reject', flow, parent: prev.id }), revision,
          '已暂停，原稿保留。可以直接告诉我要改哪里。')
        return { id, episode }
      }
      resume(flow, action.decision)
      scriptOnly = action.decision !== 'draft'
      mode = scriptOnly ? 'write' : 'cut'
      focus = scriptOnly ? flow.focus : null
      ratio = saved.ratio
      seconds = scriptOnly ? saved.seconds : null
      if (scriptOnly) {
        assets = saved.assets
        instruction = saved.instruction || prev.prompt
        nameProject = saved.nameProject
        if (action.decision === 'idea') {
          check(Number.isInteger(action.choice) && saved.ideas?.[action.choice], '请选择一个有效方向。')
          choice = saved.ideas[action.choice]
          prompt = '采用第 ' + (action.choice + 1) + ' 个选题，继续写稿'
        } else prompt = '确认本次写稿'
      } else prompt = '通过脚本，继续剪辑'
    } else if (action.retry) {
      check(projectId(episode), '请选择本账号作品')
      const prev = last(episode)
      check(prev && prev.id === action.retry && ['failed', 'stopped'].includes(prev.phase),
        '只能继续上次中断的任务。', 409)
      const request = JSON.parse(prev.request)
      ;({ flow, choice, nameProject, instruction, prepared, planner, loop } = request)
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
    check(['auto', 'write', 'talk', 'script', 'cut', 'line', 'title'].includes(mode) || (action.retry && mode === 'inspect'), '不支持该创作操作')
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
    let generate = infer, model, writer, engine
    if (mode === 'auto') check(!/^(?:帮我|请|直接|马上|现在|确认|可以)*(?:发布|上传|发送|定稿|发到抖音)[吧了。！!]*$/.test(prompt),
      '请先播放样片，再使用确认定稿和发布按钮。对话不会替你上传或提交。')
    if (!prepared && ['auto', 'write', 'talk'].includes(mode)) {
      const auto = mode === 'auto'
      const service = auto && !planning.current(action.plannerRevision).follow ? planning : writing
      const config = service.config()
      const { provider, revision } = config
      if (auto) {
        if (!loop) flow = initialFlow()
        writer = describe(writing.config())
      }
      const local = provider === 'local'
      check((local && action.modelRevision == null) || action.modelRevision === revision,
        '创作模型已变更，请刷新页面后重新确认。', 409)
      if (local) check(infer || capabilities(dir).distill, '请先设置写作模型，或切换到原稿模式。', 503)
      else {
        check(action.allowCloud === true, '请确认本次调用所选模型。', 403)
        generate = service.infer(config)
      }
      model = describe(config)
      check(prompt.length <= 2000, '一次写作要求最多 2000 字，长稿请使用原稿模式。')
    }
    // A single-call approval from an older client must never become a multi-call grant.
    const continues = action.decision === 'idea' || action.decision === 'cloud'
    if (mode === 'auto' || continues || loop) {
      const prefs = planning.config()
      const source = prefs.follow ? writing : planning
      const plan = source.config()
      const script = writing.config()
      const external = plan.provider !== 'local' || script.provider !== 'local'
      if (action.rounds || !external) {
        if (external) {
          check(action.allowCloud === true && action.rounds.planner === loopLimits.planner &&
            action.rounds.writer === loopLimits.writer, '请确认本次多轮调用范围。', 403)
        }
        if (action.rounds) {
          planning.current(action.plannerRevision)
          writing.current(action.writerRevision)
        }
        const bind = (service, selected) => {
          if (selected.provider !== 'local') return service.infer(selected)
          check(infer || capabilities(dir).distill, '请先准备本地模型，或配置可用的 API。', 503)
          return infer
        }
        engine = { prompt, plan: bind(source, plan), write: bind(writing, script), writer: describe(script) }
        if (continues) loop = {}
        if (loop) planner = describe(plan)
      }
      check(!loop || engine, '恢复多轮创作前请确认本次模型调用范围。', 403)
    }
    if (mode === 'write' && !flow && focus == null && before.shots.length) {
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
    if (['write','auto'].includes(mode) && focus == null) check(assets.length <= 12, 'Agent 写稿最多 12 镜。更多素材请用原稿模式。')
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
    if (action.decision === 'draft') check(assets.length || before.shots.every((s) => s.asset), '请先补齐素材。')
    if (episode && !flow && ['line', 'write'].includes(mode)) {
      const prior = last(episode)
      const previous = prior && JSON.parse(prior.request).flow
      if (prior?.revision === revision && previous?.gate === 'draft') {
        flow = previous
        planner = JSON.parse(prior.request).planner
        resume(flow, 'draft')
        scriptOnly = true
      }
    }
    const request = {
      loop, flow, choice, instruction, prepared, planner, parent: action.decision ? action.parent : undefined,
      mode, focus, assets, revision, ratio, seconds, scriptOnly: !!scriptOnly, model,
      nameProject: !topic && !episode && ['write', 'talk', 'auto'].includes(mode) ? action.workspaceRevision + 1 : nameProject,
    }
    if (episode && !flow && mode === 'write') {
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
    execute({ id, episode, prompt, opts, before, request, signal, generate, writer, engine }).catch((e) => {
      const cancelled = controller.signal.aborted
      const error = cancelled ? '已停止。此前保存的内容仍在。' :
        signal.aborted ? '本地处理超时，请检查上次进度。' :
          e.status ? e.message : '本地处理未完成，请检查素材、字幕组件和可用空间后重试。'
      if (request.flow) delete request.flow.current
      for (const item of request.flow?.steps || [])
        if (item.status === 'generating') item.status = cancelled ? 'cancelled' : 'failed'
      commit(id, cancelled ? 'stopped' : 'failed', error, { request: JSON.stringify(request) })
    }).finally(() => { if (running?.id === id) running = null })
    return { id, episode }
  }

  async function execute({ id, episode, prompt, opts, before, request, signal, generate, writer, engine }) {
    const e = getEpisode(db, episode)
    const lib = refresh()
    const catalog = sources(lib, e)
    let { mode, focus, seconds, scriptOnly, flow } = request
    const { assets, ratio } = request
    const previous = history(episode, 8).filter((r) => r.id !== id)
    const copy = db.get("SELECT title,description FROM agent_runs WHERE episode=? AND title<>'' ORDER BY rowid DESC LIMIT 1", episode)
    let title = copy?.title || e.title, description = copy?.description || ''
    let rows = before.shots
    const save = () => ({ request: JSON.stringify(request) })
    function progress(tool) {
      if (!flow) return
      mark(flow, tool, 'generating')
      commit(id, 'writing', '', save())
    }
    function context(local = request.model.provider === 'local') {
      const account = profile()
      const intent = request.instruction || prompt
      return {
        要求: request.choice ? intent + ' 仅围绕这个选题写稿：' + request.choice : intent,
        选题: request.choice || title, 风格: account.style, 受众: account.audience,
        参考: local ? db.get('SELECT hook,evidence FROM topics JOIN episodes ON topics.id=episodes.topic WHERE episodes.id=?', episode)
          : undefined,
        最近对话: request.choice ? [] : previous.slice(-4).map((t) => [t.prompt.slice(0, 400), t.reply.slice(0, 400)]),
        现有台词: rows.map((r) => r.line), 只改第几镜: focus == null ? undefined : focus + 1,
        素材名称: local ? assets.map((a) => catalog.get(a).title.slice(0, 80)) : undefined,
        素材数量: assets.length, 素材时长: flow?.durations, 目标秒数: seconds,
      }
    }
    if (mode === 'auto' && !request.loop) {
      flow = await planCreation({ infer: generate, dir, signal, context: context(), board: before, assets })
      signal.throwIfAborted()
      check(readBoard(db, episode).revision === before.revision, '规划期间分镜有改动，请重新规划。', 409)
      request.flow = flow
      request.planner = request.model
      focus = request.focus = flow.focus
      seconds = request.seconds = seconds ?? flow.seconds
      const first = flow.steps[1].tool
      if (first === 'topics') {
        request.ideas = flow.ideas
        delete flow.ideas
        waitForApproval(flow, 'idea', 'topics')
        const options = request.ideas.map((idea, i) => (i + 1) + '. ' + idea)
        return commit(id, 'script', [...options, flow.answer].join('\n'), { title, description, ...save() })
      }
      if (first === 'answer') {
        mark(flow, 'answer', 'completed')
        return commit(id, 'script', flow.answer, { title, description, ...save() })
      }
      if (first === 'title') {
        prompt = flow.answer
        mode = 'title'
      } else {
        const write = flow.steps.some((s) => s.tool === 'write' || s.tool === 'revise')
        mode = write ? 'write' : flow.steps.some((s) => s.tool === 'cut') ? 'cut' : 'inspect'
        scriptOnly = request.scriptOnly = true
        if (write && engine) {
          request.loop = {}
          request.model = engine.writer
        } else if (write) {
          if (writer.provider !== 'local' || (!infer && !capabilities(dir).distill)) {
            waitForApproval(flow, 'cloud', focus == null ? 'write' : 'revise')
            return commit(id, 'script', '计划已就绪。请核对写稿模型后继续。', { title, description, ...save() })
          }
          request.model = writer
          generate = infer
        }
        request.mode = mode
      }
    }
    if (mode === 'title') {
      mark(flow, 'title', 'completed')
      db.run('UPDATE agent_packets SET title=? WHERE episode=? AND revision=?', prompt, episode, before.revision)
      return commit(id, 'script', '已改发布标题，成片和定稿状态保持不变。已在平台保存的文案需另行核对。', { title: prompt, description, ...save() })
    }
    async function inspect() {
      const times = []
      for (const id of assets) {
        const item = catalog.get(id)
        try {
          times.push(item.video ? (await videoSource(lib, id, signal, item)).info.duration : null)
        } catch (error) {
          signal.throwIfAborted()
          if (!request.loop || error.status === 404 || ['EACCES', 'ENOENT'].includes(error.code)) throw error
          check(false, '素材无法读取或超出本机支持范围。', 422)
        }
      }
      signal.throwIfAborted()
      return times
    }
    async function layout(rows, assets, seconds) {
      const target = seconds ?? (before.shots.length ? durations(before.shots) : null)
      const remap = assets.length || !before.shots.length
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
      return rows
    }
    if (request.loop) {
      const result = await runToolLoop({
        dir, signal, request, before, catalog, engine, context, inspect, layout,
        checkpoint() {
          signal.throwIfAborted()
          check(readBoard(db, episode).revision === before.revision, '分镜已被修改，请核对最新版本。', 409)
          commit(id, 'writing', '', save())
        },
      })
      rows = result.rows
      if (focus == null) {
        title = result.title
        description = result.description
      }
      scriptOnly = true
    } else {
      if (flow?.steps.some((s) => s.tool === 'inspect' && s.status !== 'completed')) {
        progress('inspect')
        const times = await inspect()
        flow.durations = times
        const receipt = times.map((n, i) => (i + 1) + ' · ' + (n == null ? '图片' : n.toFixed(2) + ' 秒')).join('，')
        mark(flow, 'inspect', 'completed', receipt)
        if (mode === 'inspect') return commit(id, 'script', receipt, { title, description, ...save() })
      }
      if (mode === 'write' || mode === 'talk') {
        const tool = focus == null ? 'write' : 'revise'
        if (!request.prepared) progress(tool)
        const count = Math.min(12, (assets.length > 1 && assets.length) || rows.length || 4)
        const result = request.prepared || await direct({ dir, signal, context: context(), count, focus, talk: mode === 'talk', infer: generate })
        signal.throwIfAborted()
        if (!request.prepared && mode === 'write' && focus == null && request.model.provider !== 'local')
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
        if (flow) {
          request.prepared = result
          mark(flow, tool, 'completed', focus == null ? rows.length + ' 镜' : '第 ' + (focus + 1) + ' 镜')
        }
      } else if (mode === 'script') rows = splitScript(prompt).map((line) => ({ line }))
      else if (mode === 'line') rows = rows.map((row, i) => i === focus ? { ...row, line: prompt } : row)
      progress('arrange')
      rows = await layout(rows, assets, seconds)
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
      if (request.nameProject != null && request.nameProject === db.get('SELECT revision FROM workspace').revision) {
        db.run('UPDATE topics SET title=? WHERE id=(SELECT topic FROM episodes WHERE id=?)', title, episode)
        db.run('UPDATE episodes SET title=? WHERE id=?', title, episode)
        db.run('UPDATE workspace SET revision=revision+1')
      }
      delete request.loop
      delete request.prepared
      mark(flow, 'arrange', 'completed', info)
      if (cut) mark(flow, 'cut', 'generating')
      else if (flow) waitForApproval(flow, 'draft', 'cut')
      commit(id, cut ? 'cutting' : 'script', reply, { revision: saved.revision, title, description, ...save() })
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
      mark(flow, 'cut', 'completed', info)
      mark(flow, 'export', 'generating')
      commit(id, 'exporting', note + '正在合成字幕。', { draft, ...save() })
      const existing = refresh().captionVersions.find((v) => v.episodeId === episode && v.draft === draft && v.revision === rev)
      const version = existing?.key ?? await processor.exportBoard(draft, episode, signal, (percent) => { running.percent = percent })
      signal.throwIfAborted()
      check(readBoard(db, episode).revision === board.revision && db.get('SELECT rev FROM drafts WHERE id=?', draft)?.rev === rev,
        '剪辑期间原稿已变化，请核对新版。', 409)
      const file = refresh().captionVersions.find((v) => v.key === version && v.draft === draft && v.episodeId === episode)
      check(file?.url && file.srt && file.frames === rows.reduce((n, s) => n + s.frames, 0),
        '未找到匹配的成片或帧数异常，请检查导出。', 422)
      const target = seconds ?? (before.shots.length ? durations(before.shots) : null)
      const short = target && durations(rows) + 0.02 < target ? '素材短于目标时长，已按可用长度剪辑。' : ''
      mark(flow, 'export', 'completed', file.frames + ' 帧')
      if (flow) waitForApproval(flow, 'review', 'package')
      commit(id, 'ready', note + info + short + '请播放检查画面、原声和字幕。', { version, ...save() })
    } finally { release() }
  }
  return {
    enqueue, recent, view,
    review({ episode, version, result }) {
      const row = db.get('SELECT * FROM agent_runs WHERE episode=? AND version=? ORDER BY rowid DESC LIMIT 1', episode, version)
      if (!row) return
      const request = JSON.parse(row.request)
      const { flow } = request
      if (!flow) return
      if (result === '通过') {
        if (flow.gate !== 'review') return
        resume(flow, 'review')
        const copy = db.get("SELECT title,description FROM agent_runs WHERE episode=? AND revision=? AND title<>'' ORDER BY rowid DESC LIMIT 1",
          episode, row.revision)
        db.run('INSERT OR REPLACE INTO agent_packets(version,episode,revision,title,description,created) VALUES(?,?,?,?,?,?)',
          version, episode, row.revision, copy.title, copy.description, Date.now())
        mark(flow, 'package', 'completed', '文案和成片已就绪')
      } else {
        db.run('DELETE FROM agent_packets WHERE version=?', version)
        waitForApproval(flow, 'review', 'package')
      }
      commit(row.id, row.phase, row.reply, { request: JSON.stringify(request) })
    },
    status(id) {
      const row = db.get('SELECT episode,phase,request FROM agent_runs WHERE id=?', id)
      check(row, '任务不存在', 404)
      return { phase: row.phase, episode: row.episode, flow: JSON.parse(row.request).flow, percent: running?.id === id ? running.percent : 0 }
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
