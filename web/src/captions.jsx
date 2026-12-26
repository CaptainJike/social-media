import { scope } from './scope'
import React, { useEffect, useRef, useState } from 'react'
import {
  UploadCloud,
  FileVideo,
  ChevronRight,
  Captions,
  Download,
  ShieldCheck,
  ScanLine,
  Play,
  FolderOpen,
  X,
  ArrowRight,
  Film,
} from 'lucide-react'
import { clock, useApp, Modal } from './ui'
import './captions.css'

const base = scope + '/api/captions'
const savedJob = scope + '.videoJob'
async function call(path, options) {
  const response = await fetch(base + path, options)
  if (response.status === 204) return
  const item = await response.json().catch(() => ({ error: '字幕引擎未就绪，请稍后重试' }))
  if (!response.ok)
    throw Object.assign(Error(item.error || '视频处理请求失败'), { status: response.status })
  return item
}
function date(t) {
  return new Date(t * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
function editUrl(draft, episode) {
  return '#captions/' + (episode || '_') + '/' + draft
}
export function CaptionStudio({ episodeId }) {
  const { s, refresh } = useApp()
  const [drafts, list] = useState(null),
    [error, warn] = useState(''),
    [drag, over] = useState(false)
  const [file, choose] = useState(null),
    [posting, submit] = useState(false)
  const [job, update] = useState(null),
    [preview, setPreview] = useState(null)
  const branded = s.account.preset === 'molicat'
  const [hailuo, setHailuo] = useState(false)
  const linked = s.assets.find(
    (a) => episodeId === 'asset-' + a.id && ['h3', 'portrait'].includes(a.usage),
  )
  useEffect(() => {
    if (!linked) return
    const ctrl = new AbortController()
    setHailuo(linked.usage === 'h3')
    fetch(linked.url, { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw Error('无法读取账号内的原片')
        return r.blob()
      })
      .then((blob) => {
        if (!ctrl.signal.aborted)
          choose(new File([blob], linked.title + '.mp4', { type: 'video/mp4' }))
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) warn(e.message)
      })
    return () => ctrl.abort()
  }, [linked?.id])
  const repairs = s.assets.filter((a) => a.preset === 'moli-hailuo')
  const fileInput = useRef()
  const episode = s.episodes.find((e) => e.id === episodeId)
  const owner = episode?.id || ''
  const cards = s.captionVersions.filter((v) => !owner || v.episodeId === owner)
  const processing = posting || job?.status === 'processing'
  useEffect(() => {
    let live = true
    call('/drafts')
      .then((data) => {
        if (live) list(data)
      })
      .catch((e) => {
        if (live) warn(e.message)
      })
    return () => {
      live = false
    }
  }, [s])
  useEffect(() => {
    let live = true
    call('/jobs')
      .then((jobs) => {
        if (!live) return
        const last = sessionStorage.getItem(savedJob)
        const active =
          jobs.find((j) => j.id === last) || jobs.find((j) => j.status === 'processing')
        if (active?.mode === 'hailuo') setHailuo(true)
        if (active)
          update({
            ...active,
            status: 'processing',
            episode: active.id === last ? sessionStorage.getItem(savedJob + '.owner') || '' : '',
          })
        else sessionStorage.removeItem(savedJob)
      })
      .catch((e) => {
        if (live) warn(e.message)
      })
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!job?.id || job.status !== 'processing') return
    let live = true,
      timer
    async function check() {
      try {
        const next = await call('/status/' + job.id)
        if (!live) return
        update({ ...next, id: job.id, episode: job.episode })
        if (next.status === 'processing') {
          timer = setTimeout(check, 950)
          return
        }
        sessionStorage.removeItem(savedJob)
        if (next.status === 'done' && next.asset) await refresh()
        if (next.status === 'done' && next.draft) location.hash = editUrl(next.draft, job.episode)
        if (next.status === 'error') warn(next.error || '底片处理失败')
      } catch (e) {
        if (!live) return
        update(null)
        warn(e.message)
      }
    }
    check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [job?.id, job?.status, job?.episode, refresh])
  function pick(f) {
    over(false)
    if (!f || processing) return
    if (!/\.mp4$/i.test(f.name) || !f.size) {
      warn('请选择非空的 MP4 视频')
      return
    }
    if (f.size > 4 * 1024 ** 3) {
      warn('单个视频请控制在 4 GB 以内')
      return
    }
    warn('')
    choose(f)
    update(null)
  }
  async function start() {
    if (!file || processing) return
    submit(true)
    warn('')
    try {
      const form = new FormData()
      form.append('video', file)
      form.append('preset', hailuo ? 'moli-hailuo' : branded ? 'moli' : 'standard')
      if (!hailuo) form.append('captions', 'hud')
      const result = await call('/process', { method: 'POST', body: form })
      choose(null)
      if (result.asset) {
        update({ ...result, status: 'done', mode: 'hailuo' })
        await refresh()
        return
      }
      if (result.draft) {
        location.hash = editUrl(result.draft, owner)
        return
      }
      sessionStorage.setItem(savedJob, result.id)
      sessionStorage.setItem(savedJob + '.owner', owner)
      update({ id: result.id, status: 'processing', episode: owner, filename: file.name })
    } catch (e) {
      warn(e.message)
    } finally {
      submit(false)
    }
  }
  async function cancel() {
    try {
      await call('/cancel/' + job.id, { method: 'POST' })
      sessionStorage.removeItem(savedJob)
      update(null)
    } catch (e) {
      warn(e.message)
    }
  }
  return (
    <div className="caption-workspace">
      <section className="panel caption-import">
        <div className="section">
          <h2>{branded ? '茉莉工作室' : '竖版视频与字幕'}</h2>
          {branded && (
            <div className="moli-presets" role="group" aria-label="处理预设">
              {['480P 增强与字幕', '海螺 · 母图修复'].map((label, i) => (
                <button
                  key={label}
                  aria-pressed={hailuo === (i === 1)}
                  disabled={!!processing}
                  onClick={() => {
                    if (hailuo === (i === 1)) return
                    setHailuo(i === 1)
                    update(null)
                    warn('')
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {!hailuo && (
            <label>
              成片归属
              <select
                aria-label="成片归属"
                disabled={!!processing}
                value={owner}
                onChange={(e) => {
                  location.hash = 'captions' + (e.target.value ? '/' + e.target.value : '')
                }}
              >
                <option value="">独立成片</option>
                {s.episodes.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="caption-grid">
          <input
            ref={fileInput}
            hidden
            type="file"
            accept="video/mp4,.mp4"
            onChange={(e) => {
              pick(e.target.files[0])
              e.target.value = ''
            }}
          />
          {processing ? (
            <div className="caption-drop running">
              <Film size={26} />
              <strong>{job?.filename || file?.name}</strong>
              <progress max={100} value={job?.progress || undefined} />
              <span>
                {job?.message || '正在读取本地视频'}{' '}
                {job?.frame_total > 0 && ' · ' + job.progress + '%'}
              </span>
              {job?.id && (
                <button className="link" onClick={cancel}>
                  取消处理
                </button>
              )}
            </div>
          ) : file ? (
            <div className="caption-drop">
              <button className="icon unstage" aria-label="移除文件" onClick={() => choose(null)}>
                <X size={16} />
              </button>
              <FileVideo size={26} />
              <strong>{file.name}</strong>
              <span>{(file.size / 1024 ** 2).toFixed(1)} MB · 同一原片将自动复用已有底片</span>
              <button className="primary" onClick={start}>
                {hailuo ? '开始母图修复' : '准备底片并编辑字幕'} <ArrowRight size={16} />
              </button>
            </div>
          ) : (
            <button
              className={'caption-drop' + (drag ? ' hover' : '')}
              onClick={() => fileInput.current.click()}
              onDragOver={(e) => {
                e.preventDefault()
                over(true)
              }}
              onDragLeave={() => over(false)}
              onDrop={(e) => {
                e.preventDefault()
                pick(e.dataTransfer.files[0])
              }}
            >
              <UploadCloud size={28} />
              <strong>
                {hailuo ? '上传海螺 H3 原片' : branded ? '上传 480P 原片' : '上传 MP4 原片'}
              </strong>
              <span>
                {hailuo
                  ? '点击或拖入 MP4 · 768 × 1344 · 24 fps'
                  : branded
                    ? '点击选择或拖入 MP4 · 茉莉固定机位竖片'
                    : '保留完整画面 · 1080 × 1920 · 30 分钟以内'}
              </span>
            </button>
          )}
          {hailuo ? (
            <div className="caption-flow">
              <div>
                <ScanLine />
                <div>
                  <strong>对齐茉莉母图</strong>
                  <small>仅适用茉莉固定机位，背景不匹配时停止</small>
                </div>
              </div>
              <div>
                <ShieldCheck />
                <div>
                  <strong>修复右下角水印</strong>
                  <small>保留原声、原分辨率和 MoliCat 墙标</small>
                </div>
              </div>
              <div>
                <FolderOpen />
                <div>
                  <strong>另存至素材库</strong>
                  <small>保留原片，不添加字幕，可预览或下载</small>
                </div>
              </div>
            </div>
          ) : (
            <div className="caption-flow">
              <div>
                <ShieldCheck />
                <div>
                  <strong>{branded ? '去水印与墙标保护' : '账号专属底片'}</strong>
                  <small>
                    {branded ? '保留 MoliCat 墙标与原声' : '保留原画面与声音，不使用品牌母图'}
                  </small>
                </div>
              </div>
              <div>
                <ScanLine />
                <div>
                  <strong>{branded ? '增强至 1080P' : '适配竖版画布'}</strong>
                  <small>
                    {branded ? 'Real-ESRGAN · 保留无字幕底片' : '等比缩放，空白区域补黑边'}
                  </small>
                </div>
              </div>
              <div>
                <Captions />
                <div>
                  <strong>{branded ? '识别口播与关键词' : '本地字幕'}</strong>
                  <small>
                    {branded ? '实时校对 HUD 字幕，确认后导出' : '无语音或模型时可手写一整句字幕'}
                  </small>
                </div>
              </div>
            </div>
          )}
        </div>
        {job?.status === 'done' && job.asset && (
          <p className="info" role="status">
            {job.cached ? '已复用相同原片的修复版' : '修复完成，已另存至素材库'}
            {repairs.find((a) => a.id === job.asset) && (
              <button
                className="link"
                onClick={() => setPreview(repairs.find((a) => a.id === job.asset))}
              >
                预览本次修复
              </button>
            )}
          </p>
        )}
        {job?.status === 'done' && !job.draft && !job.asset && (
          <p className="info">
            {job.caption_note}　
            <a
              className="textlink"
              download={job.filename.replace(/\.mp4$/i, '_1080p.mp4')}
              href={base + '/video/' + job.id}
            >
              下载无字幕版
            </a>
          </p>
        )}
        {error && (
          <div className="warn" role="alert">
            {error}{' '}
            <button
              className="link"
              onClick={() => {
                warn('')
                refresh()
              }}
            >
              刷新
            </button>
          </div>
        )}
      </section>
      {hailuo && (
        <section className="panel">
          <div className="section">
            <h2>
              海螺修复记录 <span className="count">{repairs.length}</span>
            </h2>
            <a className="textlink" href="#assets">
              打开素材库 <ChevronRight size={15} />
            </a>
          </div>
          {!repairs.length && <p className="helper">修复完成后可在这里预览和下载无字幕底片。</p>}
          {repairs.map((v) => (
            <div className="caption-item" key={v.id}>
              <button
                className="caption-thumb"
                aria-label={'预览 ' + v.title}
                onClick={() => setPreview(v)}
              >
                <video muted playsInline preload="metadata" src={v.url + '#t=0.4'} />
                <Play size={16} fill="white" />
              </button>
              <div className="grow">
                <strong>{v.title}</strong>
                <small>
                  {v.duration.toFixed(2)} 秒　·　{v.frames} 帧　·　{date(v.created / 1000)}　·　
                  {v.audio ? '保留原声' : '无音轨'}
                </small>
              </div>
              <div className="caption-files">
                <a className="textlink" href={v.url} download={v.title + '.mp4'}>
                  <Download size={15} />
                  下载 MP4
                </a>
                <button className="soft" onClick={() => setPreview(v)}>
                  预览修复版
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
      {!hailuo && (
        <>
          <section className="panel">
            <div className="section">
              <h2>
                字幕草稿 <span className="count">{drafts?.length ?? '…'}</span>
              </h2>
              <small>共用本机底片 · 修改自动保存</small>
            </div>
            {drafts?.length === 0 && (
              <p className="helper">上传原片，识别完成后会在这里保留草稿。</p>
            )}
            {drafts?.map((d) => (
              <div className="caption-item" key={d.id}>
                <a
                  href={editUrl(d.id, owner)}
                  className="caption-thumb"
                  aria-label={'打开 ' + d.name}
                >
                  <video
                    muted
                    playsInline
                    preload="metadata"
                    src={base + '/drafts/' + d.id + '/video#t=0.4'}
                  />
                  <Play size={16} fill="white" />
                </a>
                <div className="grow">
                  <a href={editUrl(d.id, owner)}>
                    <strong>{d.name}</strong>
                  </a>
                  <small>
                    {clock(d.duration)}　·　{d.count} 句字幕　·　{date(d.updated)} 修改
                  </small>
                </div>
                <a
                  className="textlink clean-download"
                  href={base + '/drafts/' + d.id + '/video'}
                  download={d.name.replace(/\.mp4$/i, '_1080p.mp4')}
                >
                  <Download size={15} /> 无字幕底片
                </a>
                <a className="btn soft" href={editUrl(d.id, owner)}>
                  编辑字幕 <ChevronRight size={15} />
                </a>
              </div>
            ))}
          </section>
          <section className="panel">
            <div className="section">
              <h2>
                导出记录 <span className="count">{cards.length}</span>
              </h2>
              {episode && (
                <a href={'#projects/' + owner} className="textlink">
                  <FolderOpen size={16} />
                  {episode.title}
                </a>
              )}
            </div>
            {!cards.length && (
              <p className="helper">
                {episode
                  ? '确认导出后，成片会同步到本期的审片室。'
                  : '独立成片保存在这里。选择制作项目后导出，成片也会进入审片室。'}
              </p>
            )}
            {cards.map((v) => (
              <div className="caption-item" key={v.key}>
                <button className="soft" aria-label="预览成片" onClick={() => setPreview(v)}>
                  <Play size={16} />
                </button>
                <div className="grow">
                  <strong>{v.title}</strong>
                  <small>
                    {s.episodes.find((e) => e.id === v.episodeId)?.title || '独立成片'}　·　
                    {clock(v.duration)}
                  </small>
                </div>
                <div className="caption-files">
                  {[
                    [v.url, 'MP4'],
                    [v.srt, 'SRT'],
                    [v.csv, 'CSV'],
                  ].map(
                    ([url, ext]) =>
                      url && (
                        <a
                          key={ext}
                          className="textlink"
                          href={url}
                          download={v.title + '.' + ext.toLowerCase()}
                        >
                          {ext}
                        </a>
                      ),
                  )}
                  {v.episodeId ? (
                    <a className="btn soft" href={'#review/' + v.key}>
                      去审片
                    </a>
                  ) : (
                    <a className="btn soft" href={editUrl(v.draft)}>
                      编辑字幕
                    </a>
                  )}
                </div>
              </div>
            ))}
          </section>
        </>
      )}
      {preview && (
        <Modal title={preview.title} close={() => setPreview(null)}>
          <video
            src={preview.url}
            style={{ width: '100%', maxHeight: '65dvh' }}
            autoPlay
            playsInline
            controls
          />
        </Modal>
      )}
    </div>
  )
}
