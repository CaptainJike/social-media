import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Sparkles, Settings2 } from 'lucide-react'
import { scope } from './scope'
import { Field, Modal, useApp, Empty } from './ui'
import { RuntimeTools } from './runtime'

export async function request(body, signal, suffix = '') {
  const r = await fetch(scope + '/api/knowledge' + suffix, {
    signal,
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const value = await r.json()
  if (!r.ok) throw Error(value.error || '知识库读取失败')
  return value
}

export function ModelSettings({ ai, change, disabled }) {
  const [open, show] = useState(false)
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const [provider, select] = useState(ai.provider)
  const close = () => show(false)
  async function update(values) {
    if (busy) return
    lock(true)
    fail('')
    try {
      change(
        await request({
          type: 'configure',
          revision: ai.revision,
          provider,
          model: ai.model,
          effort: ai.effort,
          ...values,
        }),
      )
      close()
    } catch (e) {
      fail(e.message)
    } finally {
      lock(false)
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          select(ai.provider)
          fail('')
          show(true)
        }}
      >
        <Settings2 />
        模型设置
      </button>
      {open &&
        createPortal(
          <Modal title="蒸馏模型设置" close={close}>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                e.stopPropagation()
                const values = Object.fromEntries(new FormData(e.currentTarget))
                update(values)
              }}
            >
              <Field
                label="当前账号的分析方式"
                controlled
                value={provider}
                onChange={(e) => select(e.target.value)}
                options={[
                  ['openai', 'OpenAI API'],
                  ['local', '本机离线 · ' + ai.localModel],
                ]}
              />
              {provider === 'openai' ? (
                <>
                  <Field name="model" label="模型 ID" value={ai.model} required maxLength={160} />
                  <Field
                    name="effort"
                    label="推理强度"
                    value={ai.effort}
                    options={ai.efforts.map((e) => [e, e === 'default' ? '使用模型默认值' : e])}
                  />
                  <Field
                    name="credential"
                    label="OpenAI API 密钥"
                    type="password"
                    autoComplete="off"
                    placeholder={ai.hasKey ? '已配置，留空保留' : '仅当前账号本次服务有效'}
                  />
                  <p className="helper">
                    密钥仅保留在本机服务内存，重启后需重填。每次确认后向 api.openai.com
                    发送所选样本，按 API 用量计费。若模型不支持推理强度，请选默认值。
                  </p>
                </>
              ) : (
                <RuntimeTools parts={['distill']} />
              )}
              {error && (
                <p role="alert" className="warn">
                  {error}
                </p>
              )}
              <footer>
                {ai.hasKey && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => update({ forget: true, provider: ai.provider })}
                  >
                    清除密钥
                  </button>
                )}
                <button type="submit" className="primary" disabled={busy}>
                  保存模型设置
                </button>
              </footer>
            </form>
          </Modal>,
          document.body,
        )}
    </>
  )
}

export function Analyze({ ai, change, selected, kind, valid, busy, lock, done }) {
  const { s } = useApp()
  const current = useRef()
  const [error, fail] = useState('')
  useEffect(() => () => current.current?.abort(), [])
  const cloud = ai.provider === 'openai'
  const model = cloud ? ai.model + ' · ' + ai.effort : ai.localModel
  const ready = cloud ? ai.hasKey : s.runtime.distill
  async function run() {
    if (current.current || !valid || !ready) return
    if (
      cloud &&
      !window.confirm(
        '确认调用 OpenAI API 进行' +
          kind +
          '？\n' +
          model +
          '\n将发送以下 ' +
          selected.length +
          ' 条样本的标题、完整校对口播与时间码。新分析按 API 用量计费，已有相同分析则直接打开。\n\n' +
          selected.map((n, i) => i + 1 + ' · ' + n.title).join('\n'),
      )
    )
      return
    const ctrl = new AbortController()
    current.current = ctrl
    lock(true)
    fail('')
    try {
      const result = await request(
        {
          type: 'distill',
          kind,
          revision: ai.revision,
          allowCloud: cloud,
          sources: selected.map((n) => n.key),
          versions: selected.map((n) => n.sample.version),
        },
        ctrl.signal,
      )
      if (!ctrl.signal.aborted) done(result)
    } catch (e) {
      fail(ctrl.signal.aborted ? '已停止等待，云端请求如已发出仍可能计费。' : e.message)
    } finally {
      current.current = null
      lock(false)
    }
  }
  return (
    <section className="ai-lab">
      <strong>
        <Sparkles /> AI 深度分析
      </strong>
      <small>
        {cloud ? 'OpenAI · ' : '本机 · '}
        {model}
      </small>
      <small>
        {cloud
          ? '确认后发送所选标题、完整校对口播和时间码。'
          : '仅在本机分析口播，长样本会分段节选。'}
        分析单独存为知识卡，保留下方手写草稿。
      </small>
      {!ready && (
        <small className="warn">
          {cloud ? '请在模型设置中填写当前账号的 API 密钥。' : '请在模型设置中下载本地模型。'}
        </small>
      )}
      <div className="actions">
        {busy ? (
          <button type="button" onClick={() => current.current?.abort()}>
            取消分析
          </button>
        ) : (
          <button className="primary" type="button" disabled={!valid || !ready} onClick={run}>
            分析并存入知识库
          </button>
        )}
        <ModelSettings {...{ ai, change, disabled: busy }} />
      </div>
      {busy && (
        <small role="status">
          正在分析 {selected.length} 条口播，提炼人设、爆款假设与脚本模板…
        </small>
      )}
      {error && (
        <small role="alert" className="warn">
          {error}
        </small>
      )}
    </section>
  )
}

function scriptOf(a) {
  return [a.opening, a.turn, a.proof, a.ending].join('\n')
}
export function Report({ analysis: a }) {
  return (
    <section className="ai-lab">
      <strong>
        <Sparkles /> AI 深度分析 · {a.samples.length} 条样本
      </strong>
      <small>
        {a.model} · {a.effort} · {a.sampled ? '节选口播' : '完整口播'} ·{' '}
        {new Date(a.created).toLocaleDateString()}
      </small>
      {a.usage?.input != null && (
        <small>
          输入 {a.usage.input} · 输出 {a.usage.output} tokens
        </small>
      )}
      {a.stale && <small className="warn">口播已变化，当前为历史分析。</small>}
      {[
        ['博主人设', a.persona],
        ['受众与痛点', a.audience],
        ['创作风格', a.style],
        ['结构与口播依据', a.structure],
        ['爆款逻辑 · 待验证', a.logic],
        ['验证方法', a.verify],
        ['选题与开场', a.topic + '\n' + a.hook],
        ['脚本模板', scriptOf(a)],
      ].map(([label, value], i) => (
        <details key={label} open={i === 0}>
          <summary>{label}</summary>
          <p>{value}</p>
        </details>
      ))}
      {a.citations?.length > 0 && (
        <details>
          <summary>核对口播原句 · {a.citations.length} 处</summary>
          {a.citations.map((c, i) => (
            <blockquote key={i}>
              <small>
                样本 {c.sample} · 第 {c.segment} 段 · {c.start}–{c.end} 秒
              </small>
              <p>{c.text}</p>
              <small>{c.finding}</small>
            </blockquote>
          ))}
        </details>
      )}
      <small>仅根据口播推测，未核验真实流量。样本编号按来源顺序排列。</small>
    </section>
  )
}

export function topicFrom(card) {
  const a = card.analysis
  return {
    title: a.topic,
    hook: a.hook,
    audience: a.audience,
    source: card.kind + ' · ' + card.title,
    evidence: ('待验证的创作假设 · ' + a.logic + '\n验证方法 · ' + a.verify).slice(0, 1500),
    knowledge: card.key,
  }
}

function ScriptTemplate({ analysis, script, apply }) {
  const [values, fill] = useState({})
  const body = [analysis.turn, analysis.proof, analysis.ending].join('\n')
  const raw = scriptOf(analysis)
  const pattern = /【([^【】\n]{1,80})】/g
  const slots = [...new Set([...raw.matchAll(pattern)].map((m) => m[1]))]
  function render(text) {
    return text.replace(
      pattern,
      (match, k) => (Object.hasOwn(values, k) && values[k].trim()) || match,
    )
  }
  const template = render(raw)
  const next = [script, template].filter(Boolean).join('\n')
  const continuation = render(body)
  return (
    <>
      <details>
        <summary>填写模板变量 · {slots.length} 项</summary>
        {slots.map((k) => (
          <Field
            key={k}
            label={'【' + k + '】'}
            maxLength={240}
            controlled
            value={Object.hasOwn(values, k) ? values[k] : ''}
            onChange={(e) => fill({ ...values, [k]: e.target.value })}
          />
        ))}
      </details>
      <p>{template}</p>
      <small>
        追加到正文末尾。拆镜前请替换剩余【变量】并核实内容。
        {next.length > 6000 ? '完整模板合并后超过 6000 字。' : ''}
      </small>
      <div className="actions">
        <button
          type="button"
          disabled={script.includes(template) || next.length > 6000}
          onClick={() => apply(next)}
        >
          追加脚本模板
        </button>
        {script.trim() && (
          <button
            type="button"
            disabled={
              script.includes(continuation) || script.length + 1 + continuation.length > 6000
            }
            onClick={() => apply(script + '\n' + continuation)}
          >
            只追加后三段
          </button>
        )}
      </div>
    </>
  )
}

export function TemplatePicker({ topic, script, apply }) {
  const [data, set] = useState(null)
  const [key, pick] = useState('')
  const [error, fail] = useState('')
  const [open, toggle] = useState(false)
  const [tick, retry] = useState(0)
  useEffect(() => {
    if (!open) return
    const ctrl = new AbortController()
    fail('')
    request(null, ctrl.signal, '/templates')
      .then((result) => {
        set(result)
        pick(result.origins[topic] || '')
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) fail(e.message)
      })
    return () => ctrl.abort()
  }, [open, tick, topic])
  const card = data?.cards.find((n) => n.key === key) || data?.cards[0]
  const a = card?.analysis
  const board = script !== undefined
  return (
    <details className="ai-picker" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>{board ? '调用知识库脚本模板' : '从知识库调用蒸馏选题'}</summary>
      {open && (
        <div className="ai-lab">
          {error ? (
            <Empty text={error}>
              <button type="button" onClick={() => retry(tick + 1)}>
                重试
              </button>
            </Empty>
          ) : !data ? (
            <small>正在读取…</small>
          ) : !card ? (
            <small>当前账号还没有 AI 分析卡。可在知识库选取口播进行蒸馏。</small>
          ) : (
            <>
              <Field
                label="选择蒸馏卡"
                options={data.cards.map((n) => [
                  n.key,
                  n.kind + ' · ' + n.title + ' · ' + n.analysis.model,
                ])}
                controlled
                value={card.key}
                onChange={(e) => pick(e.target.value)}
              />
              {a.stale && <small className="warn">样本已校对或移走，当前为历史分析。</small>}
              <small>{a.persona}</small>
              <small>{a.style}</small>
              {board ? (
                <ScriptTemplate key={card.key} analysis={a} script={script} apply={apply} />
              ) : (
                <>
                  <p>{a.topic + '\n' + a.hook}</p>
                  <button type="button" onClick={() => apply(topicFrom(card))}>
                    填入选题并关联
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </details>
  )
}
