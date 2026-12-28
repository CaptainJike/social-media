import { RuntimeTools } from './runtime'
import React, { useState } from 'react'
import { Layers, Workflow, Terminal, Unplug, CheckCircle2 } from 'lucide-react'
import { scope } from './scope'
import { useApp, Field } from './ui'
import { ratios, languages, currencies } from '../../modules/topics/preferences.mjs'

function useSave() {
  const { s, refresh, notify } = useApp()
  const [busy, lock] = useState(false),
    [message, set] = useState(null)
  async function save(endpoint, body) {
    if (busy) return
    lock(true)
    set(null)
    try {
      const r = await fetch(scope + '/api/' + endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, revision: s.settingsRevision }),
      })
      const data = await r.json()
      if (!r.ok) throw Error(data.error)
      if (body.op === 'check') {
        set('工程文件检查通过，可以关联。')
        return
      }
      await refresh()
      set('已保存至当前账号')
      notify('当前账号设置已更新')
      return true
    } catch (e) {
      set({ error: e.message })
    } finally {
      lock(false)
    }
  }
  return { save, busy, message, clear: () => set(null) }
}
function SaveStatus({ message }) {
  if (!message) return null
  if (message.error)
    return (
      <small role="alert" className="warn">
        {message.error}
      </small>
    )
  return (
    <small role="status">
      <CheckCircle2 size={14} /> {message}
    </small>
  )
}
function Integration({ kind, name, Icon, description }) {
  const { s } = useApp(),
    { save, busy, message, clear } = useSave()
  const links = s.connections.filter((x) => x.kind === kind),
    canvas = kind === 'opentv'
  const [draft, setDraft] = useState(null)
  const submit = async (op) => {
    if (await save('connections', { kind, op, path: draft.path.trim(), previous: draft.previous }))
      setDraft(null)
  }
  const start = (entry, remove = false) => {
    clear()
    setDraft({ previous: entry?.path, path: entry?.path || '', remove })
  }
  return (
    <section className="integration">
      <header>
        <Icon size={18} />
        <strong>{name}</strong>
        <span className={links.length ? 'enabled' : ''}>
          {!links.length
            ? '未关联'
            : links.some((x) => !x.available)
              ? '请检查路径'
              : canvas
                ? s.online
                  ? '画布在线'
                  : '文件可用 · 服务离线'
                : '已关联 ' + links.length + ' 个'}
        </span>
      </header>
      <p>{description}</p>
      {links.map((x) => (
        <div className="linked-row" key={x.path}>
          <div>
            <b>{x.name}</b>
            <small>
              {x.available ? '' : '路径不可用 · '}
              {x.path}
            </small>
          </div>
          <button type="button" disabled={busy} className="link" onClick={() => start(x)}>
            更换
          </button>
          <button type="button" disabled={busy} className="link" onClick={() => start(x, true)}>
            解除
          </button>
        </div>
      ))}
      {!draft ? (
        (!canvas || !links.length) && (
          <button className="soft" type="button" onClick={() => start()}>
            关联 {name}
          </button>
        )
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit(draft.remove ? 'remove' : draft.previous ? 'replace' : 'add')
          }}
        >
          {draft.remove ? (
            <p className="warn">
              <Unplug size={15} /> 确认解除 {draft.previous} ？外部文件不会删除。
            </p>
          ) : (
            <label className="field">
              <span>
                {name} {canvas ? '工程父目录' : '工程文件'}的完整路径
              </span>
              <input
                required
                autoFocus
                placeholder={
                  canvas ? '粘贴含工程子目录的文件夹路径' : '粘贴 project.concat 文件路径'
                }
                value={draft.path}
                onChange={(e) => {
                  clear()
                  setDraft({ ...draft, path: e.target.value })
                }}
              />
            </label>
          )}
          <div className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(null)
                clear()
              }}
            >
              取消
            </button>
            {!draft.remove && (
              <button
                className="soft"
                type="button"
                disabled={busy || !draft.path.trim()}
                onClick={() => submit('check')}
              >
                检查路径
              </button>
            )}
            <button className="primary" disabled={busy}>
              {draft.remove ? '确认解除' : draft.previous ? '确认更换' : '确认关联'}
            </button>
          </div>
        </form>
      )}
      <SaveStatus message={message} />
    </section>
  )
}
export function Integrations() {
  const { s } = useApp(),
    { save, busy, message } = useSave()
  return (
    <div className="integration-list">
      <p className="helper">
        每项都可跳过。用本机 MP4 就能完成字幕、导出和审片。外部文件只读，按账号分开存放。
      </p>
      <Integration
        name="OpenTV"
        kind="opentv"
        Icon={Workflow}
        description="读取画布及导出文件。关联目录后，在制作项目中选择对应画布。"
      />
      <Integration
        name="Concat"
        kind="concat"
        Icon={Layers}
        description="工程目录应含 project.concat 和 concat.json。在制作项目中绑定一次即可自动回传成片。"
      />
      <section className="integration">
        <header>
          <Terminal size={18} />
          <strong>Codex</strong>
          <span className={s.options.codex ? 'enabled' : ''}>
            {s.options.codex ? '已启用' : '未启用'}
          </span>
        </header>
        <p>
          启用本机接续队列和「复制接续说明」。由你粘贴至本机 Codex
          会话，不会自动发送内容或产生费用。
        </p>
        <button
          type="button"
          className="soft"
          disabled={busy}
          onClick={() => save('settings', { options: { codex: !s.options.codex } })}
        >
          {s.options.codex ? '停用 Codex' : '启用 Codex'}
        </button>
      </section>
      <details className="integration">
        <summary>本地工具与模型</summary>
        <RuntimeTools />
      </details>
      <details className="integration">
        <summary>本机服务设置</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save('settings', { options: { port: Number(e.currentTarget.elements.port.value) } })
          }}
        >
          <Field
            label="OpenTV 画布端口"
            name="port"
            type="number"
            value={s.options.port}
            min={1024}
            max={65535}
            required
          />
          <button disabled={busy}>保存端口</button>
        </form>
      </details>
      <SaveStatus message={message} />
    </div>
  )
}
const split = (text) =>
  text
    .split(/[\n，,、]+/)
    .map((x) => x.trim())
    .filter(Boolean)
export function Preferences() {
  const { s } = useApp(),
    { save, busy, message } = useSave(),
    o = s.options
  const flag = (key, label) => (
    <label className="setting-flag">
      <input type="checkbox" name={key} defaultChecked={o[key]} />
      {label}
    </label>
  )
  const number = (key, label, max, min = 0) => (
    <Field type="number" min={min} max={max} value={o[key]} label={label} name={key} required />
  )
  async function submit(e) {
    e.preventDefault()
    const data = new FormData(e.currentTarget),
      options = {}
    for (const [k, v] of Object.entries(o)) {
      if (['codex', 'port'].includes(k)) continue
      const raw = String(data.get(k) ?? '').trim()
      options[k] =
        typeof v === 'boolean'
          ? data.has(k)
          : typeof v === 'number'
            ? Number(raw)
            : Array.isArray(v)
              ? split(raw)
              : raw
    }
    options.windows = options.windows.map((x) => x.replace(/h?$/i, 'h'))
    await save('settings', { options })
  }
  return (
    <form onSubmit={submit} className="account-rules">
      <h3>选题与复盘</h3>
      <Field label="栏目（逗号分隔）" name="kinds" value={o.kinds.join('，')} required />
      <Field label="热点 RSS（公开 HTTPS 地址，留空关闭）" name="feed" value={o.feed} type="url" />
      <div className="pair">
        <Field
          label="单期默认预算"
          type="number"
          step=".01"
          name="budget"
          required
          min={0}
          value={o.budget}
        />
        <Field
          label="记账币种"
          name="currency"
          options={Object.keys(currencies)}
          value={o.currency}
        />
      </div>
      <Field
        label="观察窗口（小时，逗号分隔）"
        name="windows"
        value={o.windows.map((v) => v.slice(0, -1)).join('，')}
        required
      />
      <h3>视频与字幕</h3>
      <div className="pair">
        <Field label="默认画幅" name="ratio" options={ratios} value={o.ratio} />
        <Field label="识别语言" name="language" options={languages} value={o.language} />
      </div>
      <div className="pair">
        {number('size', '字幕字号比例（%）', 135, 60)}
        <Field label="字幕高亮色" name="color" type="color" value={o.color} />
      </div>
      <Field label="识别提示词（逗号分隔）" name="vocabulary" value={o.vocabulary.join('，')} />
      <details>
        <summary>口播与画面检查</summary>
        <p className="helper">设为 0 可关闭对应提醒。</p>
        <div className="pair">
          {number('titleLimit', '标题字数上限', 200)}
          {number('lineLimit', '单行字幕字数上限', 100)}
          {number('tagCount', '建议话题数', 50)}
          {number('stillWarn', '静止占比提醒（%）', 100)}
          {number('stillHigh', '重点复查（%）', 100)}
        </div>
        <Field label="提醒用语（逗号分隔）" name="watchWords" value={o.watchWords.join('，')} />
      </details>
      <details>
        <summary>专用处理工具</summary>
        <p className="helper">
          仅适合匹配的固定机位素材。增强需另备权重，修复需要本账号母图。普通视频可始终使用通用处理。
        </p>
        <Field
          name="plateAsset"
          label="固定机位母图"
          value={o.plateAsset}
          options={[
            ['', s.runtime.plate ? '使用账号默认母图' : '未指定（可先在素材库导入 PNG）'],
            ...s.assets
              .filter((x) => x.type === 'image' && x.format?.toLowerCase() === 'png')
              .map((x) => [x.id, x.title]),
          ]}
        />
        {flag('enhancement', '480P 固定机位增强')}
        {flag('repair', '海螺 H3 母图修复')}
        {flag('studioWords', '使用内置数字人工作室校词模板')}
      </details>
      <footer>
        <SaveStatus message={message} />
        <button className="primary" disabled={busy}>
          保存创作规则
        </button>
      </footer>
    </form>
  )
}
