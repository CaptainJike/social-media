import { scope } from './scope'
import { AccountPicker } from './accounts'
import React, { useState, useEffect, useRef, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import {
  LayoutDashboard,
  Lightbulb,
  AudioLines,
  Clapperboard,
  MonitorPlay,
  Captions,
  Wallet,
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
} from 'lucide-react'
import {
  IconButton,
  deferred,
  NewTopicButton,
  AppContext,
  versions,
  latestExports,
  isFirstProject,
} from './ui'
import { Topics, Home, Editor } from './topics'
import { useChoice } from './agenda'
import './style.css'
import './controls.css'
import './theme.css'
import './operations.css'

const Breakdowns = deferred(() => import('./breakdowns'), 'Breakdowns')
const Storyboard = deferred(() => import('./storyboard'), 'Storyboard')
const Projects = deferred(() => import('./projects'), 'Projects')
const Assets = deferred(() => import('./projects'), 'Assets')
const Review = deferred(() => import('./review'), 'Review')
const CaptionStudio = deferred(() => import('./captions'), 'CaptionStudio')
const SubtitleEditor = deferred(() => import('./subtitle-editor'), 'SubtitleEditor')
const Ledger = deferred(() => import('./ledger'), 'Ledger')
const Publish = deferred(() => import('./publish'), 'Publish')
const Knowledge = deferred(() => import('./knowledge'), 'Knowledge')

const pages = [
  ['home', LayoutDashboard, '今日工作台'],
  ['topics', Lightbulb, '选题池'],
  ['breakdowns', AudioLines, '爆款拆解'],
  ['knowledge', BookOpen, '知识库'],
  ['atlas', Orbit, '创作星图'],
  ['projects', Clapperboard, '制作项目'],
  ['captions', Captions, '视频增强与字幕'],
  ['review', MonitorPlay, '审片室'],
  ['assets', LibraryBig, '素材库'],
  ['publish', CalendarDays, '发布登记'],
  ['fees', Wallet, '费用台账'],
  ['report', ChartNoAxesCombined, '发布复盘'],
]
const route = () => location.hash.slice(1).split('/')
const themeKey = 'studio:theme:' + scope
const themes = { dark: [Moon, '夜间'], light: [Sun, '日间'], auto: [Monitor, '跟随系统'] }
function Theme() {
  const { notify } = React.useContext(AppContext)
  const [theme, set] = useState(() => {
    try {
      const value = localStorage.getItem(themeKey)
      if (Object.hasOwn(themes, value)) return value
    } catch {}
    return 'dark'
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
const primary = ['home', 'topics', 'projects', 'publish', 'report']
const labels = ['今日', '选题', '制作', '发布', '复盘']
function Navigation({ current, count, close, mini }) {
  const [pins, save] = useChoice('pins')
  const secondary = pages.filter(([key]) => !primary.includes(key))
  const link = ([key, Icon, label]) => (
    <a
      key={key}
      href={'#' + key}
      title={label}
      aria-current={key === current ? 'page' : undefined}
      className={key === current ? 'active' : ''}
      onClick={close}
    >
      <Icon size={19} />
      <span>{labels[primary.indexOf(key)] ?? label}</span>
      {key === 'review' && count > 0 && <b>{count}</b>}
    </a>
  )
  return (
    <nav>
      {primary.map((key) => link(pages.find((x) => x[0] === key)))}
      {secondary.filter(([key]) => pins.includes(key)).map(link)}
      {[
        ['选题工具', ['breakdowns', 'knowledge', 'atlas']],
        ['制作工具', ['assets', 'captions', 'review']],
        ['经营工具', ['fees']],
      ].map(([label, keys]) => {
        const items = secondary.filter(([key]) => keys.includes(key) && !pins.includes(key))
        if (mini) return items.map(link)
        return (
          items.length > 0 && (
            <details key={label} open={items.some(([key]) => key === current)}>
              <summary>{label}</summary>
              {items.map(link)}
            </details>
          )
        )
      })}
      <details className="nav-tools">
        <summary>固定工具</summary>
        {secondary.map(([key, , label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={pins.includes(key)}
              onChange={(ev) =>
                save(ev.target.checked ? [...pins, key] : pins.filter((k) => k !== key))
              }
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
  const [busy, lock] = useState(false),
    [menu, toggle] = useState(false),
    [mini, shrink] = useState(false)
  const timer = useRef(),
    pending = useRef(false)
  const notify = useCallback((text, error = false) => {
    clearTimeout(timer.current)
    msg({ text, error })
    timer.current = setTimeout(() => msg(null), error ? 5500 : 3100)
  }, [])
  const refresh = useCallback(
    async (silent = true) => {
      if (pending.current) return
      pending.current = true
      lock(true)
      try {
        const r = await fetch(scope + '/api/state')
        const next = await r.json()
        if (!r.ok) throw Error(next.error)
        update(next)
        document.title = next.account.name + ' · Social Media'
        if (!silent) notify('已同步本地项目和导出文件')
      } catch (err) {
        notify('连接工作台失败 · ' + err.message, true)
      } finally {
        pending.current = false
        lock(false)
      }
    },
    [notify],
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
        const response = await fetch(scope + '/api/returns', { signal: controller.signal })
        if (!response.ok || (await response.json()).token === token || pending.current) return
        const fresh = await fetch(scope + '/api/state', { signal: controller.signal })
        if (!fresh.ok) return
        const data = await fresh.json()
        // Do not interrupt a form submit or replace a newer local change.
        if (!pending.current && !controller.signal.aborted)
          update((old) =>
            old.returns?.token === token && old.revision <= data.revision ? data : old,
          )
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
  async function run(action, message) {
    if (pending.current) return
    pending.current = true
    lock(true)
    try {
      const r = await fetch(scope + '/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...action, revision: s.revision }),
      })
      const data = await r.json()
      if (!r.ok) throw Error(data.error)
      update((old) => ({ ...old, ...data }))
      notify(message)
      return data
    } catch (err) {
      notify(err.message, true)
    } finally {
      pending.current = false
      lock(false)
    }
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
  const current = pages.find((x) => x[0] === page) || pages[0]
  const count = [...latestExports(versions(s)).values()].filter((x) => x.result !== '通过').length
  const today = new Date().toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
  const views = {
    home: <Home />,
    topics: <Topics key={id} id={id} />,
    knowledge: <Knowledge id={id} action={draft} />,
    atlas: <Knowledge atlas id={id} action={draft} />,
    breakdowns: <Breakdowns id={id} />,
    publish: <Publish key={id} id={id} />,
    projects:
      draft === 'board' ? (
        <Storyboard key={id} id={id} />
      ) : id === 'running' ? null : (
        <Projects id={id} />
      ),
    captions: <CaptionStudio episodeId={id} />,
    review: <Review id={id} />,
    assets: <Assets id={id} />,
    fees: <Ledger id={id} />,
    report: <Ledger key={'report-' + id + '-' + draft} id={id} detail={draft} report />,
  }
  return (
    <AppContext.Provider value={{ s, refresh, notify, busy, run, edit }}>
      {page === 'captions' && draft ? (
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
            {scope && <AccountPicker page={current[0]} />}
            <Navigation
              mini={mini}
              current={current[0]}
              count={count}
              close={() => toggle(false)}
            />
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
              <h1>{current[2]}</h1>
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
                disabled={busy}
                onClick={() => refresh(false)}
              >
                <RefreshCw />
              </IconButton>
              {(current[0] === 'topics' || (current[0] === 'home' && !isFirstProject(s))) && (
                <NewTopicButton />
              )}
            </header>
            {s.warnings.map((x) => (
              <p key={x} className="warn">
                {x}
              </p>
            ))}
            {views[current[0]]}
          </main>
        </div>
      )}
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
