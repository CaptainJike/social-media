import { Douyin } from './douyin'
import { ScriptCheck, DeliveryCheck } from './production'
import { Footage } from './footage'
import { Composer } from './composer'
import { scope } from './scope'
import React, { useState, useRef, useEffect } from 'react'
import {
  Download,
  Upload,
  Check,
  MessageSquarePlus,
  CornerDownLeft,
  Captions,
  Undo2,
  Play,
  Image as ImageIcon,
  MoveRight,
} from 'lucide-react'
import {
  IconButton,
  TabButton,
  useApp,
  versions,
  nextReview,
  reviewLabel,
  versionLabel,
  projectFor,
  Badge,
  clock,
  stamp,
  CanvasLink,
  CostLine,
  Empty,
  Modal,
  Brief,
} from './ui'
const seconds = (ts) =>
  ts
    .replace(',', '.')
    .split(':')
    .reduce((n, x) => n * 60 + Number(x), 0)
export function parseSrt(text) {
  return text
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .flatMap((block) => {
      const lines = block.split(/\r?\n/)
      const i = lines.findIndex((l) => l.includes('-->'))
      if (i < 0) return []
      const [start, end] = lines[i].split('-->').map((x) => seconds(x.trim()))
      return [{ start, end, text: lines.slice(i + 1).join('\n') }]
    })
}
export function Review({ id }) {
  const { s } = useApp()
  const list = versions(s)
  // A decision must not switch the player to the next project while the user is still watching.
  const initial = useRef()
  const v =
    list.find((x) => x.key === (id || initial.current)) || (id ? undefined : nextReview(list))
  useEffect(() => {
    if (v) initial.current = v.key
  }, [v?.key])
  const latest = list.find((x) => x.episode.id === v?.episode.id)
  if (id && !v)
    return (
      <div className="panel">
        <Empty text="这个版本已移动或发生变化。">
          <a className="btn" href="#review">
            返回审片室
          </a>
        </Empty>
      </div>
    )
  if (!v)
    return (
      <div className="panel">
        <Empty
          text={
            s.episodes.length
              ? '为制作项目导出成片，即可在这里按时间点审片。'
              : '确认选题创建项目，再将本地视频导出到该项目。'
          }
        >
          <a className="btn primary" href={s.episodes.length ? '#projects' : '#topics'}>
            {s.episodes.length ? '选择制作项目' : '去选题池'}
          </a>
          {s.captionVersions.some((v) => !v.episodeId) && (
            <a className="btn soft" href="#captions">
              归入独立成片
            </a>
          )}
        </Empty>
      </div>
    )
  return (
    <>
      <div className="section versionnav">
        <select
          aria-label="审片版本"
          value={v.key}
          onChange={(ev) => (location.hash = 'review/' + ev.target.value)}
        >
          {list.map((x) => (
            <option key={x.key} value={x.key}>
              {x.episode.title} / {versionLabel(x)} · {reviewLabel(x.result)}
            </option>
          ))}
        </select>
        <a className="btn" href={'#projects/' + v.episode.id}>
          返回项目
        </a>
        <CanvasLink p={projectFor(s, v.episode)} />
      </div>
      {latest?.returned && latest.key !== v.key && (
        <div className="info">
          当前仍在查看「{versionLabel(v)}」。　
          <a className="textlink" href={'#review/' + latest.key}>
            查看新版 · {versionLabel(latest)}
          </a>
        </div>
      )}
      <Player key={v.key} v={v} list={list} />
    </>
  )
}
function Player({ v, list }) {
  const { s, run, busy } = useApp()
  const [publishing, publish] = useState(false)
  const [compose, openEditor] = useState(false)
  const video = useRef(),
    input = useRef()
  const [time, tick] = useState(0),
    [sub, show] = useState(false),
    [text, set] = useState(''),
    [cover, preview] = useState(false),
    [section, tab] = useState('修改笔记')
  const e = v.episode,
    t = s.topics.find((t) => t.id === e.topic)
  const all = s.notes.filter((n) => n.episode === e.id)
  const notes = all.filter((n) => n.version === v.key).sort((a, b) => a.time - b.time)
  const history = all.filter((n) => n.version !== v.key)
  const open = notes.filter((n) => !n.resolved)
  const available = new Set(list.filter((x) => x.episode.id === e.id).map((x) => x.key))
  const format = v.format || 'mp4'
  const [fallback, playback] = useState(false)
  const [previewUrl, showPreview] = useState('')
  const [previewError, failPreview] = useState(false)
  function incompatible(ev) {
    if (!v.returned) return
    // Some browsers play only the audio stream of a ProRes MOV without raising an error.
    if (ev.currentTarget.currentSrc.startsWith('blob:')) failPreview(true)
    else playback(true)
  }
  useEffect(() => {
    if (!fallback) return
    const ctrl = new AbortController()
    let url
    async function convert() {
      try {
        const r = await fetch(scope + '/api/returns/' + v.url.split('/').pop() + '/preview', {
          signal: ctrl.signal,
        })
        if (!r.ok) throw Error()
        const blob = await r.blob()
        if (ctrl.signal.aborted) return
        url = URL.createObjectURL(blob)
        showPreview(url)
      } catch {
        if (!ctrl.signal.aborted) failPreview(true)
      }
    }
    convert()
    return () => {
      ctrl.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [v.url, fallback])
  const wide = v.width >= v.height && v.height > 0
  function resolveButton(n) {
    return (
      <IconButton
        label={n.resolved ? '恢复笔记' : '标为已处理'}
        disabled={busy}
        onClick={() => run({ type: 'resolve', id: n.id }, n.resolved ? '已恢复' : '已处理')}
      >
        {n.resolved ? <Undo2 /> : <Check />}
      </IconButton>
    )
  }
  const cues = parseSrt(v.cues)
  const range = cues.find((c) => time >= c.start && time < c.end)
  function seek(sec) {
    video.current.pause()
    video.current.currentTime = sec
    tick(sec)
  }
  async function comment(ev) {
    ev.preventDefault()
    if (!text.trim()) return
    video.current.pause()
    if (
      await run(
        { type: 'note', version: v.key, episode: e.id, time: video.current.currentTime, text },
        '已保存时间点和笔记',
      )
    )
      set('')
  }
  async function review(result) {
    await run(
      { type: 'review', version: v.key, episode: e.id, result },
      '已记录「' + reviewLabel(result) + '」，未触发发布或生成',
    )
  }
  return (
    <div className={'reviewgrid' + (wide ? ' landscape' : '')}>
      <section className="playerbox">
        <div
          className="screen"
          style={wide ? { aspectRatio: v.width + '/' + v.height } : undefined}
        >
          <video
            ref={video}
            playsInline
            controls
            preload="auto"
            src={previewUrl || v.url}
            onLoadedMetadata={(ev) => {
              if (v.width && !ev.currentTarget.videoWidth) incompatible(ev)
            }}
            onError={incompatible}
            onSeeked={(ev) => tick(ev.target.currentTime)}
            onTimeUpdate={(ev) => tick(ev.target.currentTime)}
          />
          {!v.burned && sub && range && <span className="subtitle">{range.text}</span>}
        </div>
        {fallback && (
          <p className="helper" role="status">
            {previewError
              ? '预览失败，请下载原件核对格式。'
              : previewUrl
                ? '正在播放兼容预览，下载可查看原件。'
                : '浏览器无法直接播放，正在本机准备兼容预览…'}
          </p>
        )}
        <div className="controls">
          <button
            onClick={() => show(!sub)}
            disabled={v.burned || !cues.length}
            className={sub ? 'ison' : ''}
          >
            <Captions size={18} />
            {v.burned ? '已嵌入 HUD 字幕' : !cues.length ? '无字幕' : sub ? '字幕已开' : '字幕已关'}
          </button>
          <button
            onClick={() => {
              seek(video.current.currentTime)
              tab('修改笔记')
              setTimeout(() => input.current?.focus(), 20)
            }}
          >
            <MessageSquarePlus size={16} /> {stamp(time)} 记一笔
          </button>
        </div>
      </section>
      <section className="panel reviewbody">
        <div className="section">
          <h2>{e.title}</h2>
          <Badge tone={v.result === '通过' ? 'green' : 'blue'}>{reviewLabel(v.result)}</Badge>
        </div>
        <p className="fileinfo">
          {clock(v.duration)}　{v.width} × {v.height}　{v.fps} fps　{v.frames} 帧　{' '}
          {v.audio ? '含音轨' : v.audio === false ? '无音轨' : '音轨待查'}
        </p>
        {v.warning && <p className="warn">{v.warning}</p>}
        {!v.local &&
          v.width &&
          v.height &&
          s.options.ratio !== 'source' &&
          Math.abs(
            v.width / v.height -
              { vertical: 9 / 16, horizontal: 16 / 9, square: 1 }[s.options.ratio],
          ) > 0.01 && <p className="warn">此工程的画幅与账号默认设置不同，请核对画幅设置。</p>}
        {format === 'mp4' && <Footage key={v.url} source={v} player={video} />}
        {open.length > 0 && (
          <small>
            定稿前请先处理当前版本的笔记。{v.draft && '点击「编辑字幕」可定位到首条未处理笔记。'}
          </small>
        )}
        <DeliveryCheck key={'delivery-' + v.key} version={v} openCount={open.length} />
        {!!cues.length && (
          <ScriptCheck key={v.key} initial={cues.map((x) => x.text).join('\n')} name={v.title} />
        )}
        <div className="downloads">
          {v.draft && (
            <a
              className="btn soft"
              href={'#captions/' + e.id + '/' + v.draft + (open.length ? '/' + v.key : '')}
            >
              <Captions size={15} /> 编辑字幕
            </a>
          )}
          {format === 'mp4' && v.duration > 0 && v.duration <= 300 && (
            <button
              className="soft"
              onClick={() => {
                seek(video.current.currentTime)
                openEditor(true)
              }}
            >
              编辑信息卡
            </button>
          )}
          <div className="export-files">
            <a download={v.title + '.' + format} href={v.url}>
              <Download size={15} /> {format.toUpperCase()}
            </a>
            {v.srt && (
              <a download={v.title + '.srt'} href={v.srt}>
                <Download size={15} /> SRT
              </a>
            )}
            {v.csv && (
              <a
                download={v.title + '.csv'}
                href={v.csv}
                aria-label="关键词 CSV"
                title="关键词 CSV"
              >
                <Download size={15} /> CSV
              </a>
            )}
          </div>
          {v.cover && (
            <button className="link" onClick={() => preview(true)}>
              <ImageIcon size={15} />
              封面裁切
            </button>
          )}
        </div>
        <div className="tabs">
          {['修改笔记', '字幕时间轴', '来源与费用'].map((x) => (
            <TabButton key={x} active={section === x} onClick={() => tab(x)}>
              {x}
              {x === '修改笔记' && open.length ? ' (' + open.length + ')' : ''}
            </TabButton>
          ))}
        </div>
        {section === '修改笔记' ? (
          <>
            <form onSubmit={comment} className="comment">
              <textarea
                ref={input}
                maxLength={600}
                placeholder="暂停在想改的位置，记下要改什么…"
                onFocus={() => video.current.pause()}
                value={text}
                onChange={(ev) => set(ev.target.value)}
              />
              <div className="section">
                <b>{stamp(time)}</b>
                <button className="soft" disabled={!text.trim() || busy}>
                  添加笔记 <CornerDownLeft size={14} />
                </button>
              </div>
            </form>
            <div className="scrollnotes">
              {!notes.length && (
                <p className="helper">本版还没有笔记。暂停视频，记下想改的地方。</p>
              )}
              {notes.map((n) => (
                <div className={'note ' + (n.resolved ? 'done' : '')} key={n.id}>
                  <button className="link" onClick={() => seek(n.time)}>
                    {stamp(n.time)}
                  </button>
                  <span className="grow">{n.text}</span>
                  {resolveButton(n)}
                </div>
              ))}
              {history.length > 0 && (
                <details className="past-notes">
                  <summary>其他版本的笔记（{history.length}）</summary>
                  {history.map((n) => (
                    <div key={n.id} className={'note ' + (n.resolved ? 'done' : '')}>
                      <span className="grow">
                        <small>
                          {n.file} · {stamp(n.time)} · {n.resolved ? '已处理' : '未处理'}
                        </small>
                        {n.text}
                      </span>
                      {available.has(n.version) && (
                        <a className="textlink" href={'#review/' + n.version}>
                          查看原版
                        </a>
                      )}
                      {resolveButton(n)}
                    </div>
                  ))}
                </details>
              )}
            </div>
          </>
        ) : section === '字幕时间轴' ? (
          <div className="scrollnotes">
            {cues.map((c, i) => (
              <button
                key={i}
                className={'cue ' + (range === c ? 'current' : '')}
                onClick={() => seek(c.start)}
              >
                <Play size={14} />
                {stamp(c.start)}　{c.text}
              </button>
            ))}
            {!cues.length && <p>未找到同名 SRT。</p>}
          </div>
        ) : (
          <div className="scrollnotes">
            <CostLine e={e} />
            {t && <Brief t={t} />}
            <a className="textlink" href={'#projects/' + e.id}>
              {projectFor(s, e) ? '核对节点与订单' : '查看制作项目'} <MoveRight size={16} />
            </a>
          </div>
        )}
        <footer>
          {v.result !== '待审核' && (
            <button className="link" disabled={busy} onClick={() => review('待审核')}>
              重新审片
            </button>
          )}
          <button disabled={busy || v.result === '需修改'} onClick={() => review('需修改')}>
            需修改
          </button>
          {v.result === '通过' && format === 'mp4' && s.account.id ? (
            <button
              className="primary"
              disabled={busy}
              onClick={() => {
                video.current.pause()
                publish(true)
              }}
            >
              <Upload size={16} /> 发布到抖音
            </button>
          ) : (
            <button
              disabled={busy || !!open.length || v.result === '通过'}
              className="primary"
              onClick={() => review('通过')}
            >
              <Check size={16} />
              确认定稿
            </button>
          )}
        </footer>
        {v.result === '通过' && (
          <p className="helper">
            {format === 'mp4'
              ? '此版已定稿。上传需单独确认，最终在抖音发布。'
              : '此版已定稿。抖音上传助手仅支持 MP4，请先导出 MP4 版本。'}
          </p>
        )}
        {v.result === '通过' && (
          <a className="btn" href={'#publish/' + v.key}>
            登记发布去向
          </a>
        )}
        {publishing && v.result === '通过' && <Douyin v={v} close={() => publish(false)} />}
        {compose && <Composer v={v} time={time} close={() => openEditor(false)} />}
        {cover && (
          <Modal title="封面全图与 3∶4 居中裁切" close={() => preview(false)}>
            <div className="pair covers">
              <img src={v.cover} />
              <img src={v.cover} />
            </div>
            <a href={v.cover} download>
              下载封面
            </a>
          </Modal>
        )}
      </section>
    </div>
  )
}
