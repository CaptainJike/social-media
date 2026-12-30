import { useCallback, useEffect, useRef, useState } from 'react'
import { asJson, request } from './scope'

// The lock and abort signal belong to one mounted form, even between React renders.
export function useTask({ notify, cancelled = '' } = {}) {
  const active = useRef()
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const cancel = () => active.current?.abort()
  useEffect(() => cancel, [])

  const task = useCallback(
    async (name, fn) => {
      if (active.current) return
      const ctrl = new AbortController()
      active.current = ctrl
      working(name)
      fail('')
      try {
        return await fn(ctrl.signal)
      } catch (e) {
        if (ctrl.signal.aborted) fail(cancelled)
        else if (notify) notify(e.message, true)
        else fail(e.message)
      } finally {
        active.current = null
        working(false)
      }
    },
    [notify, cancelled],
  )
  const run = useCallback((fn) => task(true, fn), [task])
  return { busy, error, fail, task, cancel, run, active }
}

export function useObjectUrl() {
  const [url, save] = useState('')
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url)
    },
    [url],
  )

  return [url, blob => save(blob ? URL.createObjectURL(blob) : '')]
}

export function useVideoTask() {
  const { busy, error, fail, task, cancel } = useTask()
  const [url, save] = useObjectUrl()
  function reset() {
    fail('')
    save('')
  }

  function run(name, body, receive) {
    return task(name, async (signal) => {
      if (name === 'join') save('')
      const result = await request(receive ? 'inspect' : name === 'join' ? 'splice' : 'overlay', {
        ...asJson('POST', body),
        signal,
        responseType: receive ? 'json' : 'blob',
      })
      if (signal.aborted) return
      if (receive) receive(result)
      else save(result)
    })
  }
  return { busy, error, url, run, cancel, reset }
}

// Each route owns its reads. A late response must not replace another record or form.
export function useLoad(dependencies, load, receive, fail, done, delay = 0) {
  useEffect(() => {
    if (!load) return
    const ctrl = new AbortController()
    const { signal } = ctrl
    let timer
    async function check() {
      try {
        const data = await load(signal)
        if (signal.aborted) return
        // A job may request another check after its last response. Never overlap requests.
        const retry = receive(data)
        if (typeof retry === 'number' && retry > 0) timer = setTimeout(check, retry)
      } catch (e) {
        if (!signal.aborted) fail(e.message)
      } finally {
        if (!signal.aborted) done?.()
      }
    }
    if (delay) timer = setTimeout(check, delay)
    else check()
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, dependencies)
}

export function useClock(interval, active = true) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    tick(Date.now())
    const timer = setInterval(() => tick(Date.now()), interval)
    return () => clearInterval(timer)
  }, [interval, active])
  return now
}
