import { VideoThumb } from './collections'
import { useLoad } from './task'
import { findId, sourceVideos } from './versions.mjs'
import { RuntimeTools } from './runtime'
import { ratios, languages, aspectRatios } from '../../modules/topics/preferences.mjs'
import { scope, request } from './scope'
import { memo, useEffect, useState, useMemo } from 'react'
import {
  UploadCloud, FileVideo, ChevronRight, Captions, Download, ShieldCheck, ScanLine, Play,
  FolderOpen, X, ArrowRight, Film,
} from 'lucide-react'
import { Link, Action, IconButton, Tabs, clock, useApp, Modal, topicVideo, Fold, Field, Heading, Hint, usePicker } from './ui'
import './captions.css?lazy'

const base = scope + '/api/captions'
const savedJob = scope + '.videoJob'
const call = (path, options) =>
  request('captions' + path, options, '视频处理请求失败', '字幕引擎未就绪，请稍后重试')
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
      <Link soft href="#topics">先创建项目</Link>
    )
  return (
    <>
      <Action soft onClick={() => toggle(true)}>归入项目</Action>
      {open && (
        <Modal
          title="归入项目并审片"
          close={() => toggle(false)}
          onSubmit={async (ev) => {
            ev.preventDefault()
            const episode = new FormData(ev.currentTarget).get('owner')
            if (await run({ type: 'attach', version: v.key, episode }, '已归入项目，原文件保持不变')) {
              toggle(false)
              location.hash = 'review/' + v.key
            }
          }}
        >
          <Field label="选择制作项目" required name="owner" options={s.episodes} />
          <Hint>直接使用已导出的成片，无需再次转码。请先确认项目归属。</Hint>
          <footer><button type="submit" className="primary" disabled={busy}>归入并审片</button></footer>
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
  const target = aspectRatios[ratio]
  const aspect = meta.width / meta.height
  const padded = target && Math.abs(aspect - target) > 0.01
  return (
    <div className="source-format">
      原片 {meta.width} × {meta.height}
      {Number.isFinite(meta.duration) && ' · ' + clock(meta.duration)}
      {padded && (
        <>
          <span>当前画幅会在{aspect > target ? '上下' : '左右'}补黑边</span>
          <Action link onClick={() => change('source')}>改为跟随原片</Action>
        </>
      )}
    </div>
  )
}
function ProcessingSteps({ hailuo, branded, ratio }) {
  const steps = hailuo
    ? [
        [ScanLine, '对齐本账号母图', '仅适用固定机位，背景不匹配时停止'],
        [ShieldCheck, '修复右下角水印', '保留原声、原分辨率和原有墙标'],
        [FolderOpen, '另存至素材库', '保留原片，不添加字幕，可预览或下载'],
      ]
    : branded
      ? [
          [ShieldCheck, '去水印与墙标保护', '保留原有墙标与原声'],
          [ScanLine, '增强至 1080P', 'Real-ESRGAN · 保留无字幕底片'],
          [Captions, '识别口播与关键词', '实时校对 HUD 字幕，确认后导出'],
        ]
      : [
          [ShieldCheck, '原片与声音', '保留原画面和原声'],
          [
            ScanLine,
            '适配所选画幅',
            ratio === 'source' ? '沿用原片尺寸，奇数边补齐至偶数' : '等比缩放，空白区域补黑边',
          ],
          [Captions, '本地字幕', '可按播放位置手动分句，无需语音模型'],
        ]
  return (
    <div className="caption-flow">
      {steps.map(([Icon, title, hint]) => (
        <div key={title}>
          <Icon />
          <div>
            <strong>{title}</strong>
            <small>{hint}</small>
          </div>
        </div>
      ))}
    </div>
  )
}

function Thumbnail({ src }) {
  return (
    <>
      <VideoThumb src={src} />
      <Play size={16} fill="white" />
    </>
  )
}

function History({ title, rows, action, empty, children }) {
  return (
    <section className="panel">
      <Heading title={title} count={rows?.length ?? '…'}>{action}</Heading>
      {rows?.length === 0 ? <Hint>{empty}</Hint> : rows?.map(children)}
    </section>
  )
}

const Draft = memo(function Draft({ draft: d, owner }) {
  const url = editUrl(d.id, owner)
  const video = base + '/drafts/' + d.id + '/video'
  return (
    <div className="caption-item">
      <a href={url} className="caption-thumb" aria-label={'打开 ' + d.name}><Thumbnail src={video} /></a>
      <div className="grow">
        <a href={url}><strong>{d.name}</strong></a>
        <small>{clock(d.duration)}　·　{d.count} 句字幕　·　{date(d.updated)} 修改</small>
      </div>
      <a className="textlink clean-download" href={video} download={d.name.replace(/\.mp4$/i, '_无字幕底片.mp4')}>
        <Download size={15} /> 无字幕底片
      </a>
      <Link soft href={url}>编辑字幕 <ChevronRight size={15} /></Link>
    </div>
  )
})

const Output = memo(function Output({ v, repair, preview, episode }) {
  const play = () => preview(v)
  const files = repair
    ? [[v.url, 'MP4']]
    : [
        [v.url, 'MP4'],
        [v.srt, 'SRT'],
        [v.csv, 'CSV'],
      ]
  return (
    <div className="caption-item">
      {repair ? (
        <button className="caption-thumb" aria-label={'预览 ' + v.title} onClick={play}>
          <Thumbnail src={v.url} />
        </button>
      ) : (
        <Action soft aria-label="预览成片" onClick={play} icon={Play} />
      )}
      <div className="grow">
        <strong>{v.title}</strong>
        <small>
          {repair
            ? [
                v.duration.toFixed(2) + ' 秒',
                v.frames + ' 帧',
                date(v.created / 1000),
                v.audio ? '保留原声' : '无音轨',
              ].join('　·　')
            : (episode || '独立成片') + '　·　' + clock(v.duration)}
        </small>
      </div>
      <div className="caption-files">
        {files.map(
          ([url, ext]) =>
            url && (
              <Link key={ext} text href={url} download={v.title + '.' + ext.toLowerCase()}>
                {repair && (
                  <>
                    <Download size={15} />
                    下载{' '}
                  </>
                )}
                {ext}
              </Link>
            ),
        )}
        {repair ? (
          <Action soft onClick={play}>预览修复版</Action>
        ) : v.episodeId ? (
          <Link soft href={'#review/' + v.key}>去审片</Link>
        ) : (
          <>
            <AssignVersion v={v} />
            <Link soft href={editUrl(v.draft)}>编辑字幕</Link>
          </>
        )}
      </div>
    </div>
  )
})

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
  const originals = sourceVideos(s.assets)
  const episode = findId(s.episodes, episodeId)
  // Preselect a topic's video on entry only. Changing the export destination keeps the chosen file.
  const [entryVideo] = useState(() => topicVideo(s, episode))
  const linked = (episodeId?.startsWith('asset-') && findId(originals, episodeId.slice(6))) || entryVideo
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
  const repairs = useMemo(() => s.assets.filter((a) => a.preset === 'moli-hailuo'), [s.assets])
  const repaired = job?.asset && findId(repairs, job.asset)
  const fileInput = usePicker('video/mp4,.mp4', pick)
  const owner = episode?.id || ''
  const cards = useMemo(
    () => s.captionVersions.filter((v) => !v.returned && (!owner || v.episodeId === owner)),
    [s.captionVersions, owner],
  )
  const processing = posting || job?.status === 'processing'
  const enabled = s.runtime.captions
  useLoad([s], enabled && ((signal) => call('/drafts', { signal })), list, warn)
  useLoad(
    [enabled],
    enabled && ((signal) => call('/jobs', { signal })),
    (jobs) => {
      const last = sessionStorage.getItem(savedJob)
      const active = jobs.find((j) => j.id === last) || jobs.find((j) => j.status === 'processing')
      if (!active) return sessionStorage.removeItem(savedJob)
      if (active.mode === 'hailuo') setMode('moli-hailuo')
      update({
        ...active,
        status: 'processing',
        episode: active.id === last ? sessionStorage.getItem(savedJob + '.owner') || '' : '',
      })
    },
    warn,
  )
  useLoad(
    [job?.id, job?.status, job?.episode, refresh],
    job?.id && job.status === 'processing' && ((signal) => call('/status/' + job.id, { signal })),
    (next) => {
      update({ ...next, id: job.id, episode: job.episode })
      if (next.status === 'processing') return 950
      sessionStorage.removeItem(savedJob)
      if (next.status === 'error') warn(next.error || '底片处理失败')
      if (next.status === 'done' && next.asset) refresh()
      if (next.status === 'done' && next.draft) location.hash = editUrl(next.draft, job.episode)
    },
    (message) => {
      update(null)
      warn(message)
    },
  )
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
        <RuntimeTools part="captions" />
      </section>
    )
  const videoOptions = () => (
    <div className="section video-options">
      {!!originals.length && (
        <Field
          plain
          label="素材库"
          aria-label="选用素材库视频"
          disabled={!!processing}
          value={file?.asset || ''}
          onValue={(id) => take(findId(originals, id))}
          empty="选择已有 MP4"
          options={originals}
        />
      )}
      {!hailuo && !branded && (
        <Field plain label="输出画幅" disabled={!!processing} value={ratio} onValue={setRatio} options={ratios} />
      )}
      {!hailuo && (
        <Field
          plain
          label="识别语言"
          disabled={!!processing}
          value={language}
          onValue={setLanguage}
          options={languages}
        />
      )}
    </div>
  )
  const presets = () => (
    <Heading title="视频与字幕">
      {(enhancement || repair) && (
        <Tabs
          className="studio-presets"
          role="group"
          aria-label="处理预设"
          options={[
            ['standard', '通用处理'],
            ...(enhancement ? [['moli', '480P 增强与字幕']] : []),
            ...(repair ? [['moli-hailuo', '海螺 · 母图修复']] : []),
          ]}
          value={mode}
          disabled={!!processing}
          change={(key) => {
            setMode(key)
            update(null)
            warn('')
          }}
        />
      )}
      {!hailuo && (
        <Field
          plain
          label="成片归属"
          aria-label="成片归属"
          disabled={!!processing}
          value={owner}
          onValue={(id) => {
            location.hash = 'captions' + (id ? '/' + id : '')
          }}
          empty="独立成片"
          options={s.episodes}
        />
      )}
    </Heading>
  )
  const importArea = () => (
    <div className="caption-grid">
      {fileInput.input}
      {processing ? (
        <div className="caption-drop running">
          <Film size={26} />
          <strong>{job?.filename || file?.name}</strong>
          <progress max={100} value={job?.progress || undefined} />
          <span>{job?.message || '正在读取本地视频'} {job?.frame_total > 0 && ' · ' + job.progress + '%'}</span>
          {job?.id && (
            <Action link onClick={cancel}>取消处理</Action>
          )}
        </div>
      ) : file ? (
        <div className="caption-drop">
          <IconButton label="移除文件" className="unstage" onClick={() => choose(null)} icon={X} />
          <FileVideo size={26} />
          <strong>{file.name}</strong>
          <span>
            {file.asset ? '本账号素材' : (file.size / 1024 ** 2).toFixed(1) + ' MiB'} ·
            同一原片和处理设置会复用草稿
          </span>
          {!branded && !hailuo && <SourceFormat file={file} ratio={ratio} change={setRatio} />}
          <Action primary onClick={start}>{hailuo ? '开始母图修复' : '准备底片并编辑字幕'} <ArrowRight size={16} /></Action>
        </div>
      ) : (
        <button
          className={'caption-drop' + (drag ? ' hover' : '')}
          onClick={fileInput.open}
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
          <strong>{hailuo ? '上传海螺 H3 原片' : branded ? '上传 480P 原片' : '上传 MP4 原片'}</strong>
          <span>
            {hailuo
              ? '点击或拖入 MP4 · 768 × 1344 · 24 fps'
              : branded
                ? '点击选择或拖入 MP4 · 固定机位竖片'
                : 'MP4 · 4 GiB 以内 · 最长 30 分钟 · 最高 60 fps'}
          </span>
        </button>
      )}
      <ProcessingSteps hailuo={hailuo} branded={branded} ratio={ratio} />
    </div>
  )
  return (
    <div className="caption-workspace">
      <section className="panel caption-import">
        {presets()}
        {videoOptions()}
        {branded && !s.runtime.enhancement && <RuntimeTools part="enhancement" />}
        {(branded || hailuo) && !s.runtime.plate && !s.options.plateAsset && (
          <p className="warn">请在创作规则中选择固定机位母图，或切换通用处理。</p>
        )}
        {branded && !s.runtime.weights && <p className="warn">请按模型清单准备固定机位增强权重。</p>}
        {!hailuo && (!s.runtime.model || !s.runtime.recognition) && (
          <Fold className="recognition-info" title="可使用手动字幕 · 准备自动识别"><RuntimeTools part="speech" /></Fold>
        )}
        {importArea()}
        {job?.status === 'done' && job.asset && (
          <p className="info" role="status">
            {job.cached ? '已复用相同原片的修复版' : '修复完成，已另存至素材库'}
            {repaired && (
              <Action link onClick={() => setPreview(repaired)}>预览本次修复</Action>
            )}
          </p>
        )}
        {job?.status === 'done' && !job.draft && !job.asset && (
          <p className="info">
            {job.caption_note}　
            <Link text
              download={job.filename.replace(/\.mp4$/i, '_无字幕底片.mp4')}
              href={base + '/video/' + job.id}
            >
              下载无字幕版
            </Link>
          </p>
        )}
        {error && (
          <div className="warn" role="alert">
            {error}{' '}
            <Action
              link
              onClick={() => {
                warn('')
                refresh()
              }}
            >
              刷新
            </Action>
          </div>
        )}
      </section>
      {hailuo ? (
        <History title="海螺修复记录" rows={repairs} empty="修复完成后可在这里预览和下载无字幕底片。"
          action={<Link text href="#assets">打开素材库 <ChevronRight size={15} /></Link>}>
          {v => <Output key={v.id} v={v} repair preview={setPreview} />}
        </History>
      ) : (
        <>
          <History title="字幕草稿" rows={drafts} empty="准备底片后，手写和自动识别的字幕都会保存在这里。"
            action={<small>共用本机底片 · 修改自动保存</small>}>
            {d => <Draft key={d.id} draft={d} owner={owner} />}
          </History>
          <History title="导出记录" rows={cards}
            empty={episode ? '确认导出后，成片会同步到本期的审片室。' : '独立成片保存在这里。选择制作项目后导出，成片也会进入审片室。'}
            action={episode && <Link href={'#projects/' + owner} text><FolderOpen size={16} />{episode.title}</Link>}>
            {v => <Output key={v.key} v={v} episode={findId(s.episodes, v.episodeId)?.title} preview={setPreview} />}
          </History>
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
