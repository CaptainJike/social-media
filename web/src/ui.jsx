import React, { createContext, useContext, useEffect, useRef } from 'react'
import {
  Plus,
  X,
  Check,
  ChevronRight,
  ArrowUpRight,
  Film,
  Clapperboard,
  Flame,
  Boxes,
  BookOpen,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { reviewLabel } from '../../modules/topics/preflight.mjs'
export { reviewLabel }
export const AppContext = createContext(null)
export const useApp = () => useContext(AppContext)
import { defaultKinds as kinds, currencies } from '../../modules/topics/preferences.mjs'
export const money = (n, currency = 'CNY') =>
  n == null ? '待对账' : currencies[currency] + Number(n).toFixed(2)
export const clock = (t) =>
  [Math.floor((t || 0) / 60), Math.floor((t || 0) % 60)]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
export const stamp = (t) => clock(t) + '.' + Math.floor((t % 1) * 10)
export const day = (t) =>
  t ? new Date(t).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) : '—'
export const pathFor = (p, port) =>
  'http://127.0.0.1:' +
  port +
  '/projects/' +
  encodeURIComponent(p.id) +
  '/canvas/' +
  encodeURIComponent(p.canvas)
export const projectFor = (s, e) => s.projects.find((p) => p.id === e?.project)
export function totals(fees) {
  const sum = (statuses) =>
    fees
      .filter((f) => statuses.includes(f.status))
      .reduce((a, f) => a + Math.round(100 * (f.actual ?? f.estimate)), 0) / 100
  return {
    spent: sum(['已结算']),
    held: sum(['在途', '待对账']),
    planned: sum(['预估']),
    total: sum(['预估', '在途', '已结算', '待对账']),
  }
}
export function versionLabel(v) {
  if (!v.returned) return v.title
  const name = v.kind === 'concat' ? 'Concat' : 'OpenTV'
  return (
    name +
    ' · 回传 V' +
    v.number +
    (v.revision ? ' · 分镜第 ' + v.revision + ' 版' : '') +
    ' · ' +
    v.title
  )
}
export function versions(s) {
  return s.episodes
    .flatMap((e) =>
      [
        ...(projectFor(s, e)?.exports || []),
        ...s.captionVersions.filter((v) => v.episodeId === e.id),
      ].map((v) => ({
        ...v,
        episode: e,
        result: s.reviews.find((r) => r.version === v.key)?.result || '待审核',
      })),
    )
    .sort((a, b) => b.updated - a.updated)
}
// Keep every export available for review. The dashboard tracks the latest export per project.
export function latestExports(list) {
  const latest = new Map()
  for (const v of list) if (!latest.has(v.episode.id)) latest.set(v.episode.id, v)
  return latest
}
export function nextReview(list) {
  return [...latestExports(list).values()].find((x) => x.result !== '通过') || list[0]
}
export function deliveryStage(episode, latest) {
  if (!latest) return episode.stage
  return reviewLabel(latest.result)
}
export function topicVideo(s, episode) {
  if (!episode) return
  const id = s.topics.find((t) => t.id === episode.topic)?.asset
  if (id)
    return s.assets.find(
      (a) =>
        a.id === id &&
        a.type === 'video' &&
        a.url &&
        (!a.format || a.format.toLowerCase() === 'mp4'),
    )
}
export function isFirstProject(s) {
  return !s.topics.length && !s.episodes.length && !s.projects.length && !s.captionVersions.length
}
export function IconTile({ kind }) {
  const i = kinds.indexOf(kind),
    Icon = [Flame, Boxes, BookOpen][i] || Film
  return (
    <span className={'tile tone' + i}>
      <Icon size={21} />
    </span>
  )
}
export function Badge({ children, tone = '' }) {
  return <span className={'badge ' + tone}>{children}</span>
}
export function Empty({ text, children }) {
  return (
    <div className="empty">
      <Clapperboard size={28} />
      <p>{text}</p>
      {children}
    </div>
  )
}
export function Jump({ to, children }) {
  return (
    <a className="jump" href={'#' + to}>
      {children}
      <ChevronRight size={15} />
    </a>
  )
}
export function CanvasLink({ p }) {
  const { s } = useApp()
  if (!p) return null
  return s.online ? (
    <a className="btn" href={pathFor(p, s.options.port)} target="_blank" rel="noreferrer">
      OpenTV 画布 <ArrowUpRight size={15} />
    </a>
  ) : (
    <small>OpenTV 未启动 · 端口 {s.options.port}</small>
  )
}
export function IconButton({ label, className = '', children, ...props }) {
  return (
    <button
      type="button"
      className={('icon ' + className).trim()}
      aria-label={label}
      title={label}
      {...props}
    >
      {children}
    </button>
  )
}
export function TabButton({ active, onClick, children }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={active ? 'active' : ''}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
export function NewTopicButton({ primary = true }) {
  const { edit } = useApp()
  return (
    <button type="button" className={primary ? 'primary' : undefined} onClick={() => edit({})}>
      <Plus size={16} />
      新建选题
    </button>
  )
}
export function Modal({ title, close, children, wide }) {
  const dialog = useRef(null)
  useEffect(() => {
    const d = dialog.current
    const origin = document.activeElement
    d.showModal()
    return () => {
      d.close()
      if (origin?.isConnected) origin.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      className={wide ? 'wide' : ''}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div className="sheet">
        <header className="section">
          <h2>{title}</h2>
          <IconButton label="关闭" onClick={close}>
            <X />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Field({
  label,
  name,
  value,
  options,
  multi = false,
  controlled = false,
  ...props
}) {
  const opts = { name, [controlled ? 'value' : 'defaultValue']: value ?? '', ...props }
  return (
    <label className="field">
      <span>{label}</span>
      {options ? (
        <select {...opts}>
          {options.map((x) =>
            typeof x === 'string' ? (
              <option key={x}>{x}</option>
            ) : (
              <option key={x[0]} value={x[0]}>
                {x[1]}
              </option>
            ),
          )}
        </select>
      ) : multi ? (
        <textarea rows={3} {...opts} />
      ) : (
        <input {...opts} />
      )}
    </label>
  )
}
export function CostLine({ e }) {
  const { s } = useApp()
  const { spent, held, planned, total } = totals(s.fees.filter((f) => f.episode === e.id))
  return (
    <div className="costline">
      <span>
        已结算 <b>{money(spent, s.options.currency)}</b>
      </span>
      <span>
        在途 / 待对账 <b>{money(held, s.options.currency)}</b>
      </span>
      {planned > 0 && (
        <span>
          计划 <b>{money(planned, s.options.currency)}</b>
        </span>
      )}
      {e.budget != null && (
        <span>
          扣除预留后{' '}
          <b className={total > e.budget ? 'danger' : ''}>
            {money(e.budget - total, s.options.currency)}
          </b>{' '}
          / {money(e.budget, s.options.currency)}
        </span>
      )}
    </div>
  )
}
export function Source({ value }) {
  return /^https?:\/\/[^\s]+$/i.test(value) ? (
    <a href={value} rel="noreferrer" target="_blank" className="textlink">
      {value} <SquareArrowOutUpRight size={13} />
    </a>
  ) : (
    value || '待核实'
  )
}
export function Brief({ t }) {
  const { s } = useApp()
  const asset = s.assets.find((a) => a.id === t.asset)
  return (
    <dl className="brief">
      <dt>栏目</dt>
      <dd>{t.kind}</dd>
      <dt>开场</dt>
      <dd>{t.hook || '待写稿'}</dd>
      <dt>受众</dt>
      <dd>{t.audience || '待确认'}</dd>
      <dt>时效</dt>
      <dd>{t.timing || '待核实'}</dd>
      <dt>来源</dt>
      <dd>
        <Source value={t.source} />
        {asset && (
          <a className="textlink" href={'#assets/' + asset.id}>
            {' '}
            查看材料 <ArrowUpRight size={13} />
          </a>
        )}
      </dd>
      {t.reference && (
        <>
          <dt>拆解记录</dt>
          <dd>
            <a className="textlink" href={'#breakdowns/' + t.reference}>
              查看口播时间轴 <ArrowUpRight size={14} />
            </a>
          </dd>
        </>
      )}
      <dt>{t.reference ? '拆解证据' : '画面证据'}</dt>
      <dd style={{ whiteSpace: 'pre-wrap' }}>{t.evidence || '待补充'}</dd>
      <dt>单期预算</dt>
      <dd>{money(t.budget, s.options.currency)}</dd>
    </dl>
  )
}
export function Submit({ children = '保存' }) {
  const { busy } = useApp()
  return (
    <button type="submit" disabled={busy} className="primary">
      <Check size={16} />
      {children}
    </button>
  )
}
