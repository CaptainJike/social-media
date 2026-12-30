import { episodeVersion, projectStages, feeStates } from './records.mjs'
import { check } from '../input.mjs'
import { recordMetrics } from '../analytics/record.mjs'
import { randomUUID } from 'node:crypto'
import { defaults, defaultKinds as kinds } from './preferences.mjs'
export { kinds }
const now = () => new Date().toISOString()
function str(v, limit = 240, required = false) {
  const s = typeof v === 'string' ? v.trim() : ''
  check(s.length <= limit, '内容过长，请控制在 ' + limit + ' 字以内')
  check(s || !required, '请填写必填项')
  return s
}
function amount(value, optional = false) {
  if (optional && (value == null || value === '')) return null
  check(/^\d{1,7}(\.\d{1,2})?$/.test(String(value)), '请填写非负金额，最多两位小数')
  return Number(value)
}
export function change(rows, a, lib, options = defaults()) {
  const { find, edit, changes } = rows
  const getEpisode = (write = false) => {
    const e = write ? edit('episodes', a.episode) : find('episodes', 'id=?', a.episode)
    check(e, '找不到该项目')
    return e
  }
  const getVersion = (e) => {
    const v = episodeVersion(lib, e, a.version)
    check(v, '文件已变动，请刷新后再审片')
    return v
  }
  const id = randomUUID(),
    created = now()
  function startProject(topic) {
    topic.status = '已选'
    changes.episodes = {
      id: randomUUID(),
      created,
      title: topic.title,
      budget: topic.budget,
      topic: topic.id,
      stage: '待编排',
      project: null,
    }
  }
  function review(episode, version, file, result) {
    changes.reviews = { id: randomUUID(), created, episode, version, file, result }
  }
  function reopen(version, episode, file) {
    if (find('reviews', 'version=?', version)?.result === '通过') review(episode, version, file, '待审核')
  }
  switch (a.type) {
    case 'topic': {
      const old = edit('topics')
      check(!a.id || old?.status === '候选', '只可编辑候选选题')
      check(options.kinds.includes(a.kind) || (old && old.kind === a.kind), '请选择栏目')
      if (a.reference)
        check(typeof a.reference === 'string' && /^[a-f0-9]{64}$/.test(a.reference), '口播记录编号无效')
      if (a.asset)
        check(
          lib.assets.some((x) => x.id === a.asset),
          '素材不属于当前账号或已失效',
        )
      const input = {
        ...(a.asset !== undefined ? { asset: a.asset || null } : {}),
        ...(a.reference ? { reference: a.reference } : {}),
        title: str(a.title, 90, true),
        kind: a.kind,
        hook: str(a.hook, 240),
        audience: str(a.audience),
        timing: str(a.timing, 80),
        source: str(a.source, 900),
        evidence: str(a.evidence, 1500),
        budget: amount(a.budget),
      }
      const topic = old || { id, created, status: '候选', origin: '新提案' }
      Object.assign(topic, input)
      changes.topics = topic
      if (a.createProject === true) startProject(topic)
      break
    }
    case 'choose':
    case 'skip':
    case 'restore': {
      const t = edit('topics')
      check(t && t.status === (a.type === 'restore' ? '已跳过' : '候选'), '选题状态已变动')
      if (a.type === 'choose') startProject(t)
      else t.status = a.type === 'skip' ? '已跳过' : '候选'
      break
    }
    case 'unbind': {
      const e = getEpisode(true)
      check(e.project && e.project === a.project, '画布关联已变更')
      e.project = null
      break
    }
    case 'bind': {
      const e = getEpisode(true)
      check(
        !e.project &&
          lib.projects.some((x) => x.id === a.project) &&
          !find('episodes', 'project=?', a.project),
        '画布不存在或已关联',
      )
      e.project = a.project
      e.stage = '制作中'
      break
    }
    case 'stage': {
      const e = getEpisode(true)
      check(projectStages.includes(a.stage), '无效阶段')
      e.stage = a.stage
      e.progress = str(a.progress, 1000)
      break
    }
    case 'note': {
      const e = getEpisode(),
        v = getVersion(e)
      check(Number.isFinite(a.time) && a.time >= 0 && a.time <= (v.duration ?? 86400) + 0.05, '时间点无效')
      reopen(v.key, e.id, v.title)
      changes.notes = {
        id,
        created,
        episode: e.id,
        version: v.key,
        file: v.title,
        time: a.time,
        text: str(a.text, 600, true),
        resolved: false,
      }
      break
    }
    case 'resolve': {
      const n = edit('notes')
      check(n, '找不到修改笔记')
      n.resolved = !n.resolved
      if (!n.resolved) reopen(n.version, n.episode, n.file)
      break
    }
    case 'review': {
      const e = getEpisode(),
        v = getVersion(e)
      check(['通过', '需修改', '候选', '待审核'].includes(a.result), '无效的审片状态')
      if (a.result === '通过')
        check(!find('notes', 'version=? AND coalesce(resolved,0)=0', v.key), '请先处理这个版本的修改笔记')
      review(e.id, v.key, v.title, a.result)
      break
    }
    case 'fee': {
      const e = getEpisode(),
        task = str(a.task, 150)
      check(!task || !find('fees', 'task=?', task), '这笔任务已登记')
      check(feeStates.includes(a.status), '费用状态无效')
      const actual = a.status === '已结算' ? amount(a.actual) : null
      changes.fees = {
        id,
        created,
        episode: e.id,
        title: str(a.title, 180, true),
        actual,
        estimate: amount(a.estimate),
        task,
        status: a.status,
      }
      break
    }
    case 'settle': {
      const f = edit('fees')
      check(f && f.status !== '已结算', '该笔费用已结算或不存在')
      f.status = '已结算'
      f.actual = amount(a.actual)
      f.settled = created
      break
    }
    case 'metrics':
      return recordMetrics(rows, a, getEpisode().id, str, created, id, options.windows)
    default:
      check(false, '不支持此操作')
  }
}
