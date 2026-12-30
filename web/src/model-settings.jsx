import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { Settings2 } from 'lucide-react'
import { useTask } from './task'
import { api } from './scope'
import { Action, Alert, Field, Hint, Modal, useApp } from './ui'
import { RuntimeTools } from './runtime'
import { modelLabel, providers, target } from '../../modules/topics/models.mjs'

const protocols = [
  ['chat', 'Chat Completions · JSON 模式'],
  ['responses', 'Responses · 结构化输出'],
  ['plain', 'Chat Completions · 提示词约束 JSON'],
]
const options = Object.entries(providers).map(([id, p]) => [id, p.label])

export function ModelSettings({ ai, change, disabled, agent = false }) {
  const [open, show] = useState(false)
  const label = modelLabel(ai)
  return <>
    <Action icon={Settings2} aria-label="模型设置" title={'模型设置 · ' + label}
      disabled={disabled} link={agent} onClick={() => show(true)}>
      {agent && <span>{label} ·</span>}模型设置
    </Action>
    {open && createPortal(
      <Options {...{ ai, change, agent }} close={() => show(false)} />, document.body,
    )}
  </>
}

function Options({ ai, change, agent, close }) {
  const { s, notify } = useApp()
  const id = useId()
  const { busy, error, fail, task } = useTask()
  const [result, report] = useState('')
  const [values, set] = useState(ai)
  const { provider, protocol, model, effort, baseUrl, credential = '' } = values
  const local = provider === 'local'
  const preset = providers[provider]
  const saved = ai.profiles?.[provider]
  let dest, invalid
  try { dest = target(values) } catch (err) { invalid = err.message }
  const known = saved?.hasKey && saved.endpoint === dest?.endpoint && saved.protocol === protocol
  const missing = dest?.requiresKey && !known && !credential.trim()
  function update(next) {
    report('')
    fail('')
    set({ ...values, ...next })
  }
  function choose(provider) {
    const preset = providers[provider]
    const selected = ai.profiles?.[provider] || {
      provider, model: preset.models[0] || '', effort: 'default',
      protocol: preset.protocol, baseUrl: preset.baseUrl,
    }
    update({ ...selected, credential: '' })
  }
  function submit(type) {
    const testing = type === 'test'
    const forget = type === 'forget'
    if (invalid) return fail(invalid)
    if (testing && (missing || !model.trim())) return fail('请先填写模型 ID 和所需的 API 密钥。')
    if (testing && !window.confirm('向 ' + dest.endpoint + '\n发送一条固定的 JSON 测试指令？\n模型 ' +
      model + '，可能计费。不发送账号资料、作品或素材。')) return
    report('')
    task(type, async (signal) => {
      const fields = forget ? { provider: ai.provider, protocol: ai.protocol, model: ai.model, effort: ai.effort,
        baseUrl: ai.baseUrl, forget: true } : { provider, protocol, model: model.trim(), effort,
        baseUrl: baseUrl.trim(), credential: credential.trim() }
      const response = await api(agent ? 'agent/model' : 'knowledge', {
        ...fields, type: testing ? 'test' : 'configure', confirmed: testing, revision: ai.revision,
      }, signal)
      if (signal.aborted) return
      if (testing) return report('连接成功，模型已返回有效 JSON。保存后生效。')
      await change(response)
      notify(forget ? '已清除当前服务的密钥' : '已切换到 ' + providers[response.provider].label)
      close()
    })
  }
  return (
    <Modal title={agent ? '创作 Agent 模型设置' : '蒸馏模型设置'} close={close}
      onSubmit={(ev) => { ev.preventDefault(); ev.stopPropagation(); submit('save') }}>
      <Hint>{s.account.name} · 仅用于{agent ? '创作对话和写稿' : '知识库蒸馏'}。切换后从下一次请求生效。</Hint>
      <Field label="模型服务" options={options} value={provider} disabled={!!busy} onValue={choose} />
      {local
        ? <>
            <Hint>本机处理，不调用 API。{s.runtime.distill ? '本地模型已就绪。' : '未安装时仍可按原稿剪辑。'}</Hint>
            {!s.runtime.distill && <RuntimeTools part="distill" />}
          </>
        : <>
            {provider === 'custom' && <>
              <Field label="接口协议" options={protocols} value={protocol} disabled={!!busy}
                onValue={(protocol) => update({ protocol, credential: '', effort: 'default' })} />
              <Field label="API 地址" type="url" required maxLength={512} autoComplete="off"
                value={baseUrl} disabled={!!busy} placeholder="https://example.com/v1"
                onValue={(baseUrl) => update({ baseUrl, credential: '' })} />
              <Hint>支持基础地址或完整接口路径。本机可用 http://127.0.0.1:11434/v1。改地址后请重填密钥。</Hint>
            </>}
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
            {dest && <Hint>请求地址 · {dest.endpoint}</Hint>}
            <Hint>密钥仅在本机服务内存中保留。保存不发请求，测试和生成均需确认，可能计费。</Hint>
          </>}
      {result && <p role="status">{result}</p>}
      <Alert>{error}</Alert>
      <footer>
        {known && provider === ai.provider &&
          <Action disabled={!!busy} onClick={() => submit('forget')}>清除密钥</Action>}
        {!local && <Action disabled={!!busy} onClick={() => submit('test')}>
          {busy === 'test' ? '测试中…' : '测试连接'}
        </Action>}
        <button type="submit" className="primary" disabled={!!busy || !!missing}>保存模型设置</button>
      </footer>
    </Modal>
  )
}
