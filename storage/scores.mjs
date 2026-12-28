import { randomUUID } from 'node:crypto'
import { evaluateCandidate, topicDimensions } from '../modules/topics/preflight.mjs'

function bad(message) {
  return Object.assign(Error(message), { status: 400 })
}

function decode(row) {
  return {
    ...row,
    needs_quota: row.needs_quota == null ? null : Boolean(row.needs_quota),
    eligible: Boolean(row.eligible),
    flags: JSON.parse(row.flags),
  }
}

export function listTopicScores(db) {
  return db
    .prepare('SELECT * FROM topic_scores ORDER BY created DESC, rowid DESC')
    .all()
    .map(decode)
}

export function saveTopicScore(db, input) {
  if (!input || typeof input !== 'object') throw bad('评分参数无效')
  const topicId = typeof input.topic === 'string' ? input.topic.trim() : ''
  if (!topicId) throw bad('请选择要评分的选题')
  const topic = db.prepare('SELECT id, source FROM topics WHERE id=?').get(topicId)
  if (!topic) throw bad('选题不存在或不属于当前账号')

  const dims = {}
  for (const d of topicDimensions) {
    const raw = input[d.key]
    if (raw == null || raw === '') throw bad('请填写完整的 8 项 V2 评分：' + d.label)
    const num = Number(raw)
    if (!Number.isFinite(num) || num < 0 || num > 100)
      throw bad(d.label + ' 分值须在 0 到 100 之间')
    dims[d.key] = Math.round(num * 10) / 10
  }

  const evidenceGrade =
    input.evidence_grade === undefined || input.evidence_grade === null || input.evidence_grade === ''
      ? null
      : String(input.evidence_grade)
  if (evidenceGrade !== null && !['A', 'B', 'C'].includes(evidenceGrade))
    throw bad('证据等级应为 A、B 或 C')

  let needsQuota = null
  if (input.needs_quota === true || input.needs_quota === 1 || input.needs_quota === '1')
    needsQuota = 1
  else if (input.needs_quota === false || input.needs_quota === 0 || input.needs_quota === '0')
    needsQuota = 0
  else if (input.needs_quota !== undefined && input.needs_quota !== null && input.needs_quota !== '')
    throw bad('额度选项无效')

  const sourceUrl =
    typeof input.source_url === 'string' && input.source_url.trim()
      ? input.source_url.trim()
      : topic.source || ''

  const note =
    typeof input.note === 'string' ? input.note.trim().slice(0, 500) : ''

  const result = evaluateCandidate({
    ...dims,
    score_version: 2,
    source_url: sourceUrl,
    grade: evidenceGrade,
    needs_quota: needsQuota,
    quota_approved: input.quota_approved === true,
    format: input.format || null,
    material_ready: input.material_ready === true,
    collected: input.collected || null,
  })

  if (result.score == null || !result.grade) throw bad('评分计算失败，请检查各维度分值')

  const id = randomUUID()
  const created = new Date().toISOString()
  db.prepare(
    `INSERT INTO topic_scores (
      id, topic, created, version,
      demand, fit, emotion, value, differentiation, growth, timeliness, interaction,
      total, grade, evidence_grade, needs_quota, eligible, flags, note
    ) VALUES (?, ?, ?, 'v2', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    topic.id,
    created,
    dims.demand,
    dims.fit,
    dims.emotion,
    dims.value,
    dims.differentiation,
    dims.growth,
    dims.timeliness,
    dims.interaction,
    result.score,
    result.grade,
    evidenceGrade,
    needsQuota,
    result.eligible ? 1 : 0,
    JSON.stringify(result.flags),
    note || null,
  )

  return decode(db.prepare('SELECT * FROM topic_scores WHERE id=?').get(id))
}
