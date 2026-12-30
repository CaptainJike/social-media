import { addGroup } from '../modules/topics/records.mjs'
import { reviewLabel } from '../modules/topics/preflight.mjs'
import { analyses } from './distillation.mjs'
import { randomUUID } from 'node:crypto'
import { readState, transaction } from './database.mjs'
import { check } from '../modules/input.mjs'

export const kinds = [
  '创作笔记',
  '开场钩子',
  '脚本结构',
  '视觉提示词',
  '运营经验',
  '爆款视频蒸馏',
  '博主蒸馏',
]

// Resolve only IDs present in this account. A missing external file has no navigable node.
export function graph(db, lib, state = readState(db), currency) {
  const all = (sql) => db.prepare(sql).all()
  const nodes = new Map(),
    edges = []
  const pins = new Set(all('SELECT source FROM knowledge_pins').map((x) => x.source))
  function add(key, kind, title, body, route, extra) {
    nodes.set(key, {
      key,
      kind,
      title: title || kind,
      body: body || '',
      route,
      pinned: pins.has(key),
      ...extra,
    })
  }
  function link(a, b, label) {
    edges.push([a, b, label])
  }
  const byProject = new Map(lib.projects.map((p) => [p.id, p]))
  const owners = new Map(state.episodes.map((e) => [e.id, e.title]))
  const results = new Map()
  for (const r of state.reviews) if (!results.has(r.version)) results.set(r.version, r.result)
  function version(v, owner) {
    const key = 'version:' + v.key
    add(
      key,
      '成片',
      v.title,
      [
        owner ? owners.get(owner) : '独立成片',
        reviewLabel(results.get(v.key) || '待审核'),
        v.duration != null ? Math.round(v.duration) + ' 秒' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      owner ? 'review/' + v.key : 'captions',
    )
    if (owner) link('project:' + owner, key, '导出版本')
  }
  for (const e of state.episodes) {
    const k = 'project:' + e.id
    add(
      k,
      '制作项目',
      e.title,
      [e.stage, e.progress].filter(Boolean).join(' · '),
      'projects/' + e.id,
    )
    if (e.topic) link(k, 'topic:' + e.topic, '选题来源')
    for (const v of byProject.get(e.project)?.exports || []) version(v, e.id)
  }
  for (const v of lib.captionVersions) version(v, v.episodeId)
  for (const fee of state.fees) {
    const k = 'fee:' + fee.id
    const amount =
      fee.actual == null ? '预估 ' + fee.estimate.toFixed(2) : '实付 ' + fee.actual.toFixed(2)
    add(
      k,
      '费用台账',
      fee.title,
      [owners.get(fee.episode), fee.status, amount + ' ' + (currency || '')].join(' · '),
      'fees/' + fee.episode,
    )
    link('project:' + fee.episode, k, '项目费用')
  }
  for (const t of state.topics) {
    const k = 'topic:' + t.id
    add(
      k,
      '选题',
      t.title,
      [t.kind + ' · ' + t.status, t.hook, t.evidence, t.source].filter(Boolean).join('\n'),
      'topics/' + t.id,
    )
    if (t.asset) link(k, 'asset:' + t.asset, '引用素材')
    if (t.reference) link(k, 'ref:' + t.reference, '参考口播')
    if (t.researchAsset) link(k, 'asset:' + t.researchAsset, '调研来源')
  }
  for (const b of all('SELECT episode,script,revision FROM storyboards')) {
    const k = 'board:' + b.episode
    add(
      k,
      '脚本分镜',
      owners.get(b.episode),
      '第 ' + b.revision + ' 版\n' + b.script,
      'projects/' + b.episode + '/board',
    )
    link('project:' + b.episode, k, '脚本分镜')
  }
  const media = new Map(lib.assets.map((a) => [a.url?.split('/').pop(), a.id]))
  for (const s of all('SELECT episode,asset,position FROM storyboard_shots ORDER BY position')) {
    if (s.asset && media.has(s.asset))
      link('board:' + s.episode, 'asset:' + media.get(s.asset), '第 ' + (s.position + 1) + ' 镜')
  }
  for (const m of state.metrics) {
    const k = 'metric:' + m.id
    add(
      k,
      '发布复盘',
      owners.get(m.episode) + ' · ' + m.window,
      [
        m.platform,
        '播放 ' + (m.plays ?? '—'),
        '完播率 ' + (m.finish == null ? '—' : m.finish + '%'),
        '作品新增关注 ' + (m.followers ?? '—'),
        m.url,
      ]
        .filter(Boolean)
        .join(' · '),
      'report/' + m.episode,
    )
    link('project:' + m.episode, k, '发布复盘')
  }
  for (const n of state.notes) {
    const k = 'note:' + n.id,
      v = 'version:' + n.version
    add(
      k,
      '修改笔记',
      n.text,
      [owners.get(n.episode), n.time + ' 秒', n.resolved ? '已处理' : '待处理'].join(' · '),
      nodes.has(v) ? 'review/' + n.version : 'projects/' + n.episode,
    )
    link(v, k, '修改笔记')
  }
  // Keep a compact snapshot of corrected cues. Never infer author identity from display names.
  for (const r of all(`WITH cues AS (
 SELECT breakdown,text,start,end,row_number() OVER w AS n,count(*) OVER (PARTITION BY breakdown) AS total
 FROM segments WINDOW w AS (PARTITION BY breakdown ORDER BY position))
 SELECT b.id,title,author,platform,duration,version,source, count(n) AS count,
 max(CASE WHEN n=1 THEN substr(text,1,180) END) AS opening,
 max(CASE WHEN n=total THEN substr(text,1,180) END) AS ending,
 max(CASE WHEN n=(total+1)/2 AND total>2 THEN substr(text,1,180) END) AS middle,
 max(CASE WHEN n=total THEN start END) AS closeAt
 FROM breakdowns b LEFT JOIN cues ON b.id=breakdown GROUP BY b.id ORDER BY created DESC`)) {
    const { id, title, ...sample } = r
    add(
      'ref:' + id,
      '口播拆解',
      title,
      [r.platform, r.author, r.opening].filter(Boolean).join(' · '),
      'breakdowns/' + id,
      { sample },
    )
  }
  for (const a of lib.assets) {
    const key = 'asset:' + a.id
    add(
      key,
      '素材',
      a.title,
      [a.type, a.desc, ...(a.categories || [])].filter(Boolean).join(' · '),
      'assets/' + a.id,
      { url: a.type === 'image' ? a.url : undefined },
    )
    for (const id of a.related || []) link(key, 'asset:' + id, '文档引用')
  }
  const reports = analyses(db)
  const sources = new Map()
  for (const { card, source } of all('SELECT * FROM knowledge_sources ORDER BY rowid')) {
    addGroup(sources, card, source)
    link('card:' + card, source, '卡片来源')
  }
  for (const { id, kind, title, body, ...fields } of all(
    'SELECT * FROM knowledge_cards ORDER BY updated DESC,rowid DESC',
  )) {
    add('card:' + id, kind, title, body, null, {
      ...fields,
      analysis: reports.get(id),
      sources: sources.get(id) || [],
    })
  }
  for (const { topic, source } of all('SELECT * FROM topic_origins'))
    link('topic:' + topic, source, '灵感来源')
  return {
    nodes: [...nodes.values()],
    edges: edges.filter(([a, b]) => nodes.has(a) && nodes.has(b)),
    kinds,
  }
}

export function saveKnowledge(db, lib, action) {
  return transaction(db, () => {
    const index = new Map(graph(db, lib).nodes.map((n) => [n.key, n]))
    const { type, key, active, kind, sources, revision } = action
    if (type === 'pin') {
      check(index.has(key) && typeof active === 'boolean', '资料不存在或已移走')
      db.prepare(
        active
          ? 'INSERT OR IGNORE INTO knowledge_pins VALUES (?)'
          : 'DELETE FROM knowledge_pins WHERE source=?',
      ).run(key)
      return { key }
    }
    check(type === 'save' && kinds.includes(kind), '请选择知识类型')
    const value = (name, max, required = true) => {
      const field = action[name]
      check(
        typeof field === 'string' && (!required || field.trim()) && field.length <= max,
        '请核对卡片内容和长度',
      )
      return field.trim()
    }
    const title = value('title', 120),
      body = value('body', 6000),
      tags = value('tags', 160, false)
    check(
      Array.isArray(sources) &&
        sources.length <= 20 &&
        new Set(sources).size === sources.length &&
        sources.every((s) => index.has(s) && s !== key),
      '来源无效、重复或超过 20 条',
    )
    if (kind === '博主蒸馏' || kind === '爆款视频蒸馏') {
      check(
        (kind === '博主蒸馏' ? sources.length >= 2 : sources.length === 1) &&
          sources.every((s) => index.get(s).sample),
        '单条视频请选择一条口播，博主请选择至少两条不同口播',
      )
    }
    check(key === undefined || typeof key === 'string', '卡片编号无效')
    const id = key === undefined ? randomUUID() : key.slice(5)
    const args = [kind, title, body, tags, Date.now(), id]
    if (key === undefined)
      db.prepare(
        'INSERT INTO knowledge_cards(kind,title,body,tags,updated,id) VALUES(?,?,?,?,?,?)',
      ).run(...args)
    else {
      const previous = index.get(key)
      check(
        !previous?.analysis ||
          (previous.kind === kind && JSON.stringify(previous.sources) === JSON.stringify(sources)),
        '分析卡的类型和样本固定，请另建蒸馏',
      )
      check(index.get(key)?.sources && Number.isSafeInteger(revision), '卡片不存在')
      check(
        db
          .prepare(
            'UPDATE knowledge_cards SET kind=?,title=?,body=?,tags=?,updated=?,revision=revision+1 WHERE id=? AND revision=?',
          )
          .run(...args, revision).changes,
        '卡片已更新，请复制修改后重新打开',
        409,
      )
      db.prepare('DELETE FROM knowledge_sources WHERE card=?').run(id)
    }
    const insert = db.prepare('INSERT INTO knowledge_sources VALUES(?,?)')
    for (const source of sources) insert.run(id, source)
    return { key: 'card:' + id }
  })
}
