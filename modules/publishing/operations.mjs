import { check } from '../input.mjs'
import { randomUUID } from 'node:crypto'
import { episodeVersion, publicationPhases, isArchived, isCover } from '../topics/records.mjs'

function text(value = '', limit = 60) {
  check(typeof value === 'string' && value.trim().length <= limit, '请核对文字长度')
  return value.trim()
}
function instant(value) {
  check(
    typeof value === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)),
    '请填写有效时间和时区',
  )
  return Date.parse(value)
}
export function operations(db) {
  return {
    publications: db.all('SELECT * FROM publications ORDER BY updated DESC,rowid DESC'),
    watches: db.all('SELECT * FROM watches ORDER BY coalesce(deferred,due),id'),
    briefs: db.all('SELECT * FROM briefs'),
  }
}
export function updateOperations(db, find, a, lib, options) {
  const now = Date.now()
  if (a.type === 'watch') {
    const w = db.get('SELECT * FROM watches WHERE id=?', text(a.id))
    check(w && !w.metric, '观察已记录或不存在')
    check(['skip', 'resume', 'defer'].includes(a.mode), '请选择复盘操作')
    const until = a.mode === 'defer' ? instant(a.until) : null
    if (until != null) check(until > Math.max(now, w.due), '延后时间须晚于原定时间和现在')
    db.run('UPDATE watches SET deferred=?, skipped=? WHERE id=?', until, Number(a.mode === 'skip'), w.id)
    return
  }
  const e = find('episodes', 'id=?', a.episode)
  check(e, '请选择当前账号的项目')
  if (a.type === 'brief') {
    db.insert('briefs', { episode: e.id }, { body: text(a.body, 3000) })
    return
  }
  const old = a.id == null ? null : db.get('SELECT * FROM publications WHERE id=?', text(a.id))
  check(
    a.id == null || (old && old.episode === e.id && old.version === a.version),
    '记录或版本不匹配，请重新选择定稿',
  )
  const v = episodeVersion(lib, e, a.version)
  const review = find('reviews', 'version=? AND episode=?', a.version, e.id)
  const phase = a.phase
  check(publicationPhases.includes(phase), '请选择状态')
  const published = phase === '已发布'
  check(old?.phase !== '已发布' || published, '已发布记录请更正，不能撤销观察历史')
  const disabled = isArchived(phase)
  if (!(old && disabled)) {
    check(v && review?.result === '通过', '请先核对对应版本并定稿')
    check(!old || old.approval === review.id || a.reconfirmed === true, '定稿已变更，请重新核对本版', 409)
  }
  const platform = text(a.platform)
  check(platform || disabled, '请填写目标平台')
  const planned = a.planned ? instant(a.planned) : null
  const cover = text(a.cover, 128)
  if (cover && !(old && disabled))
    check(
      cover === 'version' ? v.cover : lib.assets.some((x) => x.id === cover && isCover(x)),
      '封面不属于当前账号或已失效',
    )
  const id = old?.id ?? randomUUID()
  let url = null,
    at = null
  if (published) {
    check(a.confirmed === true, '请本人核实实际发布结果')
    url = text(a.url, 500)
    let target
    try {
      target = new URL(url)
    } catch {}
    check(
      target && ['http:', 'https:'].includes(target.protocol) && !target.username && !target.password,
      '请填写作品链接',
    )
    at = instant(a.published)
    check(at <= now, '实际发布不能晚于现在')
    check(!db.get('SELECT 1 FROM publications WHERE url=? AND id<>?', url, id), '此链接已有发布记录', 409)
    for (const w of db.all('SELECT * FROM watches WHERE publication=? AND metric IS NOT NULL', id)) {
      check(w.captured >= at, '发布时间晚于已有观察，请核对实际时间')
      check(
        !db.get(
          'SELECT 1 FROM metrics WHERE episode=? AND window=? AND url=? AND id<>?',
          e.id,
          w.window,
          url,
          w.metric,
        ),
        '新链接与已有复盘冲突',
        409,
      )
      db.run('UPDATE metrics SET url=?,platform=? WHERE id=?', url, platform, w.metric)
    }
  }
  db.insert(
    'publications',
    { id, episode: e.id, version: a.version },
    {
      approval: old && disabled ? old.approval : review.id,
      platform,
      phase,
      copy: text(a.copy, 3000),
      cover,
      planned,
      published: at,
      url,
      updated: now,
    },
  )
  if (!published) return
  const windows =
    old?.phase === '已发布'
      ? db.all('SELECT window FROM watches WHERE publication=?', id).map((x) => x.window)
      : options.windows
  for (const window of windows) {
    const due = at + parseInt(window, 10) * 3600000
    db.run(
      `INSERT INTO watches(id,publication,window,due) VALUES(?,?,?,?)
       ON CONFLICT(publication,window) DO UPDATE SET due=excluded.due,
       deferred=CASE WHEN deferred>excluded.due THEN deferred END`,
      randomUUID(),
      id,
      window,
      due,
    )
  }
}

// Inside the same transaction as the metric upsert. Never infer a release from its URL alone.
export function linkObservation(db, a, row) {
  const bound = db.get('SELECT id FROM watches WHERE metric=?', row.id)
  if (!a.watch && !bound) return
  const w = db.get(
    `SELECT w.*,p.url,p.platform,p.episode,p.published FROM watches w
 JOIN publications p ON w.publication=p.id WHERE w.id=?`,
    text(a.watch ?? bound.id),
  )
  check(
    w &&
      (!bound || bound.id === w.id) &&
      w.episode === row.episode &&
      w.url === row.url &&
      w.platform === row.platform &&
      w.window === row.window,
    '请从原发布记录核对项目、链接、平台和窗口',
  )
  check(!w.metric || w.metric === row.id, '该窗口已记录', 409)
  const captured = a.captured ? instant(a.captured) : (w.captured ?? Date.now())
  check(captured >= w.published && captured <= Date.now(), '采集时间应在实际发布后且不晚于现在')
  db.run('UPDATE watches SET metric=?,captured=?,skipped=0,deferred=NULL WHERE id=?', row.id, captured, w.id)
}
