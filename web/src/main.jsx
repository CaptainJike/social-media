import { useTask } from './task'
import { pendingReviews } from './versions.mjs'
import { applyChanges } from '../../modules/topics/records.mjs'
import { scope, api, accountIndex } from './scope'
import './accounts.css'
import React, { useState, useEffect, useRef, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ChevronsUpDown,
  LayoutDashboard,
  Lightbulb,
  AudioLines,
  Clapperboard,
  MonitorPlay,
  Captions,
  Wallet,
  BriefcaseBusiness,
  Layers3,
  Pin,
  ChartNoAxesCombined,
  LibraryBig,
  RefreshCw,
  HardDrive,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Menu,
  CircleCheck,
  AlertCircle,
  CalendarDays,
  Orbit,
  BookOpen,
  Moon,
  Sun,
  Monitor,
  Sparkles,
} from 'lucide-react'
import { IconButton, deferred, NewTopicButton, AppContext, versions, isFirstProject, useSelectionMotion } from './ui'
import { Topics, Home, Editor } from './topics'
import { useChoice } from './agenda'
import './style.css'
import './controls.css'
import './theme.css'
import './operations.css'

const Storyboard = deferred(() => import('./storyboard'), 'Storyboard')
const Agent = deferred(() => import('./agent'), 'Agent')
const SubtitleEditor = deferred(() => import('./subtitle-editor'), 'SubtitleEditor')
const Ledger = deferred(() => import('./ledger'), 'Ledger')
const Knowledge = deferred(() => import('./knowledge'), 'Knowledge')
const projects = () => import('./projects')

// Navigation, page title and the active view share one entry per route.
const primary = [
  ['home', LayoutDashboard, '今日工作台', Home, '今日'],
  ['topics', Lightbulb, '选题池', Topics, '选题'],
  ['projects', Clapperboard, '制作项目', deferred(projects, 'Projects'), '制作'],
  ['publish', CalendarDays, '发布登记', deferred(() => import('./publish'), 'Publish'), '发布'],
  ['report', ChartNoAxesCombined, '发布复盘', Ledger, '复盘'],
]
const secondary = [
  ['breakdowns', AudioLines, '爆款拆解', deferred(() => import('./breakdowns'), 'Breakdowns')],
  ['knowledge', BookOpen, '知识库', Knowledge],
  ['atlas', Orbit, '创作星图', Knowledge],
  ['captions', Captions, '视频增强与字幕', deferred(() => import('./captions'), 'CaptionStudio')],
  ['review', MonitorPlay, '审片室', deferred(() => import('./review'), 'Review')],
  ['assets', LibraryBig, '素材库', deferred(projects, 'Assets')],
  ['fees', Wallet, '费用台账', Ledger],
]
const routes = new Map([...primary, ...secondary].map((entry) => [entry[0], entry]))

const route = () => location.hash.slice(1).split('/')
const themeKey = 'studio:theme:' + scope
const themes = { dark: [Moon, '夜间'], light: [Sun, '日间'], auto: [Monitor, '跟随系统'] }
function Theme({ initial = 'dark' }) {
  const { notify } = React.useContext(AppContext)
  const [theme, set] = useState(() => {
    try {
      const value = localStorage.getItem(themeKey)
      if (Object.hasOwn(themes, value)) return value
    } catch {}
    return initial
  })
  React.useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  const [Icon, label] = themes[theme]
  const next = { dark: 'light', light: 'auto', auto: 'dark' }[theme]
  return (
    <IconButton
      className="refresh"
      label={label + ' · 切换至' + themes[next][1]}
      onClick={() => {
        set(next)
        try {
          localStorage.setItem(themeKey, next)
        } catch {
          notify('浏览器未允许保存主题，本页仍可切换', true)
        }
      }}
    >
      <Icon />
    </IconButton>
  )
}
function Navigation({ current, count, close, mini }) {
  const [pins, save] = useChoice('pins')
  const group = useSelectionMotion(current)
  const link = ([key, Icon, label, , short]) => (
    <a
      key={key}
      href={'#' + key}
      title={label}
      aria-current={key === current ? 'page' : undefined}
      className={key === current ? 'active' : ''}
      onClick={close}
    >
      <i className="selection" aria-hidden="true" />
      <Icon size={19} />
      <span>{short ?? label}</span>
      {key === 'review' && count > 0 && <b>{count}</b>}
    </a>
  )
  return (
    <nav ref={group}>
      {primary.map(link)}
      {secondary.filter(([key]) => pins.includes(key)).map(link)}
      {[
        ['选题工具', Lightbulb, ['breakdowns', 'knowledge', 'atlas']],
        ['制作工具', Layers3, ['assets', 'captions', 'review']],
        ['经营工具', BriefcaseBusiness, ['fees']],
      ].map(([label, Icon, keys]) => {
        const items = secondary.filter(([key]) => keys.includes(key) && !pins.includes(key))
        if (mini) return items.map(link)
        return (
          items.length > 0 && (
            <details key={label} open={items.some(([key]) => key === current)}>
              <summary>
                <Icon />
                {label}
              </summary>
              {items.map(link)}
            </details>
          )
        )
      })}
      <details className="nav-tools">
        <summary>
          <Pin />
          固定工具
        </summary>
        {secondary.map(([key, , label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={pins.includes(key)}
              onChange={(ev) => save(ev.target.checked ? [...pins, key] : pins.filter((k) => k !== key))}
            />
            {label}
          </label>
        ))}
      </details>
    </nav>
  )
}
function App() {
  const [[page, id, draft, reviewId], navigate] = useState(route)
  const [s, update] = useState(null),
    [topic, edit] = useState(null),
    [message, msg] = useState(null)
  const [picker, setPicker] = useState(null)
  const [menu, toggle] = useState(false),
    [mini, shrink] = useState(false)
  const timer = useRef()
  const notify = useCallback((text, error = false) => {
    clearTimeout(timer.current)
    msg({ text, error })
    timer.current = setTimeout(() => msg(null), error ? 5500 : 3100)
  }, [])
  const { run: openPicker } = useTask({ notify })
  function manage() {
    return openPicker(async () => {
      const [{ AccountPicker }, { accounts }] = await Promise.all([import('./accounts'), accountIndex()])
      setPicker({ Dialog: AccountPicker, items: accounts })
    })
  }
  const { busy: pendingAction, active: pending, run: submit, task } = useTask({ notify })
  const busy = Boolean(pendingAction)
  const refresh = useCallback(
    (silent = true) =>
      task('refresh', async (signal) => {
        const next = await api('state?view=desk', null, signal).catch((e) => {
          throw Error('连接工作台失败 · ' + e.message)
        })
        update(next)
        document.title = next.account.name + ' · Social Media'
        if (!silent) notify('已同步本地项目和导出文件')
      }),
    [task, notify],
  )
  const token = s?.returns?.token
  const watching = s?.returns?.enabled
  useEffect(() => {
    if (!token) return
    let reading = false
    const controller = new AbortController()
    async function check() {
      if (reading || pending.current || document.hidden) return
      reading = true
      try {
        const current = await api('returns', null, controller.signal)
        if (current.token === token || pending.current) return
        const data = await api('state?view=desk', null, controller.signal)
        // Do not interrupt a form submit or replace a newer local change.
        if (!pending.current && !controller.signal.aborted)
          update((old) => (old.returns?.token === token && old.revision <= data.revision ? data : old))
      } catch {
        // An offline workbench catches up on the next poll.
      } finally {
        reading = false
      }
    }
    const interval = setInterval(check, watching ? 2000 : 15000)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearInterval(interval)
      controller.abort()
      document.removeEventListener('visibilitychange', check)
    }
  }, [token, watching])
  function run(action, message) {
    return submit(async () => {
      const result = await api('action', { ...action, revision: s.revision, delta: true })
      const data = applyChanges(s, result)
      update(data)
      notify(message)
      return data
    })
  }
  useEffect(() => {
    refresh()
    const onNav = () => {
      navigate(route())
      toggle(false)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onNav)
    return () => window.removeEventListener('hashchange', onNav)
  }, [refresh])
  useEffect(() => {
    const d = document.querySelector('dialog[open]')
    if (!d || !message?.error) return
    const item = document.createElement('div')
    item.className = 'errorbar'
    item.textContent = message.text
    d.querySelector('.sheet').prepend(item)
    return () => item.remove()
  }, [message])
  // Resolve the aggregate link inside its destination account once. Stopping the
  // clock must not change the project being viewed, including after a reload.
  useEffect(() => {
    if (!s || page !== 'projects' || id !== 'running') return
    const active = s.production.sessions.find((x) => x.ended == null)
    if (!active) notify('计时已结束，请重新核对待办')
    location.replace(active ? '#projects/' + active.episode : '#home')
  }, [page, id, s, notify])
  if (!s)
    return (
      <div className="loading">
        <img width="68" src={scope + '/media/logo'} />
        <h2>{message?.text || 'Social Media'}</h2>
        <button onClick={() => refresh()}>重新连接</button>
      </div>
    )
  const [current, , title, View] = routes.get(page) ?? primary[0]
  const agent = scope && (page === 'agent' || (!page && !s.production.sessions.some((item) => item.ended == null)))
  const key =
    page === 'report' ? 'report-' + id + '-' + draft : ['topics', 'publish'].includes(page) ? id : undefined
  const count = pendingReviews(versions(s)).length
  const today = new Date().toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
  return (
    <AppContext.Provider value={{ s, refresh, notify, busy, run, edit }}>
      {agent ? (
        <Agent
          key={[id, draft].join('/')}
          episode={id && id !== 'topic' && id !== 'new' ? id : null}
          topic={id === 'topic' ? draft : null}
          manage={manage}
          theme={<Theme initial="light" />}
        />
      ) : page === 'captions' && draft ? (
        <SubtitleEditor
          key={[id, draft, reviewId].join('/')}
          episodeId={id}
          draft={draft}
          reviewId={reviewId}
        />
      ) : (
        <div className={'layout ' + (mini ? 'mini ' : '') + (menu ? 'opened' : '')}>
          {menu && <div className="scrim" onClick={() => toggle(false)} />}
          <aside>
            <a className="brand" href="#home">
              <img alt="" src="/brand.svg" />
              <strong>
                Social<span>Media</span>
              </strong>
            </a>
            {scope && (
              <button className="account-picker" onClick={manage} aria-label="切换或管理账号">
                <img alt="" width="23" height="23" src={scope + '/media/logo'} />
                <span>{s.account.name}</span>
                <ChevronsUpDown size={16} />
              </button>
            )}
            <Navigation mini={mini && !menu} current={current} count={count} close={() => toggle(false)} />
            <div className="bottom">
              <div className="local">
                <HardDrive size={18} />
                <span>本机存储</span>
                <i />
              </div>
              <button
                className="fold"
                onClick={() => shrink(!mini)}
                aria-label={mini ? '展开导航' : '折叠导航'}
                aria-expanded={!mini}
              >
                {mini ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
                <span>收起导航</span>
              </button>
            </div>
          </aside>
          <main>
            <header className="top">
              <IconButton label="打开导航" className="mobile" onClick={() => toggle(true)}>
                <Menu />
              </IconButton>
              <h1>{title}</h1>
              {scope && (
                <span className="account-tag" title={s.account.name}>
                  {s.account.name}
                </span>
              )}
              <span className="date">
                <CalendarDays size={15} />
                {today}
              </span>
              <div className="grow" />
              {scope && <a className="btn soft" href="#agent"><Sparkles size={16} />创作 Agent</a>}
              {page === 'captions' ||
              page === 'breakdowns' ||
              (!s.projects.length && !s.connections.some((x) => x.kind === 'opentv')) ? (
                <div className="online">
                  <HardDrive size={15} /> 本机处理
                </div>
              ) : (
                <div className={'online ' + (!s.online ? 'offline' : '')}>
                  <i />
                  OpenTV{' '}
                  {s.connections.some((x) => x.kind === 'opentv' && !x.available)
                    ? '路径失效'
                    : s.online
                      ? '在线'
                      : '服务离线'}
                </div>
              )}
              <Theme />
              <IconButton
                label="同步本地项目"
                className="refresh"
                aria-busy={pendingAction === 'refresh'}
                disabled={busy}
                onClick={() => refresh(false)}
              >
                <RefreshCw />
              </IconButton>
              {(current === 'topics' || (current === 'home' && !isFirstProject(s))) && <NewTopicButton />}
            </header>
            {s.warnings.map((x) => (
              <p key={x} className="warn">
                {x}
              </p>
            ))}
            {page === 'projects' && draft === 'board' ? (
              <Storyboard key={id} id={id} />
            ) : page === 'projects' && id === 'running' ? null : (
              <View
                key={key}
                id={id}
                episodeId={id}
                action={draft}
                detail={draft}
                report={page === 'report'}
                atlas={page === 'atlas'}
              />
            )}
          </main>
        </div>
      )}
      {picker && <picker.Dialog items={picker.items} page={agent ? 'agent' : current} close={() => setPicker(null)} />}
      {topic && <Editor topic={topic} close={() => edit(null)} />}
      {message && (
        <div role="status" className={'toast ' + (message.error ? 'err' : '')}>
          {message.error ? <AlertCircle size={17} /> : <CircleCheck size={17} />}
          {message.text}
          <IconButton label="关闭提示" onClick={() => msg(null)}>
            <X />
          </IconButton>
        </div>
      )}
    </AppContext.Provider>
  )
}
createRoot(document.getElementById('root')).render(<App />)
