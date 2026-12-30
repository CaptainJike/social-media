import { useEffect, useRef, useState } from 'react'
import { perSnapshot } from './versions.mjs'
import { useLoad } from './task'
import { api } from './scope'
import { AppContext, useApp, Action, Alert, Hint } from './ui'

// One request per imported collection and account snapshot, even with multiple open panels.
const archives = perSnapshot(() => new Map())
export function Imported({ view, children }) {
  const app = useApp()
  const { s } = app
  const cache = archives(s.production)
  const [past, show] = useState(null)
  const [error, warn] = useState('')
  const [retry, again] = useState(0)
  const load = view && !s.research
  useLoad(
    [cache, load, view, retry],
    load &&
      (() => {
        warn('')
        if (!cache.has(view))
          cache.set(
            view,
            api('state?view=' + view).catch((e) => {
              cache.delete(view)
              throw e
            }),
          )
        return cache.get(view)
      }),
    show,
    warn,
  )
  if (!load) return children
  const warning = error && (
    <Alert>{error} <Action onClick={() => again(retry + 1)}>重试</Action></Alert>
  )
  if (!past) return warning || <Hint role="status">正在读取历史资料…</Hint>
  const state = { ...s, ...past, production: { ...s.production, ...past.production } }
  return (
    <AppContext.Provider value={{ ...app, s: state }}>
      {warning}
      {children}
    </AppContext.Provider>
  )
}

// All local grids share one observer. React releases observation on replacement or unmount.
let observer
function observe(video) {
  if (!window.IntersectionObserver) return
  observer ??= new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue
      observer.unobserve(target)
      target.preload = 'metadata'
    }
  }, { rootMargin: '120px' })
  observer.observe(video)
  return () => observer.unobserve(video)
}
export function VideoThumb({ src, time = 0.4, manual = false }) {
  const preload = manual || window.IntersectionObserver ? 'none' : 'metadata'
  return <video key={src} ref={manual ? null : observe} muted playsInline preload={preload} src={src + '#t=' + time} />
}

// Filter the complete collection first. Keep a keyboard fallback even when scrolling loads more.
export function Batch({ rows, className, size = 30, media, manual, scroll, children }) {
  const [limit, extend] = useState(size)
  const more = useRef()
  const next = () => extend(limit + size)
  useEffect(() => {
    if (manual || !window.IntersectionObserver || !more.current) return
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) next()
    }, { rootMargin: '120px' })
    watcher.observe(more.current)
    return () => watcher.disconnect()
  }, [limit, rows, manual, size])
  const items = rows.slice(0, limit).map(children)
  const button = limit < rows.length && (
    <button type="button" ref={more} onClick={next}>加载更多{media && '素材'}</button>
  )
  if (scroll) return <div className={className}>{items}{button}</div>
  return <>{className ? <div className={className}>{items}</div> : items}{button}</>
}
