import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { Settings2 } from 'lucide-react'
import { useTask } from './task'
import { api } from './scope'
import { Action, Alert, Field, Hint, Modal, useApp } from './ui'
import { RuntimeTools } from './runtime'
import { catalogUrl, modelLabel, providers, target } from '../../modules/topics/models.mjs'

const protocols = [
  ['chat', 'Chat Completions · JSON 模式'],
  ['responses', 'Responses · 结构化输出'],
  ['plain', 'Chat Completions · 提示词约束 JSON'],
]
const options = Object.entries(providers).map(([id, p]) => [id, p.label])

export function ModelSettings({ ai, change, disabled, agent = false }) {
  const { s } = useApp()
  const [open, show] = useState(false)
  const [purpose, select] = useState(agent ? 'agent' : 'knowledge')
  const label = modelLabel(ai)
  return <>
    <Action icon={Settings2} aria-label="模型设置" title={'模型设置 · ' + label}
      disabled={disabled} link={agent} onClick={() => show(true)}>
      {agent && <span>{label} ·</span>}模型设置
    </Action>
    {open && createPortal(
      <Options key={purpose} {...{ change, agent, purpose, select }}
        ai={purpose === 'planner' ? s.plannerModel : ai} close={() => show(false)} />, document.body,
    )}
  </>
}

function Options({ ai, change, agent, close, purpose, select }) {
  const { s, notify } = useApp()
  const id = useId()
  const { busy, error, fail, task } = useTask()
  const [result, report] = useState('')
  const [models, list] = useState([])
  const [values, set] = useState(ai.follow ? { ...ai, slot: 'follow' } : ai)
  const { slot = values.provider, name = '', provider, protocol, model, effort, baseUrl, credential = '' } = values
  const follow = slot === 'follow'
  const named = slot !== provider && !follow
  const services = [
    ...(purpose === 'planner' ? [['follow', '跟随写稿模型']] : []), ...options,
    ...Object.values(ai.profiles || {}).filter((p) => p.name).map((p) => [p.slot, modelLabel(p)]),
    ...(slot === 'new' ? [['new', '新渠道 · ' + providers[provider].label]] : []),
  ]
  const local = provider === 'local'
  const preset = providers[provider]
  const saved = ai.profiles?.[slot]
  let dest, invalid
  try { dest = target(values) } catch (err) { invalid = err.message }
  const known = saved?.hasKey && saved.endpoint === dest?.endpoint && saved.protocol === protocol
  const missing = dest?.requiresKey && !known && !credential.trim()
  function update(next) {
    report('')
    fail('')
    if ('credential' in next || 'baseUrl' in next || 'protocol' in next) list([])
    set({ ...values, ...next })
  }
  function choose(slot) {
    const provider = slot === 'follow' ? 'local' : slot
    const preset = providers[provider]
    const selected = ai.profiles?.[slot] || {
      slot, name: '', provider, model: preset.models[0] || '', effort: 'default',
      protocol: preset.protocol, baseUrl: preset.baseUrl,
    }
    update({ ...selected, credential: '' })
  }
  function submit(type) {
    const discovery = type === 'list'
    const testing = type === 'test'
    const forget = type === 'forget'
    if (invalid) return fail(invalid)
    if (named && !name.trim()) return fail('请填写渠道名称。')
    if (discovery && !window.confirm('向 ' + catalogUrl(values) + '\n请求模型列表？仅按需发送此渠道的密钥，不发送创作内容。')) return
    if (testing && (missing || !model.trim())) return fail('请先填写模型 ID 和所需的 API 密钥。')
    if (testing && !window.confirm('向 ' + dest.endpoint + '\n发送一条固定的 JSON 测试指令？\n模型 ' +
      model + '，可能计费。不发送账号资料、作品或素材。')) return
    report('')
    task(type, async (signal) => {
      const fields = forget ? { provider: ai.provider, protocol: ai.protocol, model: ai.model, effort: ai.effort,
        baseUrl: ai.baseUrl, forget: true } : { provider, protocol, model: model.trim(), effort,
        baseUrl: baseUrl.trim(), credential: credential.trim() }
      const response = await api(agent ? 'agent/model' : 'knowledge', {
        ...fields, purpose, slot, name: name.trim(), type: testing || discovery ? type : 'configure',
        confirmed: testing || discovery, revision: ai.revision,
      }, signal)
      if (signal.aborted) return
      if (discovery) {
        list(response.models)
        return report('已读取 ' + response.models.length + ' 个模型。选中后保存生效。')
      }
      if (testing) return report(purpose === 'planner' ? '连接成功，已验证规划接口。保存后生效。' : '连接成功，模型已返回有效 JSON。保存后生效。')
      await change(response)
      notify(forget ? '已清除当前服务的密钥' : response.follow ? '规划将跟随写稿模型' : '已切换到 ' + providers[response.provider].label)
      close()
    })
  }
  return (
    <Modal title={agent ? '创作 Agent 模型设置' : '蒸馏模型设置'} close={close}
      onSubmit={(ev) => { ev.preventDefault(); ev.stopPropagation(); submit('save') }}>
      <Hint>{s.account.name} · 仅影响本账号的下一次请求。</Hint>
      {agent && <Field label="模型用途" options={[['agent', '写稿与讨论'], ['planner', '自主规划']]}
        value={purpose} disabled={!!busy} onValue={select} />}
      <Field label="模型服务" options={services} value={slot} disabled={!!busy} onValue={choose} />
      {named && <Field label="渠道名称" value={name} required maxLength={32} disabled={!!busy}
        placeholder="例如，备用写稿服务" onValue={(name) => update({ name })} />}
      {follow ? <Hint>规划使用当前写稿模型 · {modelLabel(s.agentModel)}。API 调用逐次确认。</Hint> : local
        ? <>
            <Hint>本机处理，不调用 API。{s.runtime.distill ? '本地模型已就绪。' : '未安装时仍可按原稿剪辑。'}</Hint>
            {!s.runtime.distill && <RuntimeTools part="distill" />}
          </>
        : <>
            {slot !== 'new' && <Action link disabled={!!busy}
              onClick={() => update({ slot: 'new', name: '', credential: '' })}>另存为新渠道</Action>}
            {provider === 'custom' && <>
              <Field label="接口协议" options={protocols} value={protocol} disabled={!!busy}
                onValue={(protocol) => update({ protocol, credential: '', effort: 'default' })} />
              <Field label="API 地址" type="url" required maxLength={512} autoComplete="off"
                value={baseUrl} disabled={!!busy} placeholder="https://example.com/v1"
                onValue={(baseUrl) => update({ baseUrl, credential: '' })} />
              <Hint>支持基础地址或完整接口路径。本机可用 http://127.0.0.1:11434/v1。改地址后请重填密钥。</Hint>
            </>}
            {purpose === 'planner' && <Hint>{protocol === 'plain' ? '规划会使用 JSON 指令。' : '自主规划需要模型支持工具调用。'}</Hint>}
            <Field label="模型 ID" name="model" value={model} onValue={(model) => update({ model })}
              list={id} required disabled={!!busy} maxLength={160} placeholder="输入服务商提供的模型名称" />
            <datalist id={id}>{preset.models.map((name) => <option value={name} key={name} />)}</datalist>
            {protocol === 'responses' && (
              <Field name="effort" label="推理强度" value={effort} onValue={(effort) => update({ effort })}
                disabled={!!busy} options={ai.efforts.map((e) => [e, e === 'default' ? '使用模型默认值' : e])} />
            )}
            <Field name="credential" label="API 密钥" type="password" autoComplete="off" maxLength={512}
              required={!!dest?.requiresKey && !known}
              value={credential} disabled={!!busy} onValue={(credential) => update({ credential })}
              placeholder={known ? '已配置，留空保留' : dest?.requiresKey === false ? '本机接口可留空' : '本次服务有效，重启后需重填'} />
            <Action link disabled={!!busy || !!missing || !dest || (named && !name.trim())} onClick={() => submit('list')}>
              {busy === 'list' ? '正在读取…' : '获取模型列表'}
            </Action>
            {!!models.length && <Field label="可用模型" options={[['', '选择模型，或在上方手填 ID'], ...models.map((m) => [m, m])]}
              value={models.includes(model) ? model : ''} onValue={(model) => update({ model })} disabled={!!busy} />}
            {dest && <Hint>请求地址 · {dest.endpoint}</Hint>}
            <Hint>密钥仅在本机服务内存中保留。保存不发请求，测试和生成均需确认，可能计费。</Hint>
          </>}
      {result && <p role="status">{result}</p>}
      <Alert>{error}</Alert>
      <footer>
        {known && slot === ai.slot &&
          <Action disabled={!!busy} onClick={() => submit('forget')}>清除密钥</Action>}
        {!local && <Action disabled={!!busy} onClick={() => submit('test')}>
          {busy === 'test' ? '测试中…' : '测试连接'}
        </Action>}
        <button type="submit" className="primary" disabled={!!busy || !!missing}>保存模型设置</button>
      </footer>
    </Modal>
  )
}
