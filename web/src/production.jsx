import React, { useEffect, useState } from 'react'
import { scope } from './scope'
import { useApp, Badge, Field, Modal } from './ui'
import {
  evaluateCandidate,
  evaluateDelivery,
  evaluateScript,
  localDay,
  preflight,
  rankedCandidates,
  topicDimensions,
} from '../../modules/topics/preflight.mjs'
import { buildCalibration } from '../../modules/analytics/calibration.mjs'
import './production.css'

export function latestScoreFor(s, topicId) {
  return (s.topicScores || []).find((x) => x.topic === topicId) || null
}

function topicResearch(s, topic) {
  if (!topic?.researchAsset) return null
  return s.research.find(
    (r) => r.asset === topic.researchAsset && r.position === topic.researchPosition,
  )
}

function formatScoreSummary(result, row) {
  return [
    'V2 评分 ' + result.score + '（' + result.grade + ' 级 · ' + result.action + '）',
    row.grade ? '证据等级 ' + row.grade : '',
    ...topicDimensions.map((d) => d.label + ' ' + row[d.key]),
  ]
    .filter(Boolean)
    .join(' · ')
}

function buildInitialValues(row) {
  if (!row) return {}
  const next = {
    title: (row.title || '').slice(0, 90),
    source_url: row.source_url || '',
    grade: (row.version === 'v2' ? row.evidence_grade : row.grade) || '',
    format: row.format || '',
    material_ready: row.material_ready ? '1' : '0',
    quota_approved: row.quota_approved ? '1' : '0',
    banned: Boolean(row.banned),
    note: row.note || '',
    quota: row.needs_quota == null ? '' : String(Number(Boolean(row.needs_quota))),
    collected: row.collected || '',
  }
  for (const d of topicDimensions) {
    if (row[d.key] != null) next[d.key] = String(row[d.key])
  }
  return next
}

function scoreForm(values, set, previous) {
  const field = (name) => ({
    value: values[name] ?? '',
    onChange: (e) => {
      const reset = ['source_url', 'collected'].includes(name)
        ? { material_ready: '0', quota_approved: '0' }
        : {}
      set({ ...values, ...reset, [name]: e.target.value })
    },
  })
  const row = {
    title: values.title || '',
    source_url: values.source_url?.trim() || '',
    grade: values.grade || '',
    collected: values.collected || null,
    format: previous?.format === 'A' ? 'A' : values.format || null,
    material_ready: values.material_ready === '1',
    banned: Boolean(values.banned || previous?.banned),
    needs_quota: previous?.needs_quota ? 1 : values.quota ? Number(values.quota) : null,
    quota_approved: values.quota_approved === '1',
    score_version: 2,
  }
  for (const d of topicDimensions) {
    row[d.key] = values[d.key] ? Number(values[d.key]) : null
  }
  const { title, grade, ...inputs } = row
  return {
    field,
    row,
    result: evaluateCandidate(row),
    scorePayload: { ...inputs, evidence_grade: grade || null, note: values.note || '' },
  }
}

function EvidenceFields({ field, row, quotaRequired }) {
  return (
    <>
      <label>
        原始链接或台账编号
        <input
          {...field('source_url')}
          placeholder="https://… 或 ledger:YYYY-MM-DD"
          maxLength={900}
        />
      </label>
      <label>
        采集日期（14 天内有效）
        <input type="date" {...field('collected')} max={localDay()} />
      </label>
      <div className="catalog-bar">
        <select {...field('grade')} aria-label="证据等级">
          <option value="">证据等级</option>
          {['A', 'B', 'C'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select
          {...field('quota')}
          value={row.needs_quota ?? ''}
          disabled={quotaRequired}
          aria-label="消耗额度"
        >
          <option value="">消耗额度</option>
          <option value="0">无需额度</option>
          <option value="1">需要额度</option>
        </select>
      </div>
      {row.format === 'A' && (
        <label>
          A 类素材核实
          <select {...field('material_ready')}>
            <option value="0">待核实</option>
            <option value="1">已核实素材可用</option>
          </select>
        </label>
      )}
      {row.needs_quota === 1 && (
        <label>
          额度确认（只记录，不扣费）
          <select {...field('quota_approved')}>
            <option value="0">待确认</option>
            <option value="1">我已确认可用额度</option>
          </select>
        </label>
      )}
    </>
  )
}

export function ScriptCheck({ initial = '', name = '', asset = '' }) {
  const { s, edit } = useApp()
  const [title, setTitle] = useState((name || '').slice(0, 90)),
    [text, setText] = useState(initial),
    [tags, setTags] = useState('')
  const evaluation = evaluateScript({ title, text, tags, options: s.options })
  const result = evaluation.preflight
  return (
    <details className="production-tools">
      <summary>口播预检与开头备选</summary>
      <div className="tool-fields">
        <label>
          标题
          <input
            placeholder="填写拟发布标题"
            maxLength={90}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          口播与字幕
          <textarea
            placeholder="每行一句。会从原稿中选出首句、数据句和提问句。"
            rows={5}
            value={text}
            maxLength={12000}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <label>
          话题
          <input
            placeholder="#话题一 #话题二"
            value={tags}
            maxLength={300}
            onChange={(e) => setTags(e.target.value)}
          />
        </label>
      </div>
      <div className="score-summary">
        <strong>
          脚本规则初评 {evaluation.score ?? '—'}
          {evaluation.grade ? ' · ' + evaluation.grade + ' 级' : ''}
        </strong>
        <div className="score-dims">
          {evaluation.dims.map((d) => (
            <span key={d.key}>
              {d.label}（{d.weight}%）<b>{d.score}</b>
            </span>
          ))}
        </div>
        <small>
          标题评价已归入脚本阶段。规则初评仅检查结构、数字/提问线索与账号规范，不替代人工判断。
        </small>
      </div>
      <small>
        {result.chars} 字 · {result.lines} 行。按本账号创作规则预检，发布前需复核。此处为临时草稿。
      </small>
      <div className="tool-result">
        {[...evaluation.notes, ...result.issues].filter(Boolean).join('\n') ||
          '未发现已知的文案问题。'}
      </div>
      {result.hooks.length > 0 && (
        <>
          <strong>用原稿中的一句开头</strong>
          {result.hooks.map((h) => (
            <div className="catalog-pair" key={h}>
              <span>{h}</span>
              <button
                className="soft"
                disabled={!title.trim() || h.length > 240}
                onClick={() =>
                  edit({
                    title,
                    asset,
                    budget: 0,
                    hook: h,
                    evidence: [tags, text].filter(Boolean).join('\n').slice(0, 1500),
                  })
                }
              >
                带入新选题
              </button>
            </div>
          ))}
          <small>
            先填标题。选题开头最多 240 字，证据栏带入话题及原稿共 1500 字以内，保存后进入选题池。
          </small>
        </>
      )}
    </details>
  )
}

function RubricGuide() {
  return (
    <details className="rubric-guide">
      <summary>查看各维度评分标准（V2 试行）</summary>
      <div className="rubric-list">
        {topicDimensions.map((d) => (
          <div key={d.key}>
            <strong>
              {d.label} · {d.weight}%{d.min != null ? ' · 门槛 ≥' + d.min : ''}
            </strong>
            <small>{d.question}</small>
            <ul>
              {d.rubric.map(([range, desc]) => (
                <li key={range}>
                  <b>{range}</b>：{desc}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  )
}

function ScoreCard({ seed, clearSeed, open, onToggle }) {
  const { s, edit, refresh, notify } = useApp()
  const [values, set] = useState(() => buildInitialValues(seed))
  const [targetTopic, pickTopic] = useState('')
  const [saving, setSaving] = useState(false)

  const candidates = (s.topics || []).filter((t) => t.status === '候选')
  const previous =
    latestScoreFor(s, targetTopic) ??
    topicResearch(
      s,
      candidates.find((t) => t.id === targetTopic),
    )
  const research = seed && !seed.demo ? { asset: seed.asset, position: seed.position } : undefined
  const requirements = {
    format: seed?.format === 'A' ? 'A' : previous?.format,
    needs_quota: Boolean(seed?.needs_quota || previous?.needs_quota),
    banned: seed?.banned || previous?.banned,
  }
  const { field, row, result, scorePayload } = scoreForm(values, set, requirements)

  async function saveExisting() {
    if (!targetTopic || result.score == null) return
    setSaving(true)
    try {
      const res = await fetch(scope + '/api/topic-scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...scorePayload, research, topic: targetTopic }),
      })
      const data = await res.json()
      if (!res.ok) throw Error(data.error)
      await refresh(true)
      notify('已保存 V2 评分快照（' + data.grade + ' 级 · ' + data.total + '）')
    } catch (e) {
      notify(e.message, true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="scorecard" open={open} onToggle={(e) => onToggle?.(e.currentTarget.open)}>
      <summary>试评新选题（V2）</summary>
      <div className="tool-fields">
        {seed && (
          <p className="helper">
            {seed.demo && '演示样例仅供试评。'}已带入「{seed.title}
            」的共有字段。请补充「账号匹配」和「涨粉潜力」，并核对时效与来源。
          </p>
        )}
        <label>
          选题名称
          <input {...field('title')} maxLength={90} />
        </label>
        <EvidenceFields field={field} row={row} quotaRequired={requirements.needs_quota} />
        <RubricGuide />
        <small>
          按 0–100 填写 8 项 V2 维度。核心门槛：需求 ≥60、账号匹配 ≥60、内容价值 ≥50、原创差异化
          ≥50；且需来源有效、证据 A/B、素材和额度要求已核实、综合分 ≥60（C 级储备以上）。
        </small>
        <div className="dimensions">
          {topicDimensions.map((d) => (
            <label key={d.key} title={d.question}>
              <span>
                {d.label}
                <small className="dim-meta">
                  {d.weight}%{d.min != null ? ' · ≥' + d.min : ''}
                </small>
              </span>
              <input type="number" min="0" max="100" {...field(d.key)} />
            </label>
          ))}
        </div>
        <label>
          评分依据 / 备注
          <input {...field('note')} maxLength={500} placeholder="可选，记录打分理由以便复盘校准" />
        </label>
        <div className="score-result">
          <strong>
            V2 加权分 {result.score ?? '—'}
            {result.flags.length > 0 && result.grade ? ' · ' + result.grade + ' 级' : ''} ·{' '}
            {result.label}
          </strong>
          {result.gateFailures.length > 0 && (
            <small className="warn-text">
              未过核心门槛：{result.gateFailures.join('、')}（即使总分高也需先处理）
            </small>
          )}
        </div>
        {open && !seed?.demo && candidates.length > 0 && (
          <div className="catalog-bar">
            <select
              aria-label="关联已有候选选题"
              value={targetTopic}
              onChange={(e) => {
                pickTopic(e.target.value)
                set({ ...values, material_ready: '0', quota_approved: '0' })
              }}
            >
              <option value="">选择已有候选选题保存评分…</option>
              {candidates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="soft"
              disabled={saving || !targetTopic || result.score == null}
              onClick={saveExisting}
            >
              {saving ? '保存中…' : '保存评分快照'}
            </button>
          </div>
        )}
        <div className="actions">
          <button
            type="button"
            className="soft"
            onClick={() => {
              set({})
              pickTopic('')
              clearSeed?.()
            }}
          >
            清空试评
          </button>
          <button
            type="button"
            disabled={seed?.demo || !row.title.trim() || !result.eligible}
            onClick={() =>
              edit({
                title: row.title,
                budget: 0,
                source: row.source_url,
                evidence: formatScoreSummary(result, row),
                pendingScore: scorePayload,
                research,
              })
            }
          >
            用试评结果新建选题
          </button>
        </div>
      </div>
    </details>
  )
}

export function TopicScorePanel({ topic }) {
  const { s, refresh, notify } = useApp()
  const latest = latestScoreFor(s, topic.id)
  const initial = latest ?? topicResearch(s, topic)
  const [values, set] = useState(() =>
    buildInitialValues({
      ...initial,
      source_url: initial?.source_url ?? topic.source,
    }),
  )
  const [saving, setSaving] = useState(false)
  const { field, row, result, scorePayload } = scoreForm(values, set, initial)

  async function save() {
    if (result.score == null) return
    setSaving(true)
    try {
      const res = await fetch(scope + '/api/topic-scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...scorePayload, topic: topic.id }),
      })
      const data = await res.json()
      if (!res.ok) throw Error(data.error)
      await refresh(true)
      notify('已保存选题评分快照（' + data.grade + ' 级 · ' + data.total + '）')
    } catch (e) {
      notify(e.message, true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="production-tools">
      <summary>
        V2 选题评分
        {latest ? ' · ' + latest.grade + ' 级 ' + latest.total + ' 分' : ' · 未评分'}
      </summary>
      <div className="tool-fields">
        <EvidenceFields field={field} row={row} quotaRequired={Boolean(initial?.needs_quota)} />
        <div className="dimensions">
          {topicDimensions.map((d) => (
            <label key={d.key} title={d.question}>
              <span>
                {d.label}
                <small className="dim-meta">
                  {d.weight}%{d.min != null ? ' · ≥' + d.min : ''}
                </small>
              </span>
              <input type="number" min="0" max="100" {...field(d.key)} />
            </label>
          ))}
        </div>
        <label>
          评分备注
          <input {...field('note')} maxLength={500} placeholder="可选，记录打分依据" />
        </label>
        <strong>
          {result.score ?? '—'}
          {result.flags.length > 0 && result.grade ? ' · ' + result.grade + ' 级' : ''} ·{' '}
          {result.label}
        </strong>
        <div className="actions">
          <button
            type="button"
            className="soft"
            disabled={saving || result.score == null}
            onClick={save}
          >
            {saving ? '保存中…' : latest ? '更新评分快照' : '保存评分快照'}
          </button>
        </div>
      </div>
    </details>
  )
}

export function Screening() {
  const { s, edit } = useApp()
  const [sample, select] = useState(false)
  const [seed, setSeed] = useState(null)
  const [cardOpen, setCardOpen] = useState(false)
  const examples = s.production?.examples || []
  const rows = rankedCandidates(
    sample ? examples.map((x) => ({ ...x, batch: '候选' })) : s.research || [],
  )

  return (
    <details className="production-tools">
      <summary>候选评分与证据核对（V2）</summary>
      <p className="helper">
        V2 试行权重：需求 20%，账号匹配、情绪传播、内容价值、原创差异化各 15%，涨粉潜力
        10%，时效趋势和互动潜力各 5%。核心门槛：需求 ≥60、账号匹配 ≥60、价值 ≥50、差异化
        ≥50。分级：S（90+）优先制作，A（80+）进入候选，B（70+）优化复评，C（60+）选题储备，D（&lt;60）暂不投入。历史数据保留旧口径并提示补评。
      </p>
      <ScoreCard
        key={seed ? [seed.demo, seed.asset, seed.position].join('-') : 'new'}
        seed={seed}
        clearSeed={() => setSeed(null)}
        open={cardOpen}
        onToggle={setCardOpen}
      />
      {!!examples.length && (
        <div className="catalog-bar">
          <select
            aria-label="评分数据来源"
            value={sample ? 'sample' : 'history'}
            onChange={(e) => {
              setSeed(null)
              select(e.target.value === 'sample')
            }}
          >
            <option value="history">历史候选</option>
            <option value="sample">工具样例 · 仅供演示</option>
          </select>
        </div>
      )}
      {sample && !rows.length && <p>没有样例</p>}
      {!sample && rows.length > 0 && <h4>历史候选 · 需按 V2 补评并核实</h4>}
      <div className="history-items">
        {rows.map(({ row, score, grade, label, manual, legacy, eligible, flags }, i) => (
          <article className="screening" key={row.asset + '-' + row.position}>
            <div className="screening-head">
              <strong>{row.title}</strong>
              <Badge tone={eligible ? 'green' : 'amber'}>
                {manual ? '预置分' : legacy ? '旧口径' : 'V2'}
                {grade ? ' · ' + grade : ''}
              </Badge>
            </div>
            <p>
              {manual ? '原表预置分' : legacy ? '历史加权分' : 'V2 加权分'} {score ?? '—'} · {label}
            </p>
            <small>
              {row.collected || '演示'} · 证据 {row.grade || '未知'}
            </small>
            <div className="actions">
              <button
                type="button"
                className="soft"
                onClick={() => {
                  setSeed({ ...row, demo: sample })
                  setCardOpen(true)
                }}
              >
                按 V2 补评
              </button>
              {!sample && eligible && flags.length === 0 && i < 3 && (
                <button
                  type="button"
                  className="soft"
                  onClick={() =>
                    edit({
                      title: (row.title || '').slice(0, 90),
                      budget: 0,
                      source: row.source_url,
                      asset: row.asset,
                      research: { asset: row.asset, position: row.position },
                      evidence:
                        (row.collected || '') +
                        ' 评分 ' +
                        score +
                        '（' +
                        grade +
                        ' 级），使用前需重新核实热度和来源',
                    })
                  }
                >
                  引用待复核选题
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
    </details>
  )
}

export function DeliveryCheck({ version, openCount = 0 }) {
  const { s } = useApp()
  const result = evaluateDelivery({ version, openCount, options: s.options })
  return (
    <details className="production-tools">
      <summary>
        成片交付评分 · {result.score} 分（{result.grade} 级 · {result.action}）
      </summary>
      <div className="score-dims">
        {result.dims.map((d) => (
          <span key={d.key}>
            {d.label}（{d.weight}%）<b>{d.score}</b>
          </span>
        ))}
      </div>
      {result.blockers.length > 0 && (
        <p className="helper">待处理：{result.blockers.join(' · ')}</p>
      )}
      {result.warnings.length > 0 && <p className="helper">提醒：{result.warnings.join(' · ')}</p>}
      <small>检查分辨率、帧率、音轨、字幕和未处理的笔记。请亲自审片，定稿和发布分别确认。</small>
    </details>
  )
}

export function CalibrationPanel() {
  const { s } = useApp()
  const report = buildCalibration({
    topics: s.topics,
    episodes: s.episodes,
    topicScores: s.topicScores || [],
    metrics: s.metrics,
  })
  return (
    <details className="production-tools">
      <summary>
        评分校准回测 · 已评 {report.scoredTopics} 个选题 · 匹配 {report.matchedWorks} 条作品 ·{' '}
        {report.observationCount} 条观察记录
      </summary>
      <p className="helper">
        仅用创建项目时锁定的 V2 评分。每个项目在同一窗口取最近更新的一条记录。各指标至少需要 5
        个有效样本才能计算相关性。
      </p>
      {!report.windows.length ? (
        <small>
          暂无可回测数据。先为候选选题保存 V2 评分，并在作品发布后按相同观察窗口记录播放与新增关注。
        </small>
      ) : (
        <div className="calibration-list">
          {report.windows.map((w) => (
            <div className="calibration-window" key={w.window}>
              <div className="screening-head">
                <strong>窗口 {w.window}</strong>
                <Badge tone={w.sufficient ? 'green' : 'amber'}>
                  {w.sampleCount} 条作品 · {w.sufficient ? '有指标达标' : '样本不足'}
                </Badge>
              </div>
              <small>
                有效样本 · 播放 {w.validCounts.plays} · 完播 {w.validCounts.finish} · 千播涨粉{' '}
                {w.validCounts.per1k}
              </small>
              <div className="score-dims">
                <span>
                  S/A 高分（{w.highTier.count} 条）均播 <b>{w.highTier.avgPlays ?? '—'}</b> · 完播{' '}
                  <b>{w.highTier.avgFinish != null ? w.highTier.avgFinish + '%' : '—'}</b> ·
                  千播涨粉 <b>{w.highTier.avgPer1k ?? '—'}</b>
                </span>
                <span>
                  B/C/D（{w.restTier.count} 条）均播 <b>{w.restTier.avgPlays ?? '—'}</b> · 完播{' '}
                  <b>{w.restTier.avgFinish != null ? w.restTier.avgFinish + '%' : '—'}</b> ·
                  千播涨粉 <b>{w.restTier.avgPer1k ?? '—'}</b>
                </span>
              </div>
              {w.highPlayLowFollow.length > 0 && (
                <small>高播放低涨粉：{w.highPlayLowFollow.map((x) => x.title).join('、')}</small>
              )}
              {w.sufficient && w.correlations.length > 0 && (
                <div className="corr-grid">
                  {w.correlations.map((c) => (
                    <span key={c.key}>
                      {c.label}：播放 {c.plays ?? '—'} / 完播 {c.finish ?? '—'} / 涨粉{' '}
                      {c.per1k ?? '—'}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </details>
  )
}

function time(ms) {
  const n = Math.floor(ms / 1000)
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
export function duration(rows, now = Date.now()) {
  let last = 0,
    total = 0,
    overlap = false
  for (const x of [...rows].sort((a, b) => a.started - b.started)) {
    const end = x.ended ?? now
    if (x.started < last && end > x.started) overlap = true
    total += Math.max(0, end - Math.max(x.started, last))
    last = Math.max(last, end)
  }
  return { total, overlap }
}
function localClock(ms) {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, -1)
}
export function WorkClock({ episode }) {
  const { s, refresh, notify } = useApp()
  const { sessions, stages } = s.production
  const [fix, editTime] = useState(null)
  const mine = sessions.filter((r) => r.episode === episode.id)
  const active = mine.find((r) => r.ended == null)
  const [stage, pick] = useState(stages[0]),
    [now, tick] = useState(Date.now),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!active) return
    tick(Date.now())
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active?.id])
  async function update(event) {
    event.preventDefault()
    if (busy) return
    const request = fix
      ? {
          episode: episode.id,
          ...(fix.ended == null ? { stop: fix.id } : { correct: fix.id, prior: fix.ended }),
          ended: Date.parse(new FormData(event.currentTarget).get('ended')),
        }
      : { episode: episode.id, stage, stop: active?.id }
    setBusy(true)
    try {
      for (;;) {
        const res = await fetch(scope + '/api/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        })
        const data = await res.json()
        if (res.ok) break
        if (res.status !== 409 || !data.code || request.replace) throw Error(data.error)
        if (!window.confirm(data.error)) return
        request.replace = data.code
      }
      notify(fix || active ? '已记录本次用时' : '已开始计时')
      editTime(null)
    } catch (e) {
      notify(e.message, true)
    } finally {
      await refresh(true)
      setBusy(false)
    }
  }
  const { total, overlap } = duration(mine, now)
  return (
    <details className="production-tools" open={!!active}>
      <summary>
        环节计时 · {active ? active.stage + ' 进行中' : '累计'}{' '}
        {time(active ? Math.max(0, now - active.started) : total)}
      </summary>
      <div className="catalog-bar">
        <select
          aria-label="当前工作环节"
          disabled={busy || !!active}
          value={active?.stage || stage}
          onChange={(e) => pick(e.target.value)}
        >
          {stages.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <button className="soft" disabled={busy} onClick={update}>
          {active ? '结束计时' : '开始计时'}
        </button>
      </div>
      <small>累计计时 {time(total)} · 切换账号或关闭窗口后继续计时。</small>
      {overlap && <p className="helper">历史时段有重叠，请核对。累计用时已去重。</p>}
      {fix && (
        <Modal title="核对结束时间" close={() => editTime(null)}>
          <form onSubmit={update}>
            <p>
              {fix.stage} · 开始于 {new Date(fix.started).toLocaleString()}
            </p>
            <Field
              name="ended"
              label="实际结束时间"
              type="datetime-local"
              required
              step="0.001"
              min={localClock(fix.started)}
              value={localClock(fix.ended ?? Date.now())}
            />
            <footer>
              <button className="primary" disabled={busy}>
                保存结束时间
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {mine.map((x) => (
        <p key={x.id}>
          {x.stage} · {new Date(x.started).toLocaleString()} ·{' '}
          {time(Math.max(0, (x.ended ?? now) - x.started))}
          <button className="link" disabled={busy} onClick={() => editTime(x)}>
            核对结束时间
          </button>
        </p>
      ))}
    </details>
  )
}

export function ImportedTiming() {
  const { s } = useApp()
  const { events = [], samples = [] } = s.production || {}
  if (!events.length && !samples.length) return null
  return (
    <details className="production-tools">
      <summary>
        工具计时与导出实测 · {events.length} 条事件 · {samples.length} 次导出
      </summary>
      <p className="helper">保留原记录的时间。缺少配对事件时不推算工时。</p>
      {events.map((x) => (
        <p key={x.asset + x.position}>
          {x.recorded.replace('T', ' ')} · {x.production} · {x.stage} · {x.event}
        </p>
      ))}
      {samples.map((x) => (
        <p key={x.asset + x.run}>
          第 {x.run} 次 · {x.seconds} 秒 · {x.frames} 帧 · {(x.bytes / 1048576).toFixed(2)} MiB ·{' '}
          {x.result}
        </p>
      ))}
    </details>
  )
}

export function Markers({ asset }) {
  const { s } = useApp()
  const [rows, load] = useState(null),
    [error, warn] = useState(''),
    [url, pick] = useState('')
  const video = React.useRef()
  useEffect(() => {
    const ctrl = new AbortController()
    fetch(scope + '/api/assets/' + asset.id + '/markers', { signal: ctrl.signal })
      .then((r) => r.json())
      .then((v) => {
        if (!Array.isArray(v)) throw Error(v.error)
        load(v)
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) warn(e.message)
      })
    return () => ctrl.abort()
  }, [asset.id])
  const inputs = [
    ...s.projects.flatMap((p) => p.exports),
    ...s.captionVersions,
    ...s.assets.filter((a) => a.format === 'mp4'),
  ]
  const text = rows
    ?.filter((x) => x.kind === '字幕')
    .map((x) => x.label.replaceAll('**', ''))
    .join('\n')
  return (
    <>
      <div className="production-tools">
        <strong>时间点对照 · {rows?.length ?? '…'} 条</strong>
        {error && <p role="alert">{error}</p>}
        <div className="catalog-bar">
          <select aria-label="对照视频" value={url} onChange={(e) => pick(e.target.value)}>
            <option value="">选择本账号视频，按时间点定位</option>
            {inputs.map((v) => (
              <option key={v.url} value={v.url}>
                {v.title}
              </option>
            ))}
          </select>
        </div>
        {url && (
          <div className="viewer">
            <video ref={video} src={url} controls playsInline />
          </div>
        )}
        <div className="history-items">
          {rows?.map((x, i) => (
            <div className="catalog-pair" key={i}>
              <button
                className="soft"
                disabled={!url}
                onClick={() => {
                  const v = video.current
                  if (!v || !(v.duration > x.start)) {
                    warn('请等待视频加载或检查时间点是否超出该片时长')
                    return
                  }
                  warn('')
                  v.pause()
                  v.currentTime = x.start
                }}
              >
                {x.start.toFixed(2)}–{x.end.toFixed(2)} 秒
              </button>
              <span>
                {x.kind} · {x.label}
              </span>
            </div>
          ))}
        </div>
      </div>
      {text && <ScriptCheck initial={text} asset={asset.id} />}
    </>
  )
}
