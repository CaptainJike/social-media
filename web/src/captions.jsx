import { RuntimeTools } from './runtime'
import { ratios, languages } from '../../modules/topics/preferences.mjs'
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
import { IconButton, clock, useApp, Modal, topicVideo } from './ui'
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
function AssignVersion({ v }) {
  const { s, run, busy } = useApp()
  const [open, toggle] = useState(false)
  if (!s.episodes.length)
    return (
      <a className="btn soft" href="#topics">
        先创建项目
      </a>
    )
  return (
    <>
      <button className="soft" onClick={() => toggle(true)}>
        归入项目
      </button>
      {open && (
        <Modal title="归入项目并审片" close={() => toggle(false)}>
          <form
            onSubmit={async (ev) => {
              ev.preventDefault()
              const episode = new FormData(ev.currentTarget).get('owner')
              if (
                await run({ type: 'attach', version: v.key, episode }, '已归入项目，原文件保持不变')
              ) {
                toggle(false)
                location.hash = 'review/' + v.key
              }
            }}
          >
            <label className="field">
              <span>选择制作项目</span>
              <select required name="owner">
                {s.episodes.map((e) => (
                  <option value={e.id} key={e.id}>
                    {e.title}
                  </option>
                ))}
              </select>
            </label>
            <p className="helper">直接使用已导出的成片，无需再次转码。请先确认项目归属。</p>
            <footer>
              <button type="submit" className="primary" disabled={busy}>
                归入并审片
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  )
}
function editUrl(draft, episode) {
  return '#captions/' + (episode || '_') + '/' + draft
}
function SourceFormat({ file, ratio, change }) {
  const [meta, setMeta] = useState(null)
  useEffect(() => {
    if (!file) return
    const video = document.createElement('video')
    const src = file.asset ? file.url : URL.createObjectURL(file)
    video.preload = 'metadata'
    video.onloadedmetadata = () => {
      if (video.videoWidth && video.videoHeight)
        setMeta({
          file,
          width: video.videoWidth,
          height: video.videoHeight,
          duration: video.duration,
        })
    }
    video.src = src
    return () => {
      video.onloadedmetadata = null
      video.removeAttribute('src')
      video.load()
      if (!file.asset) URL.revokeObjectURL(src)
    }
  }, [file])
  if (!meta || meta.file !== file) return null
  const target = { vertical: 9 / 16, horizontal: 16 / 9, square: 1 }[ratio]
  const aspect = meta.width / meta.height
  const padded = target && Math.abs(aspect - target) > 0.01
  return (
    <div className="source-format">
      原片 {meta.width} × {meta.height}
      {Number.isFinite(meta.duration) && ' · ' + clock(meta.duration)}
      {padded && (
        <>
          <span>当前画幅会在{aspect > target ? '上下' : '左右'}补黑边</span>
          <button type="button" className="link" onClick={() => change('source')}>
            改为跟随原片
          </button>
        </>
      )}
    </div>
  )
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
  const { enhancement, repair } = s.options
  const [mode, setMode] = useState(enhancement ? 'moli' : 'standard')
  const [ratio, setRatio] = useState(s.options.ratio)
  const [language, setLanguage] = useState(s.options.language)
  const branded = enhancement && mode === 'moli',
    hailuo = repair && mode === 'moli-hailuo'
  const originals = s.assets.filter(
    (a) => a.type === 'video' && a.url && (!a.format || a.format.toLowerCase() === 'mp4'),
  )
  // Preselect a topic's video on entry only. Changing the export destination keeps the chosen file.
  const [entryVideo] = useState(() =>
    topicVideo(
      s,
      s.episodes.find((e) => e.id === episodeId),
    ),
  )
  const linked = originals.find((a) => episodeId === 'asset-' + a.id) ?? entryVideo
  function take(a) {
    if (!a) {
      choose(null)
      return
    }
    if (a.bytes > 4 * 1024 ** 3) {
      warn('素材超过 4 GiB，请先截取需要的片段')
      return
    }
    warn('')
    setMode(
      a.usage === 'h3' && repair
        ? 'moli-hailuo'
        : a.usage === 'portrait' && enhancement
          ? 'moli'
          : 'standard',
    )
    choose({ name: a.title, size: a.bytes, asset: a.id, url: a.url })
  }
  useEffect(() => {
    if (linked) take(linked)
  }, [linked?.id])
  const repairs = s.assets.filter((a) => a.preset === 'moli-hailuo')
  const fileInput = useRef()
  const episode = s.episodes.find((e) => e.id === episodeId)
  const owner = episode?.id || ''
  const cards = s.captionVersions.filter((v) => !v.returned && (!owner || v.episodeId === owner))
  const processing = posting || job?.status === 'processing'
  useEffect(() => {
    let live = true
    if (!s.runtime.captions) return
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
    if (!s.runtime.captions) return
    call('/jobs')
      .then((jobs) => {
        if (!live) return
        const last = sessionStorage.getItem(savedJob)
        const active =
          jobs.find((j) => j.id === last) || jobs.find((j) => j.status === 'processing')
        if (active?.mode === 'hailuo') setMode('moli-hailuo')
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
  }, [s.runtime.captions])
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
      warn('单个视频请控制在 4 GiB 以内')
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
      if (!file.asset) form.append('video', file)
      form.append('ratio', ratio)
      form.append('language', language)
      form.append('preset', hailuo ? 'moli-hailuo' : branded ? 'moli' : 'standard')
      if (!hailuo) form.append('captions', 'hud')
      const result = await call('/process', {
        method: 'POST',
        body: form,
        headers: file.asset ? { 'X-Asset-ID': file.asset } : {},
      })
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
  if (!s.runtime.captions)
    return (
      <section className="panel caption-import">
        <h2>准备本地视频工具</h2>
        <p>首次制作时安装一次即可。添加字幕可以手动完成，语音模型按需下载。</p>
        <RuntimeTools parts={['captions']} compact />
      </section>
    )
  return (
    <div className="caption-workspace">
      <section className="panel caption-import">
        <div className="section">
          <h2>视频与字幕</h2>
          {(enhancement || repair) && (
            <div className="studio-presets" role="group" aria-label="处理预设">
              {[
                ['standard', '通用处理'],
                ...(enhancement ? [['moli', '480P 增强与字幕']] : []),
                ...(repair ? [['moli-hailuo', '海螺 · 母图修复']] : []),
              ].map(([key, label]) => (
                <button
                  key={key}
                  aria-pressed={mode === key}
                  disabled={!!processing}
                  onClick={() => {
                    setMode(key)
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
        <div className="section video-options">
          {!!originals.length && (
            <label>
              素材库
              <select
                aria-label="选用素材库视频"
                disabled={!!processing}
                value={file?.asset || ''}
                onChange={(e) => take(originals.find((a) => a.id === e.target.value))}
              >
                <option value="">选择已有 MP4</option>
                {originals.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!hailuo && !branded && (
            <label>
              输出画幅
              <select
                disabled={!!processing}
                value={ratio}
                onChange={(e) => setRatio(e.target.value)}
              >
                {ratios.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!hailuo && (
            <label>
              识别语言
              <select
                disabled={!!processing}
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
              >
                {languages.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {branded && !s.runtime.enhancement && <RuntimeTools parts={['enhancement']} compact />}
        {(branded || hailuo) && !s.runtime.plate && !s.options.plateAsset && (
          <p className="warn">请在创作规则中选择固定机位母图，或切换通用处理。</p>
        )}
        {branded && !s.runtime.weights && (
          <p className="warn">请按模型清单准备固定机位增强权重。</p>
        )}
        {!hailuo && (!s.runtime.model || !s.runtime.recognition) && (
          <details className="recognition-info">
            <summary>可使用手动字幕 · 准备自动识别</summary>
            <RuntimeTools compact parts={s.runtime.model ? ['recognition'] : ['speech']} />
          </details>
        )}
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
              <IconButton label="移除文件" className="unstage" onClick={() => choose(null)}>
                <X />
              </IconButton>
              <FileVideo size={26} />
              <strong>{file.name}</strong>
              <span>
                {file.asset ? '本账号素材' : (file.size / 1024 ** 2).toFixed(1) + ' MiB'} ·
                同一原片和处理设置会复用草稿
              </span>
              {!branded && !hailuo && <SourceFormat file={file} ratio={ratio} change={setRatio} />}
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
                    ? '点击选择或拖入 MP4 · 固定机位竖片'
                    : 'MP4 · 4 GiB 以内 · 最长 30 分钟 · 最高 60 fps'}
              </span>
            </button>
          )}
          {hailuo ? (
            <div className="caption-flow">
              <div>
                <ScanLine />
                <div>
                  <strong>对齐本账号母图</strong>
                  <small>仅适用固定机位，背景不匹配时停止</small>
                </div>
              </div>
              <div>
                <ShieldCheck />
                <div>
                  <strong>修复右下角水印</strong>
                  <small>保留原声、原分辨率和 原有墙标</small>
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
                  <strong>{branded ? '去水印与墙标保护' : '原片与声音'}</strong>
                  <small>{branded ? '保留原有墙标与原声' : '保留原画面和原声'}</small>
                </div>
              </div>
              <div>
                <ScanLine />
                <div>
                  <strong>{branded ? '增强至 1080P' : '适配所选画幅'}</strong>
                  <small>
                    {branded
                      ? 'Real-ESRGAN · 保留无字幕底片'
                      : ratio === 'source'
                        ? '沿用原片尺寸，奇数边补齐至偶数'
                        : '等比缩放，空白区域补黑边'}
                  </small>
                </div>
              </div>
              <div>
                <Captions />
                <div>
                  <strong>{branded ? '识别口播与关键词' : '本地字幕'}</strong>
                  <small>
                    {branded
                      ? '实时校对 HUD 字幕，确认后导出'
                      : '可按播放位置手动分句，无需语音模型'}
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
              download={job.filename.replace(/\.mp4$/i, '_无字幕底片.mp4')}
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
              <p className="helper">准备底片后，手写和自动识别的字幕都会保存在这里。</p>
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
                  download={d.name.replace(/\.mp4$/i, '_无字幕底片.mp4')}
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
                    <>
                      <AssignVersion v={v} />
                      <a className="btn soft" href={editUrl(v.draft)}>
                        编辑字幕
                      </a>
                    </>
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
