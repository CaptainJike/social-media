import React, { useState, useEffect, useRef } from 'react'
import { useApp } from './ui'
import { scope } from './scope'
import './production.css'

const idOf = (v) => v.url.split('/').pop()
export function Footage({ source, player }) {
  const { s } = useApp()
  const [next, pick] = useState(''),
    [metrics, show] = useState(null),
    [pair, compare] = useState(null),
    [error, warn] = useState(''),
    [busy, working] = useState(''),
    [download, save] = useState('')
  const active = useRef()
  useEffect(
    () => () => {
      active.current?.abort()
    },
    [],
  )
  useEffect(
    () => () => {
      if (download) URL.revokeObjectURL(download)
    },
    [download],
  )
  const choices = [
    ...new Map(
      [
        ...s.assets.filter((a) => a.type === 'video' && (!a.format || a.format === 'mp4')),
        ...s.captionVersions,
        ...s.projects.flatMap((p) => p.exports),
      ]
        .filter((x) => x.url !== source.url && (!x.format || x.format === 'mp4'))
        .map((v) => [v.url, v]),
    ).values(),
  ]
  const jump = (t) => {
    player.current.pause()
    player.current.currentTime = t
    player.current.scrollIntoView({ block: 'nearest' })
  }
  async function run(task) {
    const ctrl = new AbortController()
    active.current = ctrl
    working(task)
    warn('')
    if (task === 'join') save('')
    try {
      const r = await fetch(scope + '/api/' + (task === 'join' ? 'splice' : 'inspect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asset: idOf(source), next: task === 'check' ? '' : next }),
        signal: ctrl.signal,
      })
      if (!r.ok) throw Error((await r.json()).error)
      const value = task === 'join' ? await r.blob() : await r.json()
      if (ctrl.signal.aborted) return
      if (task === 'join') save(URL.createObjectURL(value))
      else if (task === 'pair') compare(value)
      else show(value)
    } catch (e) {
      if (!ctrl.signal.aborted) warn(e.message)
    } finally {
      working('')
    }
  }
  return (
    <details className="production-tools">
      <summary>画面检查与片段拼接</summary>
      <p className="helper">
        每秒抽 2 帧，按相邻画面亮度变化估算静止段与切点。首尾静音按 −32 dB、至少 0.15
        秒检测。仅供人工复核。
      </p>
      <div className="actions">
        <button type="button" className="soft" disabled={!!busy} onClick={() => run('check')}>
          {busy === 'check' ? '检查中…' : '检查当前视频'}
        </button>
        {busy && (
          <button type="button" onClick={() => active.current?.abort()}>
            取消
          </button>
        )}
      </div>
      {metrics && (
        <div className="inspection-result">
          <p>
            {metrics.width} × {metrics.height} · {metrics.duration.toFixed(2)} 秒 ·{' '}
            {metrics.rate || '未知'} fps · {metrics.samples} 个采样点
          </p>
          {metrics.stillPercent == null ? (
            <p>片段太短，无法判断静止比例。</p>
          ) : (
            <p>
              静止占比 {metrics.stillPercent.toFixed(1)}% · 最长 {metrics.longest} 秒 · 疑似切点{' '}
              {metrics.cuts.length} 处
            </p>
          )}
          {[s.options.stillHigh, s.options.stillWarn].some(
            (n) => n > 0 && metrics.stillPercent > n,
          ) && (
            <p className="warn">
              {s.options.stillHigh > 0 && metrics.stillPercent > s.options.stillHigh
                ? '静止占比超过 ' + s.options.stillHigh + '%，建议重点复查。'
                : '静止占比超过 ' + s.options.stillWarn + '%，建议复查。'}
              依据账号内部经验阈值。
            </p>
          )}
          <p>
            {metrics.silence
              ? '片头静音 ' +
                metrics.silence.head +
                ' 秒 · 片尾静音 ' +
                metrics.silence.tail +
                ' 秒'
              : '未检测到音轨'}
          </p>
          {metrics.spans.length > 0 && (
            <div className="actions">
              定位静止段{' '}
              {metrics.spans.map((x) => (
                <button key={x.start} onClick={() => jump(x.start)}>
                  {x.start}–{x.end} 秒
                </button>
              ))}
            </div>
          )}
          {metrics.cuts.length > 0 && (
            <details>
              <summary>定位疑似切点</summary>
              <div className="actions">
                {metrics.cuts.map((t) => (
                  <button key={t} onClick={() => jump(t)}>
                    {t} 秒
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      {choices.length > 0 && (
        <>
          <div className="catalog-bar">
            <select
              aria-label="选择接在后面的片段"
              disabled={!!busy}
              value={next}
              onChange={(e) => {
                pick(e.target.value)
                warn('')
                compare(null)
                save('')
              }}
            >
              <option value="">选择接在后面的片段</option>
              {choices.map((v) => (
                <option key={v.url} value={idOf(v)}>
                  {v.title}
                  {v.collections?.length ? ' · ' + v.collections[0] : ''}
                </option>
              ))}
            </select>
            <button disabled={!next || !!busy} onClick={() => run('pair')}>
              {busy === 'pair' ? '读取中…' : '检查接缝'}
            </button>
          </div>
          {pair && (
            <>
              <p>
                前段末帧与后段首帧平均色差 {pair.difference.toFixed(1)} / 255。
                {!pair.compatible ? '画幅比例不同，请先统一比例。' : '数值越大，画面变化越大。'}
              </p>
              {pair.compatible && (
                <>
                  <p className="helper">
                    直接拼接，画面按首段规格重新编码，合计最长 5
                    分钟。单段无音轨时补静音。仅生成临时预览。
                  </p>
                  <button disabled={!!busy} onClick={() => run('join')}>
                    {busy === 'join' ? '正在拼接…' : '生成拼接预览'}
                  </button>
                </>
              )}
              {download && (
                <div className="viewer">
                  <video
                    controls
                    playsInline
                    src={download}
                    onLoadedMetadata={(e) => {
                      e.currentTarget.currentTime = Math.max(0, pair.from.duration - 1.5)
                    }}
                  />
                  <a className="btn soft" href={download} download="片段拼接.mp4">
                    下载拼接视频
                  </a>
                </div>
              )}
            </>
          )}
        </>
      )}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
    </details>
  )
}
