import { useTask, useClock, useLoad } from './task'
import { forEpisode, exportsFor } from './versions.mjs'
import { DateField, Select, Action, useApp, Badge, Modal, Fold, Field, Hint } from './ui'
import { duration } from '../../modules/analytics/duration.mjs'
import React, { useState } from 'react'
import { api } from './scope'
import { evaluateDelivery, evaluateScript } from '../../modules/topics/preflight.mjs'
import { buildCalibration } from '../../modules/analytics/calibration.mjs'
import './production.css?lazy'

function ScoreDims({ dims }) {
  return (
    <div className="score-dims">
      {dims.map((d) => (
        <span key={d.key}>
          {d.label}（{d.weight}%）<b>{d.score}</b>
        </span>
      ))}
    </div>
  )
}

export function ScriptCheck({ initial = '', name = '', asset = '' }) {
  const { s, edit } = useApp()
  const [title, setTitle] = useState((name || '').slice(0, 90)),
    [text, setText] = useState(initial),
    [tags, setTags] = useState('')
  const evaluation = React.useMemo(
    () => evaluateScript({ title, text, tags, options: s.options }),
    [title, text, tags, s.options],
  )
  const result = evaluation.preflight
  return (
    <Fold tool title="口播预检与开头备选">
      <div className="tool-fields">
        <Field
          plain
          label="标题"
          placeholder="填写拟发布标题"
          maxLength={90}
          value={title}
          onValue={setTitle}
        />
        <Field
          plain
          label="口播与字幕"
          multi
          placeholder="每行一句。会从原稿中选出首句、数据句和提问句。"
          rows={5}
          value={text}
          maxLength={12000}
          onValue={setText}
        />
        <Field
          plain
          label="话题"
          placeholder="#话题一 #话题二"
          value={tags}
          maxLength={300}
          onValue={setTags}
        />
      </div>
      <div className="score-summary">
        <strong>
          脚本规则初评 {evaluation.score ?? '—'}
          {evaluation.grade ? ' · ' + evaluation.grade + ' 级' : ''}
        </strong>
        <ScoreDims dims={evaluation.dims} />
        <small>标题评价已归入脚本阶段。规则初评仅检查结构、数字/提问线索与账号规范，不替代人工判断。</small>
      </div>
      <small>
        {result.chars} 字 · {result.lines} 行。按本账号创作规则预检，发布前需复核。此处为临时草稿。
      </small>
      <div className="tool-result">
        {[...evaluation.notes, ...result.issues].filter(Boolean).join('\n') || '未发现已知的文案问题。'}
      </div>
      {result.hooks.length > 0 && (
        <>
          <strong>用原稿中的一句开头</strong>
          {result.hooks.map((h) => (
            <div className="catalog-pair" key={h}>
              <span>{h}</span>
              <Action
                soft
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
              </Action>
            </div>
          ))}
          <small>先填标题。选题开头最多 240 字，证据栏带入话题及原稿共 1500 字以内，保存后进入选题池。</small>
        </>
      )}
    </Fold>
  )
}

export function DeliveryCheck({ version, openCount = 0 }) {
  const { s } = useApp()
  const result = evaluateDelivery({ version, openCount, options: s.options })
  return (
    <Fold
      tool
      title={
        <>
          成片交付评分 · {result.score} 分（{result.grade} 级 · {result.action}）
        </>
      }
    >
      <ScoreDims dims={result.dims} />
      {result.blockers.length > 0 && <Hint>待处理：{result.blockers.join(' · ')}</Hint>}
      {result.warnings.length > 0 && <Hint>提醒：{result.warnings.join(' · ')}</Hint>}
      <small>检查分辨率、帧率、音轨、字幕和未处理的笔记。请亲自审片，定稿和发布分别确认。</small>
    </Fold>
  )
}

export function CalibrationPanel() {
  const { s } = useApp()
  const report = React.useMemo(() => buildCalibration(s), [s.topics, s.episodes, s.topicScores, s.metrics])
  return (
    <Fold
      tool
      title={
        <>
          评分校准回测 · 已评 {report.scoredTopics} 个选题 · 匹配 {report.matchedWorks} 条作品 ·{' '}
          {report.observationCount} 条可回测观察记录
        </>
      }
    >
      <Hint>
        仅用创建项目时锁定的 V2 评分。每个项目在同一窗口取最近更新的一条记录。各指标至少需要 5
        个有效样本才能计算相关性。
      </Hint>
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
                {[
                  ['S/A 高分', w.highTier],
                  ['B/C/D', w.restTier],
                ].map(([label, t]) => (
                  <span key={label}>
                    {label}（{t.count} 条）均播 <b>{t.avgPlays ?? '—'}</b> · 完播{' '}
                    <b>{t.avgFinish != null ? t.avgFinish + '%' : '—'}</b> · 千播涨粉{' '}
                    <b>{t.avgPer1k ?? '—'}</b>
                  </span>
                ))}
              </div>
              {w.highPlayLowFollow.length > 0 && (
                <small>高播放低涨粉：{w.highPlayLowFollow.map((x) => x.title).join('、')}</small>
              )}
              {w.sufficient && w.correlations.length > 0 && (
                <div className="corr-grid">
                  {w.correlations.map((c) => (
                    <span key={c.key}>
                      {c.label}：播放 {c.plays ?? '—'} / 完播 {c.finish ?? '—'} / 涨粉 {c.per1k ?? '—'}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Fold>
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
  const [fix, editTime] = useState(null)
  const mine = forEpisode(sessions, episode.id)
  const active = mine.find((r) => r.ended == null)
  const [stage, pick] = useState(stages[0]),
    { busy, run } = useTask({ notify })
  const now = useClock(1000, active?.id ?? false)
  function update(event) {
    event.preventDefault()
    const request = fix
      ? {
          episode: episode.id,
          ...(fix.ended == null ? { stop: fix.id } : { correct: fix.id, prior: fix.ended }),
          ended: Date.parse(new FormData(event.currentTarget).get('ended')),
        }
      : { episode: episode.id, stage, stop: active?.id }
    return run(async () => {
      try {
        try {
          await api('session', request)
        } catch (e) {
          if (e.status !== 409 || !e.code) throw e
          if (!window.confirm(e.message)) return
          await api('session', { ...request, replace: e.code })
        }
        notify(fix || active ? '已记录本次用时' : '已开始计时')
        editTime(null)
      } finally {
        await refresh()
      }
    })
  }
  const { total, overlap } = duration(mine, now)
  return (
    <Fold
      tool
      title={
        <>
          环节计时 · {active ? active.stage + ' 进行中' : '累计'}{' '}
          {time(active ? Math.max(0, now - active.started) : total)}
        </>
      }
      open={!!active}
    >
      <div className="catalog-bar">
        <Select
          aria-label="当前工作环节"
          disabled={busy || !!active}
          value={active?.stage || stage}
          onValue={pick}
          options={stages}
        />
        <Action soft disabled={busy} onClick={update}>
          {active ? '结束计时' : '开始计时'}
        </Action>
      </div>
      <small>累计计时 {time(total)} · 切换账号或关闭窗口后继续计时。</small>
      {overlap && <Hint>历史时段有重叠，请核对。累计用时已去重。</Hint>}
      {fix && (
        <Modal title="核对结束时间" close={() => editTime(null)} onSubmit={update}>
          <p>
            {fix.stage} · 开始于 {new Date(fix.started).toLocaleString()}
          </p>
          <DateField
            name="ended"
            label="实际结束时间"
            required
            precise
            min={fix.started}
            value={fix.ended ?? Date.now()}
          />
          <footer>
            <button className="primary" disabled={busy}>
              保存结束时间
            </button>
          </footer>
        </Modal>
      )}
      {mine.map((x) => (
        <p key={x.id}>
          {x.stage} · {new Date(x.started).toLocaleString()} ·{' '}
          {time(Math.max(0, (x.ended ?? now) - x.started))}
          <Action link disabled={busy} onClick={() => editTime(x)}>
            核对结束时间
          </Action>
        </p>
      ))}
    </Fold>
  )
}

export function ImportedTiming() {
  const { s } = useApp()
  const { events = [], samples = [] } = s.production || {}
  if (!events.length && !samples.length) return null
  return (
    <Fold
      tool
      title={
        <>
          工具计时与导出实测 · {events.length} 条事件 · {samples.length} 次导出
        </>
      }
    >
      <Hint>保留原记录的时间。缺少配对事件时不推算工时。</Hint>
      {events.map((x) => (
        <p key={x.asset + x.position}>
          {x.recorded.replace('T', ' ')} · {x.production} · {x.stage} · {x.event}
        </p>
      ))}
      {samples.map((x) => (
        <p key={x.asset + x.run}>
          第 {x.run} 次 · {x.seconds} 秒 · {x.frames} 帧 · {(x.bytes / 1048576).toFixed(2)} MiB · {x.result}
        </p>
      ))}
    </Fold>
  )
}

export function Markers({ asset }) {
  const { s } = useApp()
  const [rows, load] = useState(null),
    [error, warn] = useState(''),
    [url, pick] = useState('')
  const video = React.useRef()
  useLoad(
    [asset.id],
    (signal) => api('assets/' + asset.id + '/markers', null, signal),
    (v) => {
      if (!Array.isArray(v)) throw Error(v.error)
      load(v)
    },
    warn,
  )
  const inputs = [
    ...exportsFor(s.projects),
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
          <Select
            aria-label="对照视频"
            value={url}
            onValue={pick}
            empty="选择本账号视频，按时间点定位"
            options={inputs.map((v) => [v.url, v.title])}
          />
        </div>
        {url && (
          <div className="viewer">
            <video ref={video} src={url} controls playsInline />
          </div>
        )}
        <div className="history-items">
          {rows?.map((x, i) => (
            <div className="catalog-pair" key={i}>
              <Action
                soft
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
              </Action>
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
