import React, { useEffect, useState } from 'react'
import { scope } from './scope'
import { useApp } from './ui'
import { scores } from './research'
import { evaluateCandidate, preflight, rankedCandidates } from '../../modules/topics/preflight.mjs'
import './production.css'

export function ScriptCheck({ initial = '', name = '', asset = '' }) {
  const { s, edit } = useApp()
  const [title, setTitle] = useState((name || '').slice(0, 90)),
    [text, setText] = useState(initial),
    [tags, setTags] = useState('')
  const branded = s.account.preset === 'molicat'
  const result = preflight({ title, text, tags, branded })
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
      <small>
        {result.chars} 字 · {result.lines} 行。
        {branded ? '按账号内部习惯提示，发布前需复核。' : '本地预检，仅供参考。'}此处为临时草稿。
      </small>
      <div className="tool-result">{result.issues.join('\n') || '未发现已知的文案问题。'}</div>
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
function ScoreCard() {
  const { edit } = useApp()
  const [values, set] = useState({})
  const field = (name) => ({
    value: values[name] ?? '',
    onChange: (e) => set({ ...values, [name]: e.target.value }),
  })
  const row = { ...values, needs_quota: values.quota ? Number(values.quota) : null }
  for (const key of Object.keys(scores)) row[key] = values[key] ? Number(values[key]) : null
  const result = evaluateCandidate(row)
  return (
    <details className="scorecard">
      <summary>试评新选题</summary>
      <div className="tool-fields">
        <label>
          选题名称
          <input {...field('title')} maxLength={90} />
        </label>
        <label>
          原始链接或台账编号
          <input
            {...field('source_url')}
            placeholder="https://… 或 ledger:YYYY-MM-DD"
            maxLength={900}
          />
        </label>
        <div className="catalog-bar">
          <select {...field('grade')} aria-label="证据等级">
            <option value="">证据等级</option>
            {['A', 'B', 'C'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <select {...field('quota')} aria-label="消耗额度">
            <option value="">消耗额度</option>
            <option value="0">无需额度</option>
            <option value="1">需要额度</option>
          </select>
        </div>
        <small>
          请按 0 至 100 分逐项填写。只允许来源有效、证据自评 A 或 B、无需额度且总分达到 65
          的草稿从此处带入。评分不会核实链接内容。
        </small>
        <div className="dimensions">
          {Object.entries(scores).map(([key, name]) => (
            <label key={key}>
              {name}
              <input type="number" min="0" max="100" {...field(key)} />
            </label>
          ))}
        </div>
        <strong>
          加权分 {result.score ?? '—'} · {result.label}
        </strong>
        <div className="actions">
          <button className="soft" onClick={() => set({})}>
            清空试评
          </button>
          <button
            disabled={!row.title?.trim() || !result.eligible}
            onClick={() =>
              edit({
                title: row.title,
                budget: 0,
                source: row.source_url,
                evidence: [
                  '手工试评 ' + result.score + ' 分',
                  '证据等级 ' + row.grade,
                  ...Object.entries(scores).map(([key, name]) => name + ' ' + row[key]),
                ].join(' · '),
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

export function Screening() {
  const { s, edit } = useApp()
  const [sample, select] = useState(false)
  const examples = s.production?.examples || []
  const rows = rankedCandidates(
    sample ? examples.map((x) => ({ ...x, batch: '候选' })) : s.research || [],
  )

  return (
    <details className="production-tools">
      <summary>候选评分与证据核对</summary>
      <p className="helper">
        八维分数按需求 20%、情绪、标题和价值各 15%、时效、覆盖和互动各 10%、差异化 5%
        计算。优先复核条件为 80 分，储备为 65 分。没有重新采集热度，分数不代表涨粉概率。
      </p>
      <ScoreCard />
      {!!examples.length && (
        <div className="catalog-bar">
          <select
            aria-label="评分数据来源"
            value={sample ? 'sample' : 'history'}
            onChange={(e) => select(e.target.value === 'sample')}
          >
            <option value="history">历史候选</option>
            <option value="sample">工具样例 · 仅供演示</option>
          </select>
        </div>
      )}
      {sample && !rows.length && <p>没有样例</p>}
      {!sample && rows.length > 0 && <h4>历史候选 · 需重新核实</h4>}
      <div className="history-items">
        {rows.map(({ row, score, flags, label, manual }, i) => (
          <article className="screening" key={row.asset + '-' + row.position}>
            <strong>{row.title}</strong>
            <p>
              {manual ? '原表预置分' : '加权分'} {score ?? '—'} · {label}
            </p>
            <small>
              {row.collected || '演示'} · 证据 {row.grade || '未知'}
            </small>
            {!sample && flags.length === 0 && score >= 65 && i < 3 && (
              <button
                className="soft"
                onClick={() =>
                  edit({
                    title: (row.title || '').slice(0, 90),
                    budget: 0,
                    source: row.source_url,
                    asset: row.asset,
                    evidence: row.collected + ' 历史评分 ' + score + '，使用前需重新核实热度和来源',
                  })
                }
              >
                引用待复核选题
              </button>
            )}
          </article>
        ))}
      </div>
    </details>
  )
}

function time(ms) {
  const n = Math.floor(ms / 1000)
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
export function WorkClock({ episode }) {
  const { s, refresh, notify } = useApp()
  const { sessions, stages } = s.production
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
  async function update() {
    setBusy(true)
    try {
      const res = await fetch(scope + '/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episode: episode.id, stage, stop: active?.id }),
      })
      const value = await res.json()
      if (!res.ok) throw Error(value.error)
      notify(active ? '已记录本次用时' : '已开始计时')
    } catch (e) {
      notify(e.message, true)
    } finally {
      await refresh(true)
      setBusy(false)
    }
  }
  const total = mine.reduce((v, x) => v + Math.max(0, (x.ended ?? now) - x.started), 0)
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
      {mine.slice(0, 6).map((x) => (
        <p key={x.id}>
          {x.stage} · {new Date(x.started).toLocaleString()} ·{' '}
          {time(Math.max(0, (x.ended ?? now) - x.started))}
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
