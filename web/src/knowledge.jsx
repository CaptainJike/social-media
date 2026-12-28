import React, { useEffect, useState, useMemo, useRef } from 'react'
import {
  BookOpen,
  Orbit,
  Shuffle,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Star,
  Plus,
  AudioLines,
  Clapperboard,
  Lightbulb,
  LibraryBig,
  MonitorPlay,
  ChartNoAxesCombined,
  MessageSquare,
  Users,
  Film,
  Pencil,
  RotateCw,
  X,
  Sparkles,
  Wallet,
} from 'lucide-react'
import { scope } from './scope'
import { useApp, Field, Modal, IconButton, TabButton, Empty, clock } from './ui'
import { Analyze, ModelSettings, Report, topicFrom, request } from './distill'
import { Galaxy } from './galaxy'
import './knowledge.css'

const types = {
  topic: [Lightbulb, 'amber'],
  project: [Clapperboard, 'violet'],
  board: [BookOpen, 'blue'],
  asset: [LibraryBig, 'cyan'],
  version: [MonitorPlay, 'blue'],
  metric: [ChartNoAxesCombined, 'green'],
  ref: [AudioLines, 'pink'],
  note: [MessageSquare, 'pink'],
  card: [Sparkles, 'violet'],
  fee: [Wallet, 'amber'],
}
const author = '博主蒸馏',
  video = '爆款视频蒸馏'
const distills = { author, video }
const typeOf = (n) => n.key.split(':')[0]
const cardAppearance = {
  脚本结构: [BookOpen, 'blue'],
  开场钩子: [Lightbulb, 'amber'],
  视觉提示词: [LibraryBig, 'cyan'],
  运营经验: [ChartNoAxesCombined, 'green'],
  [video]: [Film, 'pink'],
  [author]: [Users, 'blue'],
}
const appearance = (n) => cardAppearance[n.kind] || types[typeOf(n)]
const color = (n) => appearance(n)[1]
const path = (atlas, node) =>
  '#' + (atlas ? 'atlas' : 'knowledge') + '/' + encodeURIComponent(node.key)
function SymbolIcon({ node }) {
  const Icon = appearance(node)[0]
  return <Icon aria-hidden="true" />
}
function excerpt(s, len) {
  return s.length > len ? s.slice(0, len - 1) + '…' : s
}
function sampleText(rows, kind) {
  if (!rows.length) return ''
  const total = rows.reduce((sum, x) => sum + x.sample.duration, 0)
  const intro =
    kind === author
      ? rows.length +
        ' 条样本 · 平均时长 ' +
        (total / rows.length).toFixed(1) +
        ' 秒 · ' +
        rows.filter((x) => /[？?]/.test(x.sample.opening)).length +
        ' 条首段含问号'
      : '单条结构 · 以校对后的口播分段为准'
  return [
    intro,
    ...rows.map(({ sample: r, title }) =>
      [
        [
          r.author || '作者待核实',
          excerpt(title, 50),
          clock(Math.round(r.duration)),
          r.count + ' 段',
        ].join(' · '),
        '开场　' + (r.opening || '无口播'),
        r.middle && kind === video ? '中段　' + r.middle : '',
        r.count > 1 ? '收尾 ' + clock(Math.floor(r.closeAt)) + '　' + r.ending : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ].join('\n\n')
}
function CardForm({ initial, index, kinds, save, busy, close, ai, change, done }) {
  const [analyzing, lock] = useState(false)
  const { notify } = useApp()
  const draftKey =
    'studio:knowledge:' +
    scope +
    ':' +
    JSON.stringify([initial.key, initial.revision, initial.kind, initial.sources])
  const [draft] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey))
      if (
        saved &&
        kinds.includes(saved.kind) &&
        Array.isArray(saved.sources) &&
        [saved.title, saved.tags, saved.body, ...saved.sources].every(
          (value) => typeof value === 'string',
        )
      )
        return saved
    } catch {}
    return initial
  })
  const [kind, setKind] = useState(draft.kind || kinds[0])
  const [sources, choose] = useState(draft.sources || [])
  const [title, setTitle] = useState(draft.title || '')
  const [tags, setTags] = useState(draft.tags || '')
  const [query, search] = useState('')
  const distill = kind === author || kind === video
  const selected = sources.map((k) => index.get(k)).filter(Boolean)
  const list = [...index.values()].filter(
    (n) =>
      n.key !== initial.key &&
      (!distill || n.sample) &&
      !sources.includes(n.key) &&
      [n.title, n.kind, n.sample?.author, n.tags]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  )
  const valid =
    selected.length === sources.length &&
    (!distill ||
      ((kind === author ? sources.length >= 2 : sources.length === 1) &&
        selected.every((n) => n.sample)))
  const [body, write] = useState(draft.body || '')
  function discard() {
    try {
      sessionStorage.removeItem(draftKey)
    } catch {}
  }
  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ kind, sources, title, tags, body }))
    } catch {
      notify('浏览器无法暂存草稿，请及时保存知识卡', true)
    }
  }, [draftKey, kind, sources, title, tags, body, notify])
  const summary = distill
    ? sampleText(
        selected.filter((n) => n.sample),
        kind,
      )
    : ''
  const help =
    kind === author
      ? '请确认样本来自同一博主，手选 2–20 条不同口播。'
      : kind === video
        ? '选择一条已提取的口播。'
        : '可关联当前账号的作品、素材或其他知识。'
  return (
    <Modal title={initial.key ? '编辑知识卡' : distill ? kind : '新建知识卡'} close={close}>
      <form
        className="knowledge-form"
        onSubmit={async (ev) => {
          ev.preventDefault()
          if (!busy && !analyzing && valid) {
            const saved = await save({
              type: 'save',
              kind,
              title,
              tags,
              body,
              key: initial.key,
              revision: initial.revision,
              sources,
            })
            if (saved) discard()
          }
        }}
      >
        <Field
          name="kind"
          disabled={analyzing || !!initial.analysis}
          label="知识类型"
          options={kinds}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        />
        <Field
          controlled
          name="title"
          label="卡片标题"
          required
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Field
          controlled
          name="tags"
          label="标签"
          maxLength={160}
          placeholder="用空格分隔"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
        />
        <fieldset className="source-box" disabled={analyzing || !!initial.analysis}>
          <strong>来源 · {sources.length}</strong>
          <p className="helper">{help}</p>
          {sources.map((k) => (
            <div className="actions" key={k}>
              <span className="grow">{index.get(k)?.title || '来源已失效，请移除后再保存'}</span>
              <IconButton label="移除来源" onClick={() => choose(sources.filter((id) => id !== k))}>
                <X />
              </IconButton>
            </div>
          ))}
          {sources.length < (kind === video ? 1 : 20) && (
            <>
              <input
                aria-label="查找来源"
                value={query}
                onChange={(e) => search(e.target.value)}
                placeholder={distill ? '按标题或作者查找口播' : '按标题、类型或标签查找'}
              />
              <select
                aria-label="添加来源"
                value=""
                onChange={(e) => {
                  choose([...sources, e.target.value])
                  search('')
                }}
              >
                <option value="" disabled>
                  {list.length ? '选择要关联的资料' : '暂无匹配资料'}
                </option>
                {list.map((n) => (
                  <option key={n.key} value={n.key}>
                    {n.sample?.author || n.kind} · {n.title}
                    {n.sample
                      ? ' · ' + clock(Math.round(n.sample.duration)) + ' · ' + n.key.slice(-6)
                      : ''}
                  </option>
                ))}
              </select>
            </>
          )}
          {distill && !list.length && !valid && (
            <a href="#breakdowns" className="textlink">
              前往爆款拆解提取口播 <ArrowUpRight />
            </a>
          )}
          {summary && (
            <details open>
              <summary>口播样本对照</summary>
              <p>{summary}</p>
            </details>
          )}
        </fieldset>
        {distill && !initial.key && (
          <Analyze {...{ ai, change, selected, kind, valid, lock, done }} busy={analyzing} />
        )}
        <Field
          controlled
          multi
          name="body"
          label={initial.analysis ? '补充笔记' : distill ? '蒸馏结论' : '正文'}
          required
          rows={5}
          maxLength={6000}
          value={body}
          onChange={(e) => write(e.target.value)}
          placeholder={
            kind === author
              ? '反复出现的受众、开场、节奏和例外'
              : kind === video
                ? '记录钩子、转折、证据与可复用的表达方法'
                : '写下可以复用的方法或灵感'
          }
        />
        <footer>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              discard()
              close()
            }}
          >
            放弃草稿
          </button>
          {summary && (
            <button
              type="button"
              disabled={busy || body.includes(summary) || body.length + summary.length + 2 > 6000}
              onClick={() => write([body, summary].filter(Boolean).join('\n\n'))}
            >
              插入样本摘要
            </button>
          )}
          <button className="primary" disabled={busy || analyzing || !valid}>
            {busy ? '保存中…' : '保存知识卡'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

function Tile({ node, active, click }) {
  return (
    <button
      aria-label={node.kind + ' · ' + node.title}
      className="knowledge-tile"
      data-tone={color(node)}
      aria-pressed={active}
      onClick={click}
    >
      <span className="actions">
        <SymbolIcon node={node} />
        {node.kind}
        {node.pinned && <Star fill="currentColor" />}
      </span>
      <strong>{node.title}</strong>
      <span className="tile-copy">{node.tags || node.body || '查看详情'}</span>
    </button>
  )
}

function Sky({ node, links, open }) {
  const [cloud, toggle] = useState(false),
    [page, show] = useState(0),
    [angle, turn] = useState(0)
  const pointer = useRef(null)
  const skip = page * 6 >= links.length ? 0 : page * 6
  const neighbors = links.slice(skip, skip + 6)
  const positions = [node, ...neighbors.map((x) => x.node)].map((n, i) => {
    const a = ((i - 1) * Math.PI * 2) / Math.max(1, neighbors.length) + angle
    return { n, x: i ? 50 + 34 * Math.cos(a) : 50, y: i ? 50 + 35 * Math.sin(a) : 50 }
  })
  return (
    <div className="sky-map">
      <Galaxy cloud={cloud} />
      <div
        className="constellation"
        onPointerDown={(e) => {
          if (e.target.closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          pointer.current = [e.clientX, angle]
        }}
        onPointerMove={(e) => {
          if (pointer.current) turn(pointer.current[1] + (e.clientX - pointer.current[0]) / 110)
        }}
        onLostPointerCapture={() => (pointer.current = null)}
      >
        <svg className="orbits" aria-hidden="true">
          {positions.slice(1).map(({ x, y, n }) => (
            <line key={n.key} data-tone={color(n)} x1="50%" y1="50%" x2={x + '%'} y2={y + '%'} />
          ))}
        </svg>
        {positions.map(({ n, x, y }, i) => (
          <button
            key={n.key}
            className="star-node"
            data-tone={color(n)}
            style={{ '--node-x': x + '%', '--node-y': y + '%' }}
            onClick={() => open(n)}
            aria-pressed={i === 0}
            title={n.title}
            aria-label={n.kind + ' · ' + n.title}
          >
            <b>
              <SymbolIcon node={n} />
            </b>
            <span>{n.title}</span>
          </button>
        ))}
      </div>
      <div className="map-controls">
        <button className="link" onClick={() => toggle(!cloud)}>
          <Orbit />
          {cloud ? '切换星系' : '切换星云'}
        </button>
        <IconButton label="旋转星图" onClick={() => turn(angle + Math.PI / 3)}>
          <RotateCw />
        </IconButton>
        {links.length > 6 ? (
          <button className="link" onClick={() => show(skip + 6 >= links.length ? 0 : page + 1)}>
            换一组 {page + 1}/{Math.ceil(links.length / 6)}
          </button>
        ) : (
          <span>{links.length} 条关联</span>
        )}
      </div>
    </div>
  )
}
function Deck({ list, node, open }) {
  const pos = list.indexOf(node)
  const at = (offset) => list[(pos + offset + list.length) % list.length]
  return (
    <div className="sky-map">
      <Galaxy />
      <div className="card-deck">
        {(list.length === 1 ? [0] : [-1, 1, 0]).map((i) => (
          <div key={i + ':' + at(i).key} className={'deck-item slot' + i}>
            <Tile node={at(i)} active={!i} click={() => open(at(i))} />
          </div>
        ))}
      </div>
      <div className="map-controls">
        <IconButton label="上一张" disabled={list.length < 2} onClick={() => open(at(-1))}>
          <ChevronLeft />
        </IconButton>
        <a className="jump" href={path(true, node)}>
          <Orbit />
          定位到星图
        </a>
        <IconButton label="下一张" disabled={list.length < 2} onClick={() => open(at(1))}>
          <ChevronRight />
        </IconButton>
      </div>
    </div>
  )
}
function Inspector({ node, links, open, save, busy, form, index }) {
  const { edit } = useApp()
  const s = node.sample
  const draft = () => {
    if (node.analysis) return edit(topicFrom(node))
    const title = excerpt(node.title, 90)
    edit({
      title,
      knowledge: node.key,
      asset: typeOf(node) === 'asset' ? node.key.slice(6) : undefined,
      reference: s ? node.key.slice(4) : undefined,
      source: excerpt(s?.source || node.kind + ' · ' + node.title, 900),
      evidence: excerpt(node.body, 1500),
      hook: node.kind === '开场钩子' ? excerpt(node.body, 240) : '',
    })
  }
  return (
    <section className="panel inspector" data-tone={color(node)}>
      <div className="section">
        <span className="actions">
          <SymbolIcon node={node} />
          {node.kind}
        </span>
        <IconButton
          label={node.pinned ? '取消收藏' : '收藏资料'}
          disabled={busy}
          onClick={() => save({ type: 'pin', key: node.key, active: !node.pinned })}
        >
          <Star fill={node.pinned ? 'currentColor' : 'none'} />
        </IconButton>
      </div>
      {node.url && <img src={node.url} alt={node.title} />}
      <h2 aria-live="polite">{node.title}</h2>
      {node.tags && <small>{node.tags}</small>}
      <p className="inspector-copy">{node.body}</p>
      {node.analysis && <Report analysis={node.analysis} />}
      {node.sources?.some((k) => !index.has(k)) && (
        <p className="warn">部分来源已移走，保留原笔记。</p>
      )}
      {links.length > 0 ? (
        <div className="relation-list">
          {links.map(({ node: n, label }) => (
            <button key={n.key} onClick={() => open(n)}>
              <small>
                {node.analysis && n.sample ? '样本 ' + (node.sources.indexOf(n.key) + 1) : label}
              </small>
              <span>{n.title}</span>
              <ChevronRight />
            </button>
          ))}
        </div>
      ) : (
        <small>暂无直接关联，可用这份资料创建选题。</small>
      )}
      <div className="actions">
        {s && (
          <button
            onClick={() =>
              form({ kind: video, sources: [node.key], title: excerpt(node.title, 120) })
            }
          >
            {video}
          </button>
        )}
        {(s || node.kind === video) && (
          <button onClick={() => form({ kind: author, sources: s ? [node.key] : node.sources })}>
            加入博主对照
          </button>
        )}
        {node.route ? (
          <a className="btn" href={'#' + node.route}>
            打开原记录
            <ArrowUpRight />
          </a>
        ) : (
          <button onClick={() => form(node)}>
            <Pencil />
            编辑知识卡
          </button>
        )}
        <button className="primary" onClick={draft}>
          用于新选题
        </button>
      </div>
    </section>
  )
}

function connections(data, index, key) {
  const found = new Map()
  for (const [a, b, label] of data.edges) {
    if (a !== key && b !== key) continue
    const k = a === key ? b : a
    if (!found.has(k)) found.set(k, { node: index.get(k), label })
    else if (label.endsWith(' 镜')) found.get(k).label += '、' + label
  }
  return [...found.values()]
}
export function Knowledge({ atlas = false, id, action }) {
  const { s, notify } = useApp()
  const [data, set] = useState(null),
    [error, fail] = useState(''),
    [tick, reload] = useState(0)
  const [busy, lock] = useState(false),
    [form, edit] = useState(null)
  const [query, search] = useState(''),
    [kind, filter] = useState(''),
    [tab, select] = useState('全部')
  const [limit, more] = useState(18)
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    request(null, controller.signal)
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
    return () => controller.abort()
  }, [s, tick])
  const index = useMemo(() => new Map(data?.nodes.map((n) => [n.key, n])), [data])
  const key = useMemo(() => {
    try {
      return decodeURIComponent(id || '')
    } catch {
      return ''
    }
  }, [id])
  const routeNode = index.get(key)
  const nodes = useMemo(
    () =>
      [...index.values()].sort(
        (a, b) => (b.updated || 0) - (a.updated || 0) || Number(b.pinned) - Number(a.pinned),
      ),
    [index],
  )
  const matches = useMemo(
    () =>
      nodes.filter(
        (n) =>
          (tab === '全部' || (tab === '我的卡片' ? n.sources : n.pinned)) &&
          (!kind || n.kind === kind) &&
          [
            n.kind,
            n.title,
            n.body,
            n.tags,
            ...Object.values(n.analysis || {}).filter((v) => typeof v === 'string'),
          ]
            .join(' ')
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      ),
    [nodes, query, kind, tab],
  )
  const focus = useMemo(() => {
    if (routeNode || !nodes.length) return routeNode
    const degree = new Map()
    for (const [a, b] of data.edges) for (const k of [a, b]) degree.set(k, (degree.get(k) || 0) + 1)
    const connected = nodes.filter((n) => degree.has(n.key))
    return connected.find((n) => typeOf(n) === 'project') || connected[0] || nodes[0]
  }, [routeNode, nodes, data])
  const [seed] = useState(Math.random)
  const pool = useMemo(() => matches.filter((n) => typeOf(n) !== 'fee'), [matches])
  const node = id === 'draw' ? pool[Math.floor(seed * pool.length)] || focus : focus
  const links = useMemo(() => (node ? connections(data, index, node.key) : []), [data, index, node])
  const open = (n) => {
    location.hash = path(atlas, n)
  }
  const close = () => {
    edit(null)
    if (action) location.hash = 'knowledge'
  }
  async function save(body) {
    if (busy) return
    lock(true)
    try {
      const result = await request(body)
      if (body.type === 'save') {
        edit(null)
        location.hash = '#knowledge/' + result.key
        notify('知识卡已保存到当前账号')
      } else notify(body.active ? '已收藏' : '已取消收藏')
      reload((x) => x + 1)
      return true
    } catch (e) {
      notify(e.message, true)
    } finally {
      lock(false)
    }
  }
  if (error)
    return (
      <div className="panel">
        <Empty text={error}>
          <button onClick={() => reload((x) => x + 1)}>重新加载</button>
        </Empty>
      </div>
    )
  if (!data) return <p role="status">正在整理当前账号的资料…</p>
  const draw = () => {
    const choices = pool.filter((n) => n !== node)
    open(choices[Math.floor(Math.random() * choices.length)] || pool[0])
  }
  const selected = atlas || routeNode || id === 'draw'
  const deck = matches.includes(node) ? matches : nodes
  const preset =
    Object.hasOwn(distills, action) && routeNode?.sample
      ? { kind: distills[action], sources: [key], title: excerpt(routeNode.title, 120) }
      : null
  const initial = form || preset
  const change = (ai) => set((prev) => ({ ...prev, ai }))
  function done(result) {
    edit(null)
    location.hash = '#knowledge/' + result.key
    notify(result.cached ? '已打开相同版本的分析，无需重复调用模型' : 'AI 分析已存入当前账号知识库')
    reload((x) => x + 1)
  }
  return (
    <div className="knowledge">
      <div className="section toolbar">
        <div className="actions">
          <a
            className="btn"
            href={
              atlas ? '#knowledge' : '#atlas' + (node ? '/' + encodeURIComponent(node.key) : '')
            }
          >
            {atlas ? <BookOpen /> : <Orbit />}
            {atlas ? '浏览知识库' : '探索星图'}
          </a>
          <ModelSettings ai={data.ai} change={change} />
          <button disabled={!pool.length} onClick={draw}>
            <Shuffle />
            抽灵感
          </button>
        </div>
        <button className="primary" onClick={() => edit({})}>
          <Plus />
          新建知识卡
        </button>
      </div>
      {!atlas && (
        <div className="pair labs">
          {[
            [video, Film, '看开场、中段和收尾'],
            [author, Users, '对比多条作品的表达习惯'],
          ].map(([label, Icon, intro]) => (
            <button key={label} onClick={() => edit({ kind: label })}>
              <Icon />
              <span>
                <strong>{label}</strong>
                <small>{intro}</small>
              </span>
              <ArrowUpRight />
            </button>
          ))}
        </div>
      )}
      {id && !routeNode && id !== 'draw' && <p className="warn">当前账号找不到这份资料。</p>}
      {atlas && !nodes.length && (
        <section className="sky-map blank-atlas">
          <Galaxy />
          <strong>创作星图</strong>
          <span>保存知识卡或选题后，可在这里查看关联。</span>
        </section>
      )}
      {selected && node && (
        <div className="atlas-view">
          {atlas ? (
            <Sky key={node.key} node={node} links={links} open={open} />
          ) : (
            <Deck node={node} list={deck} open={open} />
          )}
          <Inspector {...{ node, links, open, save, busy, index }} form={edit} />
        </div>
      )}
      <div className="tabs">
        {['全部', '我的卡片', '收藏'].map((t) => (
          <TabButton
            key={t}
            active={tab === t}
            onClick={() => {
              select(t)
              more(18)
            }}
          >
            {t}
          </TabButton>
        ))}
      </div>
      <div className="section toolbar lookup">
        <input
          type="search"
          aria-label="搜索知识库"
          value={query}
          placeholder="搜索标题、内容、作者或标签"
          onChange={(e) => {
            search(e.target.value)
            more(18)
          }}
        />
        <select
          aria-label="筛选知识类型"
          value={kind}
          onChange={(e) => {
            filter(e.target.value)
            more(18)
          }}
        >
          <option value="">全部类型</option>
          {[...new Set([...data.kinds, ...nodes.map((n) => n.kind)])].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <small>{matches.length} 条</small>
      </div>
      {matches.length ? (
        <div className="knowledge-grid">
          {matches.slice(0, limit).map((n) => (
            <Tile
              key={n.key}
              node={n}
              active={!!selected && node === n}
              click={() => {
                open(n)
                window.scrollTo(0, 0)
              }}
            />
          ))}
        </div>
      ) : (
        <div className="panel">
          <Empty
            text={nodes.length ? '没有匹配的资料' : '还没有资料，先写一张卡片，或提取第一条口播。'}
          >
            {!nodes.length && (
              <a className="btn" href="#breakdowns">
                去爆款拆解
              </a>
            )}
          </Empty>
        </div>
      )}
      {limit < matches.length && <button onClick={() => more(limit + 18)}>加载更多</button>}
      {initial && (
        <CardForm
          key={initial.key || action + ':' + key}
          initial={initial}
          ai={data.ai}
          change={change}
          done={done}
          index={index}
          kinds={data.kinds}
          save={save}
          busy={busy}
          close={close}
        />
      )}
    </div>
  )
}
