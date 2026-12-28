import { TemplatePicker } from './distill'
import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Plus,
  Trash2,
  Upload,
  Film,
  Play,
  Save,
  FolderOpen,
  Copy,
  Undo2,
} from 'lucide-react'
import { ratios } from '../../modules/topics/preferences.mjs'
import { preflight } from '../../modules/topics/preflight.mjs'
import { scope } from './scope'
import { uploadAsset } from './asset-upload'
import { IconButton, useApp, versions, versionLabel } from './ui'
import { RuntimeTools } from './runtime'
import './storyboard.css'

const scriptOf = (shots) => shots.map((s) => s.line).join('\n')
const blank = (line = '', asset = '') => ({ line, visual: '', asset, offsetFrames: 0, frames: 90 })
const seconds = (f) => +(f / 30).toFixed(3)
const kinds = { local: '字幕草稿', opentv: 'OpenTV 画布', concat: 'Concat 工程' }
function splitScript(script) {
  const lines = []
  for (const chunk of script.split(/\r?\n|(?<=[。！？!?])/u)) {
    let line = ''
    for (const char of chunk.trim()) {
      if (line.length + char.length > 24) {
        lines.push(line)
        line = ''
      }
      line += char
    }
    if (line) lines.push(line)
  }
  return lines
}
async function api(path, body, signal) {
  const res = await fetch(scope + '/api/' + path, {
    signal,
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error)
  return data
}
export function Storyboard({ id }) {
  const { s } = useApp()
  const e = s.episodes.find((x) => x.id === id)
  const [initial, set] = useState(null),
    [error, fail] = useState('')
  useEffect(() => {
    if (!e) return
    const ctrl = new AbortController()
    api('board/' + id, null, ctrl.signal)
      .then(set)
      .catch((x) => {
        if (!ctrl.signal.aborted) fail(x.message)
      })
    return () => ctrl.abort()
  }, [id, !!e])
  if (!e || !initial)
    return (
      <div className="panel">
        <a href="#projects">返回项目</a>
        <p>{!e ? '当前账号没有这个项目' : error || '正在读取分镜…'}</p>
      </div>
    )
  return <Board episode={e} initial={initial} />
}

function TimeField({ label, value, change, min = 0, disabled }) {
  const [raw, set] = useState(null)
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max="300"
        step="any"
        disabled={disabled}
        value={raw ?? seconds(value)}
        onChange={(ev) => {
          set(ev.target.value)
          change(Math.round(Number(ev.target.value) * 30))
        }}
        onBlur={() => set(null)}
      />
    </label>
  )
}

function Board({ episode: e, initial }) {
  const { s, refresh, notify } = useApp()
  const topic = s.topics.find((t) => t.id === e.topic)
  const [board, set] = useState(() =>
    initial.revision ? initial : { ...initial, script: topic?.hook || '' },
  )
  const [sources, catalog] = useState(initial.sources),
    [outputs, results] = useState(initial.outputs)
  const [selected, select] = useState(0),
    [busy, work] = useState(''),
    [error, fail] = useState('')
  const [last, remember] = useState(null),
    [dirty, mark] = useState(false),
    [editors, show] = useState(null)
  const [search, filter] = useState('')
  const [duration, limit] = useState(null)
  const leaving = useRef(false)
  const upload = useRef(),
    player = useRef(),
    controller = useRef()
  const { script, shots, ratio, revision } = board
  const shot = shots[selected]
  const media = sources.find((a) => a.id === shot?.asset)
  const frames = shots.reduce((n, x) => n + x.frames, 0)
  const missing = shots.filter((x) => !sources.some((a) => a.id === x.asset)).length
  const changed = script !== scriptOf(shots)
  const check = preflight({ title: e.title, text: script, tags: '', options: s.options })
  const locked = !!busy
  const selectedVideo = media?.video
  const current = outputs.filter((o) => o.revision === revision && o.available && !dirty)
  const canCut = shots.length && !changed && !missing
  const own = e.id
  const returned = versions(s).filter((v) => v.returned && v.episode.id === own)
  const bound = sources.filter((a) => a.group !== '素材库')
  useEffect(() => {
    if (!dirty && !locked) return
    const warn = (ev) => {
      ev.preventDefault()
      ev.returnValue = ''
    }
    const stay = (ev) => {
      if (leaving.current) return
      if (locked || !window.confirm('分镜改动尚未保存，确定离开？')) {
        history.replaceState(history.state, '', '#projects/' + own + '/board')
        ev.stopImmediatePropagation()
      }
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('hashchange', stay, true)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('hashchange', stay, true)
    }
  }, [dirty, locked, own])
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    limit(null)
    filter('')
  }, [shot?.asset])
  function update(patch) {
    fail('')
    mark(true)
    set({ ...board, ...patch })
  }
  function choose(index) {
    select(index)
    filter('')
  }
  function replace(rows, index) {
    if (rows.length > 40) return fail('单个项目最多 40 镜，请先精简脚本。')
    remember({ board, selected })
    update({ shots: rows, script: scriptOf(rows) })
    choose(Math.max(0, Math.min(index, rows.length - 1)))
  }
  function edit(patch) {
    const rows = shots.map((x, i) => (i === selected ? { ...x, ...patch } : x))
    update({ shots: rows, ...('line' in patch ? { script: scriptOf(rows) } : {}) })
  }
  function split() {
    const lines = splitScript(script)
    if (!lines.length) return fail('请填写脚本，或添加一个空镜头。')
    if (lines.length > 40) return fail('单个项目最多 40 镜，请先精简脚本。')
    const used = new Set()
    const rows = lines.map((line, i) => {
      const found = shots.findIndex((x, j) => x.line === line && !used.has(j))
      if (found >= 0) {
        used.add(found)
        return shots[found]
      }
      return blank(
        line,
        !i && !shots.length && sources.some((a) => a.id === topic?.asset) ? topic.asset : '',
      )
    })
    if (
      shots.some((x, j) => !used.has(j) && (x.asset || x.visual)) &&
      !window.confirm(
        '改写或删除的台词将解除原镜头的素材和画面说明，未改动的镜头会保留。继续拆分？',
      )
    )
      return
    replace(rows, 0)
  }
  function move(by) {
    const rows = [...shots]
    rows.splice(selected, 1)
    rows.splice(selected + by, 0, shot)
    replace(rows, selected + by)
  }
  async function load() {
    const data = await api('board/' + own)
    catalog(data.sources)
    results(data.outputs)
  }
  async function task(name, fn) {
    if (controller.current) return
    const ctrl = new AbortController()
    controller.current = ctrl
    work(name)
    fail('')
    try {
      await fn(ctrl.signal)
    } catch (err) {
      fail(ctrl.signal.aborted ? '已取消生成，分镜已保留。' : err.message)
    } finally {
      controller.current = null
      work('')
    }
  }
  async function save() {
    const saved = await api('board', { episode: own, script, ratio, shots, revision })
    set(saved)
    mark(false)
    return saved.revision
  }
  function build(kind) {
    task('正在生成' + kinds[kind] + '…', async (signal) => {
      const rev = await save()
      const output = await api('assemble', { episode: own, revision: rev, kind }, signal)
      if (signal.aborted) return
      if (kind === 'local') {
        leaving.current = true
        location.hash = 'captions/' + own + '/' + output.target + '/board'
      } else {
        await load()
        await refresh()
        notify(kinds[kind] + (output.reused ? '已存在' : '已生成并回读核对'))
      }
    })
  }
  function importMedia(event) {
    const files = Array.from(event.target.files)
    event.target.value = ''
    if (!files.length) return
    task('正在导入素材…', async () => {
      const ids = []
      try {
        for (const f of files) ids.push((await uploadAsset(f)).id)
      } finally {
        await load()
        await refresh()
      }
      const rows = shots.slice()
      let i = selected
      for (const id of ids) {
        while (i < rows.length && rows[i].asset) i++
        if (i === rows.length) break
        rows[i] = { ...rows[i], asset: id, offsetFrames: 0 }
        i++
      }
      if (rows.some((r, j) => r !== shots[j])) replace(rows, selected)
      notify('已导入素材库，按顺序填入当前镜头及之后的空位')
    })
  }
  function preview() {
    const v = player.current
    if (!v) return
    v.currentTime = seconds(shot.offsetFrames)
    v.play().catch(() => fail('预览失败，请检查视频格式'))
  }
  const candidates = sources.filter(
    (a) =>
      a.id === shot?.asset ||
      (a.title + ' ' + a.group).toLowerCase().includes(search.trim().toLowerCase()),
  )
  let at = 0
  return (
    <div className="story">
      <div className="story-head toolbar">
        <a className="btn" href={'#projects/' + own}>
          <ArrowLeft size={15} />
          返回项目
        </a>
        <h2>{e.title}</h2>
        <small>{dirty ? '未保存' : revision ? '已保存 · 第 ' + revision + ' 版' : '新分镜'}</small>
        <button
          className="soft"
          disabled={locked}
          onClick={() =>
            task('正在保存…', async () => {
              await save()
              notify('脚本与分镜已保存')
            })
          }
        >
          <Save size={15} />
          保存分镜
        </button>
      </div>
      <fieldset disabled={locked}>
        <section className="panel story-script">
          <div className="section">
            <h3>脚本</h3>
            <small>{check.chars} 字 · 每镜最多 24 字</small>
          </div>
          <TemplatePicker
            topic={e.topic}
            script={script}
            apply={(value) => update({ script: value })}
          />
          <textarea
            aria-label="脚本正文"
            rows={shots.length ? 2 : 5}
            maxLength={6000}
            value={script}
            placeholder="写下台词，每行一镜。也可以直接添加空镜头。"
            onChange={(ev) => update({ script: ev.target.value })}
          />
          <div className="actions">
            <button className="soft" onClick={split} disabled={!script.trim() || !changed}>
              {shots.length ? '更新分镜' : '拆成分镜'}
            </button>
            <button
              onClick={() => replace([...shots, blank()], shots.length)}
              disabled={changed || shots.length >= 40}
            >
              <Plus size={15} />
              添加空镜头
            </button>
            {changed && shots.length > 0 && (
              <button className="link" onClick={() => update({ script: scriptOf(shots) })}>
                还原镜头台词
              </button>
            )}
            {last && (
              <button
                className="link"
                onClick={() => {
                  set({ ...last.board, revision })
                  choose(last.selected)
                  mark(true)
                  remember(null)
                  fail('')
                }}
              >
                <Undo2 size={15} />
                撤销编排
              </button>
            )}
            <small>
              {changed && shots.length
                ? '脚本已修改，请更新分镜后继续编排。'
                : '按换行和句末标点拆分。长句自动分段，空镜头不显示字幕。'}
            </small>
          </div>
          {!!check.issues.length && (
            <details>
              <summary>口播预检 · {check.issues.length} 条提示</summary>
              {check.issues.map((x) => (
                <p key={x}>{x}</p>
              ))}
            </details>
          )}
        </section>
        {shots.length > 0 && (
          <fieldset className="story-grid" disabled={changed}>
            <section className="panel story-list">
              <div className="section">
                <h3>镜头顺序</h3>
                <small>
                  {shots.length} 镜 · {seconds(frames)} 秒
                </small>
              </div>
              <div className="shot-list">
                {shots.map((x, i) => {
                  const src = sources.find((a) => a.id === x.asset)
                  const start = seconds(at)
                  at += x.frames
                  return (
                    <button
                      key={i}
                      aria-pressed={i === selected}
                      aria-label={'镜头 ' + (i + 1)}
                      onClick={() => choose(i)}
                    >
                      <b>{String(i + 1).padStart(2, '0')}</b>
                      <span>
                        <strong>{x.line || x.visual || '空镜头'}</strong>
                        <small>
                          {start}–{seconds(at)} 秒 · {src?.title || '待选素材'}
                        </small>
                      </span>
                    </button>
                  )
                })}
              </div>
              <div className="actions">
                <button disabled={!selected} onClick={() => move(-1)}>
                  <ArrowUp size={14} />
                  上移
                </button>
                <button disabled={selected === shots.length - 1} onClick={() => move(1)}>
                  <ArrowDown size={14} />
                  下移
                </button>
                <IconButton
                  label="移除本镜"
                  onClick={() =>
                    replace(
                      shots.filter((_, i) => i !== selected),
                      selected,
                    )
                  }
                >
                  <Trash2 />
                </IconButton>
              </div>
            </section>
            <section className="panel story-edit">
              <div className="section">
                <h3>镜头 {selected + 1}</h3>
                <small>30 帧/秒 · 最短 0.2 秒</small>
              </div>
              <label className="field">
                <span>台词与字幕</span>
                <input
                  value={shot.line}
                  maxLength={24}
                  placeholder="留空可保留纯画面"
                  onChange={(ev) => edit({ line: ev.target.value })}
                />
              </label>
              <label className="field">
                <span>画面说明</span>
                <textarea
                  value={shot.visual}
                  rows={2}
                  maxLength={500}
                  placeholder="景别、动作、运镜或转场要求"
                  onChange={(ev) => edit({ visual: ev.target.value })}
                />
              </label>
              <div className="pair" key={selected + '-' + shot.asset}>
                <TimeField
                  label="素材入点（秒）"
                  value={shot.offsetFrames}
                  disabled={!selectedVideo}
                  change={(offsetFrames) => edit({ offsetFrames })}
                />
                <TimeField
                  label="镜头时长（秒）"
                  min={0.2}
                  value={shot.frames}
                  change={(frames) => edit({ frames })}
                />
              </div>
              {duration && (
                <small>
                  原片 {duration.toFixed(2)} 秒　
                  <button
                    className="link"
                    onClick={() =>
                      edit({ frames: Math.max(6, Math.round(duration * 30) - shot.offsetFrames) })
                    }
                  >
                    用到片尾
                  </button>
                </small>
              )}
              {duration && shot.offsetFrames + shot.frames > Math.round(duration * 30) ? (
                <p className="warn">入点和时长超出素材，请缩短本镜。</p>
              ) : null}
            </section>
            <section className="panel story-media">
              <div className="section">
                <h3>画面素材</h3>
                <button className="link" onClick={() => upload.current.click()}>
                  <Upload size={15} />
                  批量导入
                </button>
                <input
                  hidden
                  ref={upload}
                  type="file"
                  multiple
                  accept=".mp4,.png,.webp,.jpeg,.jpg"
                  onChange={importMedia}
                />
              </div>
              <div className={'story-preview ' + ratio}>
                {selectedVideo ? (
                  <video
                    key={media.url}
                    ref={player}
                    controls
                    playsInline
                    preload="metadata"
                    src={media.url}
                    onLoadedMetadata={(ev) => {
                      limit(ev.target.duration)
                      ev.target.currentTime = seconds(shot.offsetFrames)
                    }}
                    onTimeUpdate={(ev) => {
                      if (
                        !ev.target.paused &&
                        ev.target.currentTime >= seconds(shot.offsetFrames + shot.frames)
                      )
                        ev.target.pause()
                    }}
                  />
                ) : media ? (
                  <img src={media.url} alt={media.title} />
                ) : (
                  <button onClick={() => upload.current.click()}>导入 MP4 或图片</button>
                )}
              </div>
              {selectedVideo && (
                <button className="link" onClick={preview}>
                  <Play size={14} />
                  从入点试看
                </button>
              )}
              {sources.length > 6 && (
                <input
                  aria-label="搜索画面素材"
                  value={search}
                  onChange={(ev) => filter(ev.target.value)}
                  placeholder="搜索名称或工程"
                />
              )}
              <select
                aria-label="选择画面素材"
                value={shot.asset}
                onChange={(ev) => edit({ asset: ev.target.value, offsetFrames: 0 })}
              >
                <option value="">选择素材</option>
                {shot.asset && !media && <option value={shot.asset}>素材已失效，请重新选择</option>}
                {candidates.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.group} · {a.title}
                  </option>
                ))}
              </select>
              <small>
                从本镜起依次填入空位，已有素材保留。
                {bound.length > 0 && '可直接选择已关联的 OpenTV 素材。'}
              </small>
            </section>
          </fieldset>
        )}
      </fieldset>
      {shots.length > 0 && (
        <section className="panel story-output">
          <div className="actions">
            <h3>剪辑工程</h3>
            <select
              aria-label="剪辑画幅"
              disabled={locked}
              value={ratio}
              onChange={(ev) => update({ ratio: ev.target.value })}
            >
              {ratios.map(([key, label]) => (
                <option key={key} value={key}>
                  {key === 'source' ? '跟随首镜' : label}
                </option>
              ))}
            </select>
            <small>
              {missing
                ? '还有 ' + missing + ' 镜未配图或视频'
                : seconds(frames) + ' 秒 · 素材已配齐'}
            </small>
            <button
              className="primary"
              disabled={locked || !canCut || !s.runtime.captions}
              onClick={() => build('local')}
            >
              <Film size={16} />
              {current.some((x) => x.kind === 'local') ? '继续编辑字幕' : '生成剪辑并校对字幕'}
            </button>
          </div>
          <p className="helper">
            自动保存分镜后按顺序剪辑，保留视频原声，静图段留静音。台词生成可编辑字幕。画面说明仅供分镜参考。
          </p>
          <RuntimeTools parts={['captions']} compact />
          <details
            onToggle={(ev) => {
              if (ev.currentTarget.open && !editors)
                api('editors')
                  .then(show)
                  .catch((x) => fail(x.message))
            }}
          >
            <summary>可选联动 · OpenTV 与 Concat</summary>
            <p className="helper">
              在当前账号下创建独立工程，已关联的工程保持只读。同一版重复生成会复用已有工程。不会调用付费模型。
            </p>
            {editors && (
              <div className="actions">
                {editors.opentv ? (
                  <button disabled={locked || changed} onClick={() => build('opentv')}>
                    生成 OpenTV 画布
                  </button>
                ) : (
                  <small>OpenTV 未配置，可在启动前指定 SOCIAL_MEDIA_OPENTV_MCP。</small>
                )}
                {editors.concat ? (
                  <button disabled={locked || !canCut} onClick={() => build('concat')}>
                    生成 Concat 工程
                  </button>
                ) : (
                  <small>Concat 未检测到，可指定 SOCIAL_MEDIA_CONCAT_BIN。</small>
                )}
                <button className="link" disabled={locked} onClick={() => task('正在同步…', load)}>
                  刷新画布素材
                </button>
              </div>
            )}
          </details>
          {outputs.length > 0 && (
            <div className="story-history">
              {outputs.some((o) => o.kind !== 'local') && (
                <>
                  <p className="helper">
                    成片会自动进入审片室。Concat 导出到工程根目录，OpenTV 使用成片导出。也可将 MP4
                    存到工程内的「导出」目录。
                  </p>
                  {(s.returns?.status.failed || s.returns?.status.issues.includes(own)) && (
                    <a className="textlink" href={'#projects/' + own}>
                      部分回传未完成，查看详情
                    </a>
                  )}
                  {s.returns?.status.pending.includes(own) && <small>正在检查成片…</small>}
                  {!!returned.length && (
                    <a className="textlink" href={'#review/' + returned[0].key}>
                      查看回传 · {versionLabel(returned[0])} · {returned[0].result}
                    </a>
                  )}
                </>
              )}
              {outputs.map((o) => (
                <div key={o.id}>
                  <span>
                    {kinds[o.kind]} · 第 {o.revision} 版 {o.version && ' · v' + o.version}
                  </span>
                  {!o.available ? (
                    <small>文件已移走，可重新生成</small>
                  ) : o.kind === 'local' ? (
                    <a className="textlink" href={'#captions/' + own + '/' + o.target + '/board'}>
                      打开字幕草稿
                    </a>
                  ) : (
                    <span className="story-links">
                      <button
                        className="link"
                        disabled={locked}
                        onClick={() =>
                          task('正在显示工程…', () =>
                            api('reveal-edit', { episode: own, id: o.id }),
                          )
                        }
                      >
                        <FolderOpen size={14} />
                        在访达中显示
                      </button>
                      <button
                        className="link"
                        aria-label={'复制' + kinds[o.kind] + '第' + o.revision + '版目录'}
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(o.folder)
                            notify('已复制工程目录，在对应应用中打开文件夹即可')
                          } catch {
                            fail(o.folder)
                          }
                        }}
                      >
                        <Copy size={14} />
                        复制工程目录
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {(busy || error) && (
        <div className="story-status" role="status">
          {error || busy}
          {busy.startsWith('正在生成') && (
            <button onClick={() => controller.current?.abort()}>取消生成</button>
          )}
        </div>
      )}
    </div>
  )
}
