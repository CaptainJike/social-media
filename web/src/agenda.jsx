import React, { useState, useEffect } from 'react'
import { scope } from './scope'
import { useApp, Modal } from './ui'

export function useChoice(name) {
  const key = 'studio:' + name + ':' + scope
  const [choices, choose] = useState(() => {
    try {
      const list = JSON.parse(localStorage.getItem(key))
      if (Array.isArray(list)) return list
    } catch {}
    return []
  })
  function save(list) {
    choose(list)
    try {
      localStorage.setItem(key, JSON.stringify(list))
    } catch {}
  }
  return [choices, save]
}

export function Agenda() {
  const { s } = useApp()
  const [picked, save] = useChoice('agenda')
  const [data, set] = useState(null),
    [limit, filter] = useState(''),
    [open, show] = useState(false),
    [nonce, retry] = useState(0)
  useEffect(() => {
    let n = 0
    async function load() {
      const request = ++n
      try {
        const reply = await fetch('/api/accounts')
        if (!reply.ok) throw Error()
        const { accounts } = await reply.json()
        const ids = [
          s.account.id,
          ...picked.filter((id) => id !== s.account.id && accounts.some((x) => x.id === id)),
        ]
        const r = await fetch(scope + '/api/agenda', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
        })
        if (!r.ok) throw Error()
        const results = await r.json()
        if (request === n) set({ ...results, choices: accounts })
      } catch {
        if (request === n) set({ error: true })
      }
    }
    load()
    const timer = setInterval(load, 60000)
    window.addEventListener('focus', load)
    return () => {
      n++
      clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [s, picked, nonce])
  if (!data) return <p className="helper">正在核对本机待办…</p>
  if (data.error)
    return (
      <p>
        无法核对待办 <button onClick={() => retry(nonce + 1)}>重试</button>
      </p>
    )
  const rows = []
  for (const x of data.accounts) {
    const name = data.choices.find((a) => a.id === x.id)?.name
    const add = (count, title, route, at, minutes) => {
      if (count && (!limit || minutes <= +limit))
        rows.push({ name, count, title, at, minutes, href: '/w/' + x.id + '/#' + route })
    }
    add(x.running, '核对计时', 'projects/running', 0, 5)
    add(x.due, '到期复盘', 'report/due', x.earliest, 5)
    add(x.pending, '发布计划', 'publish/plan', x.planned, 30)
    add(x.undecided, '核对定稿去向', 'publish/next', null, 15)
  }
  rows.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
  return (
    <section className="ops agenda panel">
      <div className="section toolbar">
        <h2>今日待办</h2>
        <div className="actions">
          <select aria-label="可用时间" value={limit} onChange={(ev) => filter(ev.target.value)}>
            <option value="">不限时长</option>
            {[5, 15, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} 分钟内
              </option>
            ))}
          </select>
          <button onClick={() => show(true)}>汇总账号 · {data.accounts.length}</button>
        </div>
      </div>
      {data.accounts
        .filter((x) => x.unavailable)
        .map((x) => (
          <p className="warn" key={x.id}>
            {data.choices.find((a) => a.id === x.id)?.name}{' '}
            暂不可用，请检查账号或先在本机打开以升级。
          </p>
        ))}
      {!rows.length && (
        <p className="helper">
          {limit
            ? '没有匹配时长的待办。'
            : data.accounts.some((x) => x.unavailable)
              ? '部分账号无法核对。'
              : '暂无计时、待登记或到期复盘。'}
        </p>
      )}
      {rows.map((r) => (
        <a className="ops-row" href={r.href} key={r.href}>
          <div>
            <strong>
              {r.title} · {r.count}
            </strong>
            <span> · {r.name}</span>
          </div>
          <small>
            {r.at ? new Date(r.at).toLocaleString() + ' · ' : ''}预计每项 {r.minutes} 分钟 →
          </small>
        </a>
      ))}
      {data.overlap && <p className="helper">存在重叠计时，已按区间去重。请回原项目核对。</p>}
      {open && (
        <Modal title="选择汇总账号" close={() => show(false)}>
          <p className="helper">
            只汇总本机选定账号的待办数、时间和去重工时。打开待办后进入对应账号。此选择仅在本浏览器当前账号生效。
          </p>
          <form
            onSubmit={(ev) => {
              ev.preventDefault()
              set(null)
              save(new FormData(ev.currentTarget).getAll('account'))
              show(false)
            }}
          >
            {data.choices.map((x) => (
              <label key={x.id}>
                <input
                  type="checkbox"
                  name="account"
                  value={x.id}
                  disabled={x.id === s.account.id}
                  defaultChecked={x.id === s.account.id || picked.includes(x.id)}
                />{' '}
                {x.name}
              </label>
            ))}
            <small>
              所选可用账号累计人工用时 {(data.total / 3600000).toFixed(2)} 小时（截至上次汇总）
            </small>
            <footer>
              <button className="primary">应用选择</button>
            </footer>
          </form>
        </Modal>
      )}
    </section>
  )
}
