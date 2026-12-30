import { localDate } from '../../modules/topics/dates.mjs'
import { perSnapshot, coversFor, findId, sourceVideos, forEpisode, pendingReviews } from './versions.mjs'
export { projectFor, versions, latestExports } from './versions.mjs'
import React, { createContext, useState, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import {
  Plus, X, Check, ChevronRight, ArrowUpRight, Film, Clapperboard, Flame, Boxes,
  BookOpen, SquareArrowOutUpRight,
} from 'lucide-react'
import { reviewLabel } from '../../modules/topics/labels.mjs'
export { reviewLabel }
export const AppContext = createContext(null)
export const useApp = () => useContext(AppContext)
import { defaultKinds as kinds, currencies } from '../../modules/topics/preferences.mjs'
export const money = (n, currency = 'CNY') =>
  n == null ? '待对账' : currencies[currency] + Number(n).toFixed(2)
export const clock = (t) =>
  [Math.floor((t || 0) / 60), Math.floor((t || 0) % 60)].map((x) => String(x).padStart(2, '0')).join(':')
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
export function totals(fees) {
  let spent = 0,
    held = 0,
    planned = 0
  for (const fee of fees) {
    const cents = Math.round(100 * (fee.actual ?? fee.estimate))
    if (fee.status === '已结算') spent += cents
    else if (fee.status === '在途' || fee.status === '待对账') held += cents
    else if (fee.status === '预估') planned += cents
  }
  return {
    spent: spent / 100,
    held: held / 100,
    planned: planned / 100,
    total: (spent + held + planned) / 100,
  }
}
export function versionLabel(v) {
  if (!v.returned) return v.title
  const name = v.kind === 'concat' ? 'Concat' : 'OpenTV'
  return (
    name + ' · 回传 V' + v.number + (v.revision ? ' · 分镜第 ' + v.revision + ' 版' : '') + ' · ' + v.title
  )
}
export function nextReview(list) {
  return pendingReviews(list)[0] || list[0]
}
export function deliveryStage(episode, latest) {
  if (!latest) return episode.stage
  return reviewLabel(latest.result)
}
export function topicVideo(s, episode) {
  if (!episode) return
  const id = findId(s.topics, episode.topic)?.asset
  if (id) return findId(sourceVideos(s.assets), id)
}
export function isFirstProject(s) {
  return !s.topics.length && !s.episodes.length && !s.projects.length && !s.captionVersions.length
}
// Keep the shell and any open form mounted while an optional tool loads.
export function deferred(load, name) {
  let loaded
  return function Deferred(props) {
    const [View, setView] = React.useState(() => loaded)
    useEffect(() => {
      if (View) return
      load().then(
        (module) => {
          loaded = module[name]
          setView(() => loaded)
        },
        () =>
          setView(() => () => <p role="alert">组件未能加载。请保留未保存的内容，检查工作台后刷新页面。</p>),
      )
    }, [View])
    return View ? <View {...props} /> : <p role="status">正在载入…</p>
  }
}
export function formValues(event, dates = []) {
  event.preventDefault()
  const values = Object.fromEntries(new FormData(event.currentTarget))
  for (const key of dates) if (values[key]) values[key] = new Date(values[key]).toISOString()
  return values
}

export function IconTile({ kind }) {
  const i = kinds.indexOf(kind),
    Icon = [Flame, Boxes, BookOpen][i] || Film
  return (
    <span className={'tile tone' + i}><Icon size={21} /></span>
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
    <External className="btn" href={pathFor(p, s.options.port)}>OpenTV 画布 <ArrowUpRight size={15} /></External>
  ) : (
    <small>OpenTV 未启动 · 端口 {s.options.port}</small>
  )
}
export const Actions = (props) => <div className="actions" {...props} />
export const Pair = (props) => <div className="pair" {...props} />
export const Section = (props) => <div className="section" {...props} />
export const Panel = (props) => <div className="panel" {...props} />

export function Link({ primary, soft, text, ...props }) {
  return <a className={text ? 'textlink' : primary ? 'btn primary' : soft ? 'btn soft' : 'btn'} {...props} />
}

export function Action({ primary, soft, link, icon: Icon, children, ...props }) {
  const variant = primary ? 'primary' : soft ? 'soft' : link ? 'link' : undefined
  return (
    <button type="button" className={variant} {...props}>
      {Icon && <Icon />}
      {children}
    </button>
  )
}

export function External(props) {
  return <a className="textlink" target="_blank" rel="noopener noreferrer" {...props} />
}

export function Hint(props) {
  return <p className="helper" {...props} />
}

export function Fold({ title, tool, children, ...props }) {
  return (
    <details className={tool ? 'production-tools' : undefined} {...props}>
      <summary>{title}</summary>
      {children}
    </details>
  )
}

export function Heading({ title, count = null, children }) {
  return (
    <Section>
      <h2>{title}{count != null && <> <span className="count">{count}</span></>}</h2>
      {children}
    </Section>
  )
}

export function Alert({ children }) {
  return children ? (
    <p role="alert" className="warn">{children}</p>
  ) : null
}

export function IconButton({ label, className = '', children, ...props }) {
  return (
    <Action className={('icon ' + className).trim()} aria-label={label} title={label} {...props}>
      {children}
    </Action>
  )
}
// Keep the hit targets still. On reversal the old mark's rect includes its in-flight transform.
export function useSelectionMotion(value) {
  const group = useRef(null)
  const previous = useRef(null)
  useLayoutEffect(() => {
    const mark = group.current.querySelector('.active > .selection')
    const last = previous.current
    previous.current = mark
    if (!mark || !last?.isConnected || last === mark || !mark.animate) return
    const from = last.getBoundingClientRect()
    last.getAnimations().forEach((animation) => animation.cancel())
    if (!from.width || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const to = mark.getBoundingClientRect()
    if (!to.width) return
    const x = from.left - to.left
    const y = from.top - to.top
    const start = `translate(${x}px, ${y}px) scaleX(${from.width / to.width})`
    const duration = Math.min(260, 180 + Math.hypot(x, y) * .35)
    mark.animate(
      [{ transform: start }, { transform: 'none' }],
      { duration, easing: 'cubic-bezier(.28,.48,.25,1)' },
    )
  }, [value])
  return group
}

export function TabButton({ active, children, ...props }) {
  return (
    <Action aria-pressed={active} className={active ? 'active' : ''} {...props}>
      {children}
      <i className="selection" aria-hidden="true" />
    </Action>
  )
}
export function Tabs({ options, value, change, label, children, className = 'tabs', disabled, ...props }) {
  const group = useSelectionMotion(value)
  return (
    <div ref={group} className={className} {...props}>
      {options.map((option) => {
        const [key, title] = Array.isArray(option) ? option : [option, label ? label(option) : option]
        return (
          <TabButton key={key} active={value === key} disabled={disabled} onClick={() => change(key)}>
            {title}
          </TabButton>
        )
      })}
      {children}
    </div>
  )
}

export function NewTopicButton({ primary = true, agent = false }) {
  const { edit } = useApp()
  return (
    <Action primary={primary} icon={Plus} onClick={() => edit({ agent })}>新建选题</Action>
  )
}
export function Modal({ title, close, children, wide, onSubmit, formClass, submit }) {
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
          <IconButton label="关闭" onClick={close} icon={X} />
        </header>
        {onSubmit ? (
          <form onSubmit={onSubmit} className={formClass}>
            {children}
            {submit && (
              <footer><Submit>{submit}</Submit></footer>
            )}
          </form>
        ) : (
          children
        )}
      </div>
    </dialog>
  )
}
// Copy the browser-owned list before clearing it so the same file can be selected again.
export function usePicker(accept, select, multiple = false) {
  const ref = useRef()
  function change({ target }) {
    const files = Array.from(target.files)
    target.value = ''
    if (files.length) select(multiple ? files : files[0])
  }
  return {
    input: <input hidden type="file" ref={ref} accept={accept} multiple={multiple} onChange={change} />,
    open: () => ref.current.click(),
  }
}

export function SearchBox({ label, value, change, ...props }) {
  return (
    <input type="search" aria-label={label} value={value} onChange={(e) => change(e.target.value)} {...props} />
  )
}

// Index immutable rows on the first nonempty search. A replaced row never inherits another account's text.
export function textMatch(fields) {
  const key = perSnapshot((row) => fields(row).join(' ').toLowerCase())
  return (row, term) => !term || key(row).includes(term)
}

// Accept simple labels, [value, label, optional key] pairs, or records with an id and title.
export function Select({ options, empty, onValue, onChange, ...props }) {
  return (
    <select {...props} onChange={onValue ? (e) => onValue(e.target.value) : onChange}>
      {empty != null && <option value="">{empty}</option>}
      {options.map((item) => {
        if (typeof item === 'string') return <option key={item}>{item}</option>
        const [value, label, key = value] = Array.isArray(item) ? item : [item.id, item.title]
        return (
          <option key={key} value={value}>{label}</option>
        )
      })}
    </select>
  )
}

export function Field({
  label,
  name,
  value,
  options,
  multi = false,
  onValue,
  controlled = !!onValue,
  plain,
  ...props
}) {
  const opts = { name, [controlled ? 'value' : 'defaultValue']: value ?? '', ...props }
  if (onValue) opts.onChange = (e) => onValue(e.target.value)
  return (
    <label className={plain ? undefined : 'field'}>
      {plain ? label : <span>{label}</span>}
      {options ? (
        <Select {...opts} options={options} />
      ) : multi ? (
        <textarea rows={3} {...opts} />
      ) : (
        <input {...opts} />
      )}
    </label>
  )
}
export function DateField({ value, min, precise = false, ...props }) {
  return (
    <Field
      {...props}
      type="datetime-local"
      step={precise ? '0.001' : '1'}
      min={min == null ? undefined : localDate(min, precise)}
      value={localDate(value, precise)}
    />
  )
}

export function useCover(version, initial, upload = false) {
  const { s } = useApp()
  const images = coversFor(s.assets)
  const [cover, choose] = useState(initial ?? (version ? 'version' : ''))
  const url = cover === 'version' ? version : findId(images, cover)?.url
  const options = [['', upload ? '不上传封面' : '另行准备']]
  if (version) options.push(['version', upload ? '使用此版封面' : '本版封面'])
  for (const image of images) options.push(image)
  if (!upload && cover && !url) options.push([cover, '原封面已失效，请重选'])
  return {
    picker: <Field name="cover" label="封面" value={cover} onValue={choose} options={options} />,
    preview: url && <img className="douyin-cover" src={url} alt={upload ? '待上传封面' : '封面预览'} />,
  }
}

export function CostLine({ e }) {
  const { s } = useApp()
  const { spent, held, planned, total } = totals(forEpisode(s.fees, e.id))
  return (
    <div className="costline">
      <span>已结算 <b>{money(spent, s.options.currency)}</b></span>
      <span>在途 / 待对账 <b>{money(held, s.options.currency)}</b></span>
      {planned > 0 && (
        <span>计划 <b>{money(planned, s.options.currency)}</b></span>
      )}
      {e.budget != null && (
        <span>
          扣除预留后{' '}
          <b className={total > e.budget ? 'danger' : ''}>{money(e.budget - total, s.options.currency)}</b> /{' '}
          {money(e.budget, s.options.currency)}
        </span>
      )}
    </div>
  )
}
export function Source({ value }) {
  return /^https?:\/\/[^\s]+$/i.test(value) ? (
    <External href={value}>{value} <SquareArrowOutUpRight size={13} /></External>
  ) : (
    value || '待核实'
  )
}
export function Brief({ t }) {
  const { s } = useApp()
  const asset = findId(s.assets, t.asset)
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
            <a className="textlink" href={'#breakdowns/' + t.reference}>查看口播时间轴 <ArrowUpRight size={14} /></a>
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
    <Action primary type="submit" disabled={busy} icon={Check}>{children}</Action>
  )
}
