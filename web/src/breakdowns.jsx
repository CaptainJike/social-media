import { RuntimeTools } from './runtime'
import { scope } from './scope'
import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  AudioLines,
  Bookmark,
  Check,
  Copy,
  Download,
  FileAudio,
  History,
  Link2,
  LoaderCircle,
  PencilLine,
  Plus,
  Search,
} from 'lucide-react'
import { IconButton, Badge, clock, day, Empty, useApp } from './ui'
import './breakdowns.css'

const api = scope + '/api/breakdowns'
async function request(path = '', options) {
  const response = await fetch(api + path, options)
  const data = await response.json()
  if (!response.ok) throw Error(data.error || '无法读取提取结果')
  return data
}
function asJson(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}
function srtTime(seconds) {
  return new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23).replace('.', ',')
}
const stamp = (seconds) => srtTime(seconds).slice(3, 10).replace(',', '.')
function download(record, srt) {
  const content = srt
    ? record.segments
        .map(
          ({ start, end, text }, i) =>
            i + 1 + '\n' + srtTime(start) + ' --> ' + srtTime(end) + '\n' + text + '\n',
        )
        .join('\n')
    : [
        record.title,
        record.author,
        record.source,
        '',
        '【发布文案】',
        record.body_text || '无',
        '',
        '【口播转写 · 请核对专名和数字】',
        ...record.segments.map((s) => stamp(s.start) + '  ' + s.text),
      ].join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  a.download = record.title.replace(/[/\\<>:"|?*]/g, '_').slice(0, 52) + (srt ? '.srt' : '.txt')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function Intake({ busy, submit }) {
  const picker = useRef(null)
  const [value, setValue] = useState('')
  return (
    <form
      className="panel ref-intake"
      onSubmit={(e) => {
        e.preventDefault()
        submit(asJson('POST', { text: value }))
      }}
    >
      <div className="ref-row">
        <label>
          <Link2 size={18} />
          <input
            aria-label="分享链接"
            maxLength={4096}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="粘贴公开分享链接或整段分享文字"
            disabled={busy}
          />
        </label>
        <button className="primary" disabled={busy || !value.trim()}>
          <AudioLines size={17} />
          提取口播
        </button>
        <button type="button" disabled={busy} onClick={() => picker.current.click()}>
          <FileAudio size={17} />
          本地音视频
        </button>
        <input
          type="file"
          hidden
          ref={picker}
          accept=".mp4,.mov,.m4a,.mp3,.wav,.mkv,.webm,.aac,.flac,.ogg"
          onChange={(e) => {
            const file = e.target.files[0]
            e.target.value = ''
            if (file)
              submit({
                method: 'POST',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'X-File-Name': encodeURIComponent(file.name),
                },
                body: file,
              })
          }}
        />
      </div>
      <p>公开作品或已获授权的本地文件 · 中文语音识别 · 512 MiB / 30 分钟以内 · 无需 API 密钥</p>
    </form>
  )
}

function SpeechLine({ cue, index, item, marked, mark, onSave }) {
  const [draft, change] = useState(null)
  const [saving, lock] = useState(false)
  const { notify } = useApp()
  async function save(e) {
    e.preventDefault()
    lock(true)
    try {
      const result = await request(
        '/' + item.id,
        asJson('PATCH', { index, text: draft, version: item.version || 0 }),
      )
      onSave(result)
      change(null)
      notify('校对已保存')
    } catch (e) {
      notify(e.message, true)
    } finally {
      lock(false)
    }
  }
  return (
    <li className={marked ? 'marked' : ''}>
      <time title={srtTime(cue.start) + ' – ' + srtTime(cue.end)}>{stamp(cue.start)}</time>
      {draft === null ? (
        <div className="ref-line">
          {cue.text}
          {cue.original && <small title={'识别原文　' + cue.original}> 已校对</small>}
        </div>
      ) : (
        <form className="ref-line" onSubmit={save}>
          <input
            aria-label="校对片段"
            autoFocus
            maxLength={1000}
            required
            value={draft}
            onChange={(e) => change(e.target.value)}
          />
          <div className="ref-row">
            <button className="soft" disabled={saving || !draft.trim()}>
              保存校对
            </button>
            <button type="button" className="soft" disabled={saving} onClick={() => change(null)}>
              取消
            </button>
            {cue.original && (
              <button type="button" className="soft" onClick={() => change(cue.original)}>
                填回原文
              </button>
            )}
          </div>
        </form>
      )}
      {draft === null && (
        <IconButton onClick={() => change(cue.text)} label="校对这句话">
          <PencilLine />
        </IconButton>
      )}
      <IconButton
        aria-pressed={marked}
        label={marked ? '移除标记' : '标记为拆解证据'}
        onClick={() => mark(index)}
      >
        <Bookmark fill={marked ? 'currentColor' : 'none'} />
      </IconButton>
    </li>
  )
}

const directions = {
  内容拆解: '开头让观众等什么？在哪一秒兑现？有哪些证据？',
  创意复刻: '保留原作的节奏或机制，换成自己的角色、情境和素材。',
  作品介绍: '作者做出了什么？谁会用得上？哪些说法值得核验？',
}
function Result({ item, onSave }) {
  const { edit, notify, s } = useApp()
  const draftKey = scope + '.breakdowns.' + item.id
  const [draft] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(draftKey)) || {}
    } catch {
      return {}
    }
  })
  const [query, search] = useState('')
  const [angle, choose] = useState(draft.angle || '内容拆解')
  const [notes, note] = useState(draft.notes || '')
  const [marked, select] = useState(draft.marked || [])
  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ angle, notes, marked }))
    } catch {
      notify('浏览器无法暂存标记，请及时保存为选题', true)
    }
  }, [draftKey, angle, notes, marked, notify])
  const [filtered, filter] = useState(false)
  const { title, author, platform, source, body_text, spoken_text, segments, id } = item
  const rows = segments
    .map((cue, i) => ({ cue, i }))
    .filter(
      ({ cue, i }) =>
        (!filtered || marked.includes(i)) &&
        cue.text.toLowerCase().includes(query.trim().toLowerCase()),
    )
  const picked = segments.filter((_, i) => marked.includes(i))
  function mark(i) {
    const next = marked.includes(i) ? marked.filter((x) => x !== i) : [...marked, i]
    select(next)
    if (!next.length) filter(false)
  }
  function propose() {
    const evidence = [
      angle + ' · ' + [author, title].filter(Boolean).join(' / '),
      notes.trim(),
      ...picked.map((s) => stamp(s.start) + '　' + s.text),
    ]
      .filter(Boolean)
      .join('\n')
    if (evidence.length > 1500) return notify('选题证据最多 1500 字，请减少标记或缩短笔记', true)
    edit({
      title: (angle + '｜' + title).slice(0, 90),
      kind: '爆款拆解',
      reference: id,
      budget: 0,
      source: source || title,
      evidence,
    })
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(spoken_text)
      notify('已复制口播')
    } catch {
      notify('无法访问剪贴板，可下载 TXT', true)
    }
  }
  return (
    <>
      <section className="panel ref-result">
        <div className="ref-row ref-meta">
          <Badge tone="blue">{platform}</Badge>
          {author && <strong>{author}</strong>}
          <span>
            {clock(Math.round(item.sourceDuration || item.duration))} · {segments.length} 段
          </span>
          {source && (
            <a href={source} target="_blank" rel="noreferrer">
              查看原作
              <ArrowUpRight size={14} />
            </a>
          )}
        </div>
        <h2>{title}</h2>
        <div className="ref-row">
          <a className="btn soft" href={'#knowledge/ref:' + id + '/video'}>
            爆款视频蒸馏
          </a>
          <a className="btn soft" href={'#knowledge/ref:' + id + '/author'}>
            博主蒸馏
          </a>
        </div>
        {body_text && (
          <details className="ref-body">
            <summary>
              发布文案 <small>{body_text.length} 字符</small>
            </summary>
            <p>{body_text}</p>
          </details>
        )}
        <div className="ref-row ref-tools">
          <h3>口播时间轴</h3>
          <button className="soft" onClick={copy}>
            <Copy size={14} />
            复制口播
          </button>
          <button className="soft" onClick={() => download(item, false)}>
            <Download size={14} />
            TXT
          </button>
          <button className="soft" onClick={() => download(item, true)}>
            <Download size={14} />
            SRT
          </button>
        </div>
        <div className="ref-row ref-search">
          <label>
            <Search size={15} />
            <input
              type="search"
              aria-label="搜索口播"
              placeholder="搜索口播关键词"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <button
            aria-pressed={filtered}
            disabled={!marked.length}
            className={filtered ? 'soft' : ''}
            onClick={() => filter(!filtered)}
          >
            <Bookmark size={15} />
            只看标记 {marked.length}
          </button>
        </div>
        <ol className="ref-list">
          {rows.map(({ cue, i }) => (
            <SpeechLine
              key={i}
              cue={cue}
              index={i}
              item={item}
              marked={marked.includes(i)}
              mark={mark}
              onSave={onSave}
            />
          ))}
          {!rows.length && <li>没有匹配的口播，试试其他关键词。</li>}
        </ol>
        <p className="ref-tip">
          {item.engine} · 首次准备 {(item.prepareMs / 1000).toFixed(1)} 秒，转写{' '}
          {(item.transcribeMs / 1000).toFixed(1)} 秒。专名、数字和时间点需核对，画面文字需单独查看。
        </p>
      </section>
      <section className="panel ref-idea">
        <h2>转成 {s.account.name} 选题</h2>
        <div className="ref-angles">
          {Object.keys(directions).map((d) => (
            <button key={d} aria-pressed={angle === d} onClick={() => choose(d)}>
              {d}
            </button>
          ))}
        </div>
        <textarea
          aria-label="拆解笔记"
          maxLength={1000}
          rows={4}
          value={notes}
          onChange={(e) => note(e.target.value)}
          placeholder={directions[angle]}
        />
        <p className="ref-tip">
          {picked.length
            ? '已标记 ' + picked.length + ' 段，将连同出处和笔记带入草稿。'
            : '点时间轴右侧的书签，把关键句和时间点带入草稿。'}
        </p>
        <button className="primary" onClick={propose}>
          <Plus size={17} />
          拟选题
        </button>
      </section>
    </>
  )
}

export function Breakdowns({ id }) {
  const { s, notify } = useApp()
  const [items, history] = useState([])
  const [item, setItem] = useState(null)
  const [job, setJob] = useState(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [loaded, ready] = useState(false)
  const selected = id || items[0]?.id
  useEffect(() => {
    let live = true
    request()
      .then((data) => {
        if (live) {
          history(data.items)
          if (data.job?.stage) setJob(data.job)
        }
      })
      .catch((e) => {
        if (live) setError(e.message)
      })
      .finally(() => {
        if (live) ready(true)
      })
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!selected) return
    let live = true
    request('/' + selected)
      .then((data) => {
        if (live) setItem(data)
      })
      .catch((e) => {
        if (live) setError(e.message)
      })
    return () => {
      live = false
    }
  }, [selected])
  useEffect(() => {
    if (!job?.stage) return
    let live = true,
      timer
    async function poll() {
      try {
        const { job: current } = await request('/status')
        if (!live) return
        if (!current || current.key !== job.key) throw Error('提取任务已变化，请刷新查看最新记录')
        if (current.stage) return setJob(current)
        if (current.error) {
          setJob(current)
          return setError(current.error)
        }
        const data = await request()
        if (!live) return
        setJob(current)
        history(data.items)
        location.hash = 'breakdowns/' + current.id
        notify(current.reused ? '已复用本机口播，无需再次识别' : '口播已保存到本机')
      } catch (e) {
        if (live) {
          setError(e.message)
          setJob(null)
        }
      }
    }
    timer = setTimeout(poll, 800)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [job, notify])
  async function submit(options) {
    setPending(true)
    setJob(null)
    setError('')
    try {
      const { key } = await request('', options)
      setJob({ key, stage: '准备提取' })
    } catch (e) {
      setError(e.message)
    } finally {
      setPending(false)
    }
  }
  const busy = pending || !!job?.stage
  const active = item && selected === item.id
  return (
    <div className="ref-page">
      {(!s.runtime.model || !s.runtime.recognition) && (
        <details className="panel recognition-info">
          <summary>口播转写需要本地识别模型 · 查看安装选项</summary>
          <RuntimeTools compact parts={s.runtime.model ? ['recognition'] : ['speech']} />
        </details>
      )}
      <Intake busy={busy || !loaded} submit={submit} />
      {busy && (
        <div role="status" className="panel ref-status">
          <LoaderCircle size={16} />
          {job?.stage || '接收输入'}
          {job?.metadata?.title && ' · ' + job.metadata.title}
        </div>
      )}
      {error && (
        <div className="panel ref-error" role="alert">
          {error}
          {job?.metadata?.body_text && <p>已读到发布文案　{job.metadata.body_text}</p>}
        </div>
      )}
      <div className="ref-grid">
        {active ? (
          <Result
            key={item.id}
            item={item}
            onSave={(result) => setItem((old) => (old?.id === result.id ? result : old))}
          />
        ) : (
          <section className="panel ref-result">
            <Empty
              text={
                selected && !error
                  ? '正在读取口播…'
                  : '从一个公开链接或本地文件开始，提取带时间码的口播。'
              }
            />
          </section>
        )}
        <section className="panel ref-history">
          <h2>
            <History size={17} />
            提取记录 <span className="count">{items.length}</span>
          </h2>
          {items.length === 0 && (
            <p className="ref-tip">只保存文案、时间轴和来源，处理完成后清理临时音视频。</p>
          )}
          {items.map((row) => (
            <a
              key={row.id}
              href={'#breakdowns/' + row.id}
              aria-current={selected === row.id ? 'page' : undefined}
            >
              <strong>{row.title}</strong>
              <span>
                {row.author || row.platform} · {clock(Math.round(row.duration))} ·{' '}
                {day(row.created)} {selected === row.id && <Check size={15} />}
              </span>
            </a>
          ))}
        </section>
      </div>
    </div>
  )
}
