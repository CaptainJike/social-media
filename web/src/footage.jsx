import { exportsFor } from './versions.mjs'
import { useState, useMemo } from 'react'
import { Action, Select, Alert, useApp, Fold, Hint } from './ui'
import { useVideoTask } from './task'
import './production.css?lazy'

const idOf = (v) => v.url.split('/').pop()
export function useVideoOptions(exclude, overlay = false, enabled = true) {
  const {
    s: { assets, captionVersions, projects },
  } = useApp()
  return useMemo(() => {
    if (!enabled) return []
    const versions = [...captionVersions, ...exportsFor(projects)]
    const videos = assets.filter(
      (a) => a.type === 'video' && (!overlay || (a.format === 'mp4' && a.usage !== 'overlay')),
    )
    const choices = (overlay ? versions.concat(videos) : videos.concat(versions)).filter(
      (v) => v.url && v.url !== exclude && (!v.format || v.format === 'mp4'),
    )
    const list = overlay ? choices : [...new Map(choices.map((v) => [v.url, v])).values()]
    return list.map((v) => [
      idOf(v),
      v.title + (!overlay && v.collections?.length ? ' · ' + v.collections[0] : ''),
      v.url,
    ])
  }, [assets, captionVersions, projects, exclude, overlay, enabled])
}

export function VideoResult({ url, start }) {
  if (!url) return null
  const splice = start != null
  return (
    <div className="viewer">
      <video
        controls
        playsInline
        src={url}
        onLoadedMetadata={({ currentTarget: video }) => {
          video.currentTime = Math.max(0, start ?? video.duration - 4)
        }}
      />
      <a className="btn soft" href={url} download={splice ? '片段拼接.mp4' : '片尾合成.mp4'}>
        {splice ? '下载拼接视频' : '下载合成视频'}
      </a>
    </div>
  )
}

export function Footage({ source, player }) {
  const [next, pick] = useState(''),
    [metrics, show] = useState(null),
    [pair, compare] = useState(null)
  const { busy, error, url: download, run: processVideo, cancel, reset } = useVideoTask()
  const choices = useVideoOptions(source.url)
  const jump = (t) => {
    player.current.pause()
    player.current.currentTime = t
    player.current.scrollIntoView({ block: 'nearest' })
  }
  function run(task) {
    const body = { asset: idOf(source), next: task === 'check' ? '' : next }
    return processVideo(task, body, task === 'join' ? null : task === 'pair' ? compare : show)
  }
  return (
    <Fold tool title="画面检查与片段拼接">
      <Hint>
        每秒抽 2 帧，按相邻画面亮度变化估算静止段与切点。首尾静音按 −32 dB、至少 0.15 秒检测。仅供人工复核。
      </Hint>
      <div className="actions">
        <Action soft disabled={!!busy} onClick={() => run('check')}>
          {busy === 'check' ? '检查中…' : '检查当前视频'}
        </Action>
        {busy && <Action onClick={cancel}>取消</Action>}
      </div>
      {metrics && (
        <div className="inspection-result">
          <p>
            {metrics.width} × {metrics.height} · {metrics.duration.toFixed(2)} 秒 · {metrics.rate || '未知'}{' '}
            fps · {metrics.samples} 个采样点
          </p>
          {metrics.stillPercent == null ? (
            <p>片段太短，无法判断静止比例。</p>
          ) : (
            <p>
              静止占比 {metrics.stillPercent.toFixed(1)}% · 最长 {metrics.longest} 秒 · 疑似切点{' '}
              {metrics.cuts.length} 处
            </p>
          )}
          {[s.options.stillHigh, s.options.stillWarn].some((n) => n > 0 && metrics.stillPercent > n) && (
            <p className="warn">
              {s.options.stillHigh > 0 && metrics.stillPercent > s.options.stillHigh
                ? '静止占比超过 ' + s.options.stillHigh + '%，建议重点复查。'
                : '静止占比超过 ' + s.options.stillWarn + '%，建议复查。'}
              依据账号内部经验阈值。
            </p>
          )}
          <p>
            {metrics.silence
              ? '片头静音 ' + metrics.silence.head + ' 秒 · 片尾静音 ' + metrics.silence.tail + ' 秒'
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
            <Fold title="定位疑似切点">
              <div className="actions">
                {metrics.cuts.map((t) => (
                  <button key={t} onClick={() => jump(t)}>
                    {t} 秒
                  </button>
                ))}
              </div>
            </Fold>
          )}
        </div>
      )}
      {choices.length > 0 && (
        <>
          <div className="catalog-bar">
            <Select
              aria-label="选择接在后面的片段"
              disabled={!!busy}
              value={next}
              onChange={(e) => {
                pick(e.target.value)
                reset()
                compare(null)
              }}
              empty="选择接在后面的片段"
              options={choices}
            />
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
                  <Hint>
                    直接拼接，画面按首段规格重新编码，合计最长 5 分钟。单段无音轨时补静音。仅生成临时预览。
                  </Hint>
                  <button disabled={!!busy} onClick={() => run('join')}>
                    {busy === 'join' ? '正在拼接…' : '生成拼接预览'}
                  </button>
                </>
              )}
              <VideoResult url={download} start={pair.from.duration - 1.5} />
            </>
          )}
        </>
      )}
      <Alert>{error}</Alert>
    </Fold>
  )
}
