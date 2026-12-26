import { cardFrame } from '../../modules/editor/frame.mjs'
import { scope } from './scope'
import React, { useMemo, useRef, useState } from 'react'
import { Trash2, Plus, Film, Clock, LoaderCircle } from 'lucide-react'
import { useApp, projectFor, Modal, stamp } from './ui'

function paint(c) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const font = (n, weight) => weight + ' ' + n + 'px "PingFang SC", sans-serif'
  ctx.font = font(28, 500)
  let length = ctx.measureText(c.title).width
  ctx.font = font(44, 650)
  length = Math.max(length, ctx.measureText(c.value).width)
  const width = Math.min(432, Math.max(200, Math.ceil((length + 70) / 2) * 2))
  canvas.width = width
  canvas.height = 180
  const gradient = ctx.createLinearGradient(0, 0, width, 175)
  gradient.addColorStop(0, 'rgba(22,47,123,.25)')
  gradient.addColorStop(1, 'rgba(50,20,139,.19)')
  ctx.fillStyle = gradient
  ctx.fillRect(12, 12, width - 24, 156)
  ctx.strokeStyle = '#7af5ff'
  ctx.shadowColor = '#08d9ff'
  ctx.shadowBlur = 8
  ctx.lineWidth = 3
  for (const [x, y, dx, dy] of [
    [12, 12, 1, 1],
    [width - 12, 12, -1, 1],
    [12, 168, 1, -1],
    [width - 12, 168, -1, -1],
  ]) {
    ctx.beginPath()
    ctx.moveTo(x + dx * 36, y)
    ctx.lineTo(x, y)
    ctx.lineTo(x, y + dy * 21)
    ctx.stroke()
  }
  ctx.textAlign = 'center'
  ctx.shadowColor = '#04132e'
  ctx.shadowBlur = 8
  ctx.fillStyle = '#fff'
  ctx.font = font(28, 500)
  ctx.fillText(c.title, width / 2, 68)
  ctx.font = font(44, 650)
  ctx.fillStyle = '#95faff'
  ctx.fillText(c.value, width / 2, 131)
  return {
    ...c,
    png: canvas.toDataURL(),
    width,
    invalid: length > 362 || !c.title.trim() || !c.value.trim(),
  }
}
const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
export function Composer({ v, time, close }) {
  const { s, refresh } = useApp(),
    p = projectFor(s, v.episode)
  const original =
    v.local && !v.draft
      ? [
          ...(p?.exports || []),
          ...s.captionVersions.filter((x) => x.episodeId === v.episode.id),
        ].find((x) => x.key === v.source)
      : v
  const frame = useMemo(() => cardFrame(original || v), [original, v])
  const [cards, set] = useState(v.cards || []),
    [index, select] = useState(0),
    [current, seek] = useState(time)
  const [error, fail] = useState(''),
    [saving, busy] = useState(false)
  const player = useRef(),
    drag = useRef()
  const layers = useMemo(
    () =>
      cards.map((c) => {
        const row = paint(c)
        return {
          ...row,
          x: clamp(row.x, frame.left, frame.right - row.width),
          y: clamp(row.y, frame.top, frame.bottom),
        }
      }),
    [cards, frame],
  )
  const card = layers[index]
  function change(patch, i = index) {
    fail('')
    set((prev) => prev.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  }
  function jump(t) {
    player.current.pause()
    player.current.currentTime = t
    seek(t)
  }
  function add() {
    const start = Math.max(0, Math.min(Math.floor(current * 100) / 100, original.duration - 1))
    select(cards.length)
    set([
      ...cards,
      {
        title: '',
        value: '',
        x: frame.left + 16,
        y: Math.round((frame.h * 1110) / 1920),
        start,
        end: Math.min(original.duration, start + 3),
      },
    ])
    jump(start)
  }
  async function save() {
    busy(true)
    fail('')
    try {
      const r = await fetch(scope + '/api/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          episode: v.episode.id,
          project: p?.id,
          source: original.key,
          cards: layers,
        }),
      })
      const data = await r.json()
      if (!r.ok) throw Error(data.error)
      await refresh()
      close()
      location.hash = 'review/' + data.id
    } catch (err) {
      fail(err.message)
    } finally {
      busy(false)
    }
  }
  const bad = layers.some(
    (x) => x.invalid || x.start < 0 || x.end - x.start < 0.3 || x.end > original?.duration,
  )
  return (
    <Modal
      wide
      title="本地合成 · 画面预览"
      close={() => {
        if (!saving) close()
      }}
    >
      {!original ? (
        <p>原片已更改或移走，无法重新合成。请恢复原始导出文件。</p>
      ) : (
        <div className="editgrid">
          <div className="editframe" style={{ aspectRatio: frame.width + '/' + frame.height }}>
            <video
              ref={player}
              controls
              playsInline
              src={original.url}
              onLoadedMetadata={() => jump(time)}
              onTimeUpdate={(ev) => seek(ev.target.currentTime)}
              onSeeked={(ev) => seek(ev.target.currentTime)}
            />
            <div className="safezone" />
            {layers.map((l, i) =>
              current >= l.start && current < l.end ? (
                <img
                  draggable={false}
                  alt="信息卡"
                  key={i}
                  className={index === i ? 'focused' : ''}
                  src={l.png}
                  style={{
                    left: (l.x * 100) / frame.w + '%',
                    top: (l.y * 100) / frame.h + '%',
                    width: (l.width * 100) / frame.w + '%',
                  }}
                  onPointerDown={(ev) => {
                    player.current.pause()
                    select(i)
                    ev.target.setPointerCapture(ev.pointerId)
                    drag.current = {
                      x: ev.clientX,
                      y: ev.clientY,
                      left: l.x,
                      top: l.y,
                      scale: frame.w / ev.target.parentElement.clientWidth,
                    }
                  }}
                  onPointerMove={(ev) => {
                    const d = drag.current
                    if (d && ev.target.hasPointerCapture(ev.pointerId))
                      change(
                        {
                          x: Math.round(
                            clamp(
                              d.left + (ev.clientX - d.x) * d.scale,
                              frame.left,
                              frame.right - l.width,
                            ),
                          ),
                          y: Math.round(
                            clamp(d.top + (ev.clientY - d.y) * d.scale, frame.top, frame.bottom),
                          ),
                        },
                        i,
                      )
                  }}
                  onLostPointerCapture={() => (drag.current = null)}
                />
              ) : null,
            )}
          </div>
          <section>
            <div className="section">
              <h3>信息卡 · {stamp(current)}</h3>
              <button className="soft" disabled={saving || cards.length >= 8} onClick={add}>
                <Plus size={15} />
                在此添加
              </button>
            </div>
            <p className="helper">
              拖动信息卡调整位置，虚线表示安全区。预览按 9∶16 居中裁切，保留原音轨与独立字幕。
            </p>
            <div className="cardindex">
              {layers.map((c, i) => (
                <button
                  className={i === index ? 'soft' : ''}
                  key={i}
                  onClick={() => {
                    select(i)
                    jump(c.start + 0.01)
                  }}
                >
                  卡片 {i + 1}
                </button>
              ))}
            </div>
            {card && (
              <fieldset disabled={saving}>
                <label className="field">
                  <span>标签</span>
                  <input
                    maxLength={48}
                    value={card.title}
                    placeholder="例如　视频时长"
                    onChange={(ev) => change({ title: ev.target.value })}
                  />
                </label>
                <label className="field">
                  <span>重点 · 数值请带单位</span>
                  <input
                    maxLength={48}
                    value={card.value}
                    placeholder="例如　5 秒"
                    onChange={(ev) => change({ value: ev.target.value })}
                  />
                </label>
                <div className="pair">
                  {['start', 'end'].map((k, i) => (
                    <label key={k} className="field">
                      <span>{i ? '结束' : '开始'}（秒）</span>
                      <input
                        type="number"
                        step=".01"
                        min="0"
                        max={original.duration}
                        value={card[k]}
                        onChange={(ev) => change({ [k]: Number(ev.target.value) })}
                      />
                    </label>
                  ))}
                </div>
                <div className="section">
                  <button className="link" onClick={() => jump(card.start + 0.01)}>
                    <Clock size={15} />
                    定位卡片
                  </button>
                  <button
                    className="link"
                    onClick={() => {
                      set(cards.filter((_, i) => i !== index))
                      select(0)
                    }}
                  >
                    <Trash2 size={15} />
                    移除卡片
                  </button>
                </div>
              </fieldset>
            )}
            {bad && (
              <p className="warn">
                请填满两行，文字过长请精简。每张卡至少显示 0.3 秒，且须在片长内。
              </p>
            )}
            {error && <p className="warn">{error}</p>}
            <footer>
              <small>
                {frame.width} × {frame.height} · 本地转码，原文件保留
              </small>
              <button className="primary" onClick={save} disabled={saving || bad}>
                {saving ? <LoaderCircle size={16} /> : <Film size={16} />}
                {saving ? '合成中…' : '另存为新版本'}
              </button>
            </footer>
          </section>
        </div>
      )}
    </Modal>
  )
}
