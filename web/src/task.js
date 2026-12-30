import { useEffect, useRef, useState } from 'react'
import { asJson, request } from './scope'

// The lock and abort signal belong to one mounted form, even between React renders.
export function useTask({ notify, cancelled = '' } = {}) {
  const active = useRef()
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const cancel = () => active.current?.abort()
  useEffect(() => cancel, [])

  async function task(name, fn) {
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
  }
  return { busy, error, fail, task, cancel, run: (fn) => task(true, fn) }
}

export function useVideoTask() {
  const { busy, error, fail, task, cancel } = useTask()
  const [url, save] = useState('')
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url)
    },
    [url],
  )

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
      else save(URL.createObjectURL(result))
    })
  }
  return { busy, error, url, run, cancel, reset }
}
