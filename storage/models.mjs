import { check, fail } from '../modules/input.mjs'
import { providers, target } from '../modules/topics/models.mjs'
import { completion } from '../modules/topics/cloud.mjs'
import { manifest } from '../tools/runtime.mjs'
import { transaction } from './database.mjs'

const efforts = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const localModel = manifest.distill.name

function normalize(values) {
  const { provider } = values
  check(typeof provider === 'string' && Object.hasOwn(providers, provider), '请选择已支持的模型服务。')
  const preset = providers[provider]
  const custom = provider === 'custom'
  const protocol = custom ? values.protocol ?? 'chat' : preset.protocol
  if (custom) check(['responses', 'chat', 'plain'].includes(protocol), '请选择自定义接口协议。')
  const model = provider === 'local' ? localModel : values.model
  if (provider !== 'local')
    check(typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,159}$/.test(model), '请核对模型 ID。')
  const effort = protocol === 'responses' ? values.effort ?? 'default' : 'default'
  check(efforts.includes(effort), '请核对推理强度。')
  const baseUrl = custom ? values.baseUrl : preset.baseUrl
  const profile = { provider, model, effort, protocol, baseUrl }
  try { return { ...profile, ...target(profile) } }
  catch (error) { fail(error.message) }
}

// This closure is owned by a single account and purpose. Never put a secret in a snapshot.
export function models(db, purpose, transport) {
  const keys = new Map()
  let testing = false
  const identity = (item) => JSON.stringify([item.protocol, item.endpoint])
  function keyFor(item) {
    const saved = keys.get(item.provider)
    return saved?.binding === identity(item) ? saved.key : ''
  }
  function config() {
    const rows = db.all(
      'SELECT provider,model,effort,protocol,base_url AS baseUrl,revision FROM model_profiles WHERE purpose=? ORDER BY revision DESC',
      purpose,
    )
    const profiles = Object.fromEntries(rows.map((row) => {
      const profile = normalize(row)
      return [row.provider, { ...profile, hasKey: !!keyFor(profile) }]
    }))
    const provider = rows[0]?.provider || (purpose === 'agent' ? 'local' : 'openai')
    const selected = profiles[provider] || normalize({ provider, model: providers[provider].models[0] })
    return { hasKey: false, ...selected, profiles, localModel, efforts, revision: rows[0]?.revision || 0 }
  }
  function current(revision) {
    const state = config()
    check(revision === state.revision, '模型设置已变化，请刷新页面后重新确认。', 409)
    return state
  }
  function prepare(action) {
    const profile = normalize(action)
    const credential = action.credential ?? ''
    check(credential === '' || (typeof credential === 'string' && /^[!-~]{8,512}$/.test(credential)), 'API 密钥需为 8 至 512 个可见英文字符，不能有空格。')
    check(!credential || (profile.provider !== 'local' && !profile.endpoint.includes(credential) && profile.model !== credential),
      '请只在密钥栏填写凭据。')
    const key = action.forget === true ? '' : credential || keyFor(profile)
    return { profile, key }
  }
  function configure(action) {
    const { profile, key } = prepare(action)
    const { provider, model, effort, protocol, baseUrl } = profile
    transaction(db, () => {
      current(action.revision)
      db.run('INSERT OR REPLACE INTO model_profiles(purpose,provider,model,effort,protocol,base_url,revision) VALUES(?,?,?,?,?,?,?)',
        purpose, provider, model, effort, protocol, baseUrl, action.revision + 1)
    })
    if (key) keys.set(provider, { binding: identity(profile), key })
    else keys.delete(provider)
    return config()
  }
  function infer(settings) {
    const { provider, model, protocol, baseUrl, effort } = settings
    const key = keyFor(settings)
    check(!settings.requiresKey || key, '请先在模型设置里填写当前账号的 API 密钥。')
    return (args) => completion({ ...args, provider, model, protocol, baseUrl, effort, key, transport, name: purpose })
  }
  async function test(action, signal) {
    current(action.revision)
    check(action.confirmed === true, '请确认发送测试请求。', 403)
    check(!testing, '正在测试连接，请稍候。', 409)
    const { profile, key } = prepare(action)
    check(profile.provider !== 'local', '本机离线模型无需测试 API。')
    testing = true
    const deadline = AbortSignal.timeout(45000)
    try {
      const { text, usage } = await completion({
        ...profile, key, transport, name: 'connection_check', signal: AbortSignal.any([signal, deadline]),
        instructions: 'Return only the JSON object {"status":"ok"}.',
        input: 'JSON connection test',
        outputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['ok'] } },
          required: ['status'], additionalProperties: false },
      })
      check(JSON.parse(text).status === 'ok', '可以连接，但模型未按要求返回 JSON。', 502)
      current(action.revision)
      return { ok: true, usage }
    } catch (error) {
      if (deadline.aborted) fail('连接测试超时，请核对服务状态。', 504)
      throw error
    } finally { testing = false }
  }
  return { config, configure, current, infer, test }
}
