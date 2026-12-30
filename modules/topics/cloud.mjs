import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { check, fail } from '../input.mjs'
import { publicLookup } from './feed.mjs'
import { target } from './models.mjs'

// Resolve the address on the actual socket. Never follow redirects with a bearer credential.
function transport(url, init) {
  const address = new URL(url)
  const local = ['127.0.0.1', 'localhost'].includes(address.hostname)
  const send = address.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = send(address, {
      method: 'POST', agent: false, family: 4, signal: init.signal,
      lookup: local ? (_, __, done) => done(null, '127.0.0.1', 4) : publicLookup,
      headers: Object.fromEntries(init.headers),
    }, (res) => {
      const status = res.statusCode
      if (status !== 200) {
        res.destroy()
        resolve({ ok: false, status })
        return
      }
      let length = 0
      const data = []
      res.on('data', (chunk) => {
        length += chunk.length
        if (length > 2 * 1024 * 1024) res.destroy(Error('response size'))
        else data.push(chunk)
      })
      res.once('error', reject)
      res.once('end', () => resolve({ ok: true, status, json: () => JSON.parse(Buffer.concat(data).toString()) }))
    })
    req.once('error', reject)
    req.end(init.body)
  })
}

function payload({ provider, protocol, model, effort, instructions, input, outputSchema, name }) {
  if (protocol === 'responses') return {
    model, instructions, input, store: false,
    ...(effort && effort !== 'default' ? { reasoning: { effort } } : {}),
    text: { format: { type: 'json_schema', name, strict: true, schema: outputSchema } },
  }
  const format = '\n只输出符合下列 JSON Schema 的 JSON 对象，不包含 Markdown 或解释。\n' + JSON.stringify(outputSchema)
  return {
    model,
    messages: [{ role: 'system', content: instructions + format }, { role: 'user', content: input }],
    ...(protocol === 'plain' ? {} : { response_format: { type: 'json_object' } }),
    ...(provider === 'deepseek' ? { thinking: { type: 'disabled' } } : {}),
    ...(provider === 'qwen' ? { enable_thinking: false } : {}),
    stream: false,
  }
}

const errors = {
  400: '模型或接口参数不兼容，请核对模型 ID、协议和推理强度。',
  401: 'API 密钥无效，请重新设置。',
  403: '当前密钥没有访问该模型的权限。',
  404: '未找到接口或模型，请检查 API 地址和模型 ID。',
  429: '请求过于频繁或额度不足，请稍后再试。',
}
const usageCount = (n) => Number.isSafeInteger(n) && n >= 0 ? n : undefined

export async function completion({ key, signal, transport: send = transport, ...opts }) {
  const { endpoint, requiresKey } = target(opts)
  check(endpoint && (!requiresKey || key), '请先在模型设置中填写 API 密钥。')
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (key) headers.set('Authorization', 'Bearer ' + key)
  let response
  try {
    response = await send(endpoint, {
      method: 'POST', redirect: 'error', headers, signal, body: JSON.stringify(payload(opts)),
    })
  } catch {
    fail('模型连接失败，请核对地址和网络。请求如已发出仍可能计费。', 502)
  }
  check(response.ok, errors[response.status] || '模型服务未完成请求，请核对 API 地址和服务状态。', 502)
  let data
  try {
    data = await response.json()
  } catch { fail('模型未返回有效 JSON，请检查接口协议。', 502) }
  let text, input, output
  if (opts.protocol === 'responses') {
    check(data?.status === 'completed' && Array.isArray(data.output), '模型未完成本次生成。', 502)
    text = data.output.flatMap((item) => item?.content || []).find((part) => part?.type === 'output_text')?.text
    input = data.usage?.input_tokens
    output = data.usage?.output_tokens
  } else {
    const choice = data?.choices?.[0]
    check(choice && (!choice.finish_reason || choice.finish_reason === 'stop'), '模型输出被截断或未完成。', 502)
    text = choice.message?.content
    input = data.usage?.prompt_tokens
    output = data.usage?.completion_tokens
  }
  check(typeof text === 'string' && text.trim() && !(key && text.includes(key)), '模型未返回可用内容。', 502)
  text = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  try {
    const result = JSON.parse(text)
    if (!result || Array.isArray(result) || typeof result !== 'object' || (key && JSON.stringify(result).includes(key)))
      throw Error()
  } catch { fail('模型没有返回预期 JSON，请更换模型或接口协议。', 502) }
  return { text, usage: { input: usageCount(input), output: usageCount(output) } }
}
