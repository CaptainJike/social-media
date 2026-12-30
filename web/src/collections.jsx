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
    <Alert>
      {error} <Action onClick={() => again(retry + 1)}>重试</Action>
    </Alert>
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

// Filter the complete collection first. Keep a keyboard fallback even when scrolling loads more.
export function Batch({ rows, className, size = 30, media, manual, scroll, children }) {
  const [limit, extend] = useState(size)
  const more = useRef(),
    grid = useRef()
  const next = () => extend(limit + size)
  useEffect(() => {
    if (manual || !window.IntersectionObserver || (!media && !more.current)) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue
          observer.unobserve(target)
          if (target === more.current) next()
          else target.preload = 'metadata'
        }
      },
      { rootMargin: '120px' },
    )
    if (more.current) observer.observe(more.current)
    if (media)
      for (const video of grid.current.querySelectorAll('video[data-thumbnail][preload="none"]'))
        observer.observe(video)
    return () => observer.disconnect()
  }, [limit, rows, manual, media, size])
  const items = rows.slice(0, limit).map(children)
  const button = limit < rows.length && (
    <button type="button" ref={more} onClick={next}>
      加载更多{media && '素材'}
    </button>
  )
  if (scroll)
    return (
      <div className={className}>
        {items}
        {button}
      </div>
    )
  return (
    <>
      {className ? (
        <div className={className} ref={grid}>
          {items}
        </div>
      ) : (
        items
      )}
      {button}
    </>
  )
}
