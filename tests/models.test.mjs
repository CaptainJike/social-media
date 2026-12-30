import test from 'node:test'
import assert, { deepEqual, doesNotMatch, equal, match } from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { openDatabase } from '../storage/database.mjs'
import { models } from '../storage/models.mjs'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { tempDir, listen, request, accountClient, chromePage, controls, checkLayout, oldStudio } from './helpers.mjs'

async function setup(t, analysisTransport) {
  const dir = tempDir(t, 'studio-model-')
  async function start() {
    const { origin, stop } = await listen(t, server(dir, { analysisTransport }))
    const [{ id }] = (await request(origin + '/api/accounts')).accounts
    return { origin, a: accountClient(origin, id), id, dir, stop, start }
  }
  return start()
}
const fixture = { type: 'configure', revision: 0, provider: 'deepseek', model: 'demo', credential: 'fixture-model-alpha' }
const check = { ...fixture, type: 'test', confirmed: true }
const chat = (item) => ({
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(item) } }],
  usage: { prompt_tokens: 2, completion_tokens: 4 },
})
const responses = (item) => ({
  status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(item) }] }],
  usage: { input_tokens: 2, output_tokens: 4 },
})
const ping = { status: 'ok' }
async function talk(c, modelRevision) {
  return { id: randomUUID(), mode: 'talk', prompt: '如何拍出雨滴？', revision: 0, allowCloud: true,
    workspaceRevision: (await c.read()).revision, modelRevision }
}
async function finish(c, token) {
  for (let i = 0; i < 200; i++) {
    if ((await c.post('agent/status/' + token.id)).phase !== 'writing')
      return c.post('agent/' + token.episode)
    await sleep(25)
  }
  assert.fail('模型未返回')
}

test('connection probes use the chosen protocol, require consent and never change active preferences', async (t) => {
  const calls = []
  const { a } = await setup(t, async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body, auth: init.headers.get('authorization') })
    return Response.json(body.messages ? chat(ping) : responses(ping))
  })
  const send = (opts, status) => a.post('agent/model', { ...check, ...opts }, status)
  await send({ confirmed: false }, 403)
  await send({ revision: 1 }, 409)
  await send({ credential: '' }, 400)
  await send({ provider: 'other' }, 400)
  await send({ model: '../invalid' }, 400)
  for (const [provider, url] of [
    ['openai', 'https://api.openai.com/v1/responses'],
    ['deepseek', 'https://api.deepseek.com/chat/completions'],
    ['qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'],
    ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'],
    ['custom', 'https://gateway.example.org/proxy/v1/responses'],
  ]) {
    const result = await send({ provider, baseUrl: 'https://gateway.example.org/proxy/v1/responses/',
      protocol: 'responses', effort: 'high' })
    deepEqual(result, { ok: true, usage: { input: 2, output: 4 } })
    const call = calls.at(-1)
    equal(call.url, url)
    equal(call.auth, 'Bearer ' + fixture.credential)
    const { body } = call
    equal(body.model, 'demo')
    doesNotMatch(JSON.stringify(body), /fixture-model|我的账号|account|素材/)
    if (url.endsWith('/responses')) {
      equal(body.store, false)
      equal(body.text.format.strict, true)
      equal(body.reasoning.effort, 'high')
      equal(body.input, 'JSON connection test')
    } else {
      equal(body.response_format.type, 'json_object')
      equal(body.messages[1].content, 'JSON connection test')
      if (provider === 'deepseek') equal(body.thinking.type, 'disabled')
      if (provider === 'qwen') equal(body.enable_thinking, false)
    }
  }
  equal(calls.length, 5)
  const state = (await a.read()).agentModel
  equal(state.provider, 'local')
  deepEqual(state.profiles, {})
  equal(state.revision, 0)
})

test('same request in two accounts uses independent keys, consent and saved profiles after restart', async (t) => {
  const calls = []
  const { a, id, dir, origin, start, stop } = await setup(t, async (url, init) => {
    const auth = init.headers.get('authorization')
    calls.push([url, auth, JSON.parse(init.body)])
    return Response.json(chat({ answer: auth === 'Bearer ' + fixture.credential ? '对焦水滴。' : '打开侧光。' }))
  })
  const second = (await request(origin + '/api/accounts', { name: '另一账号' }, 201)).id
  const b = accountClient(origin, second)
  const first = await a.post('agent/model', fixture)
  equal(first.hasKey, true)
  equal((await b.read()).agentModel.provider, 'local')
  equal((await a.post('knowledge')).ai.hasKey, false)
  await b.post('agent/model', { ...fixture, credential: 'fixture-model-beta' })
  await a.post('agent/model', fixture, 409)
  const input = await talk(a, 1)
  await a.post('agent', { ...input, allowCloud: false }, 403)
  await a.post('agent', { ...input, modelRevision: 0 }, 409)
  equal((await a.read()).episodes.length, 0)
  equal(calls.length, 0)
  const [one, two] = await Promise.all([a.post('agent', input), b.post('agent', input)])
  const turns = await Promise.all([finish(a, one), finish(b, two)])
  equal(turns[0].turns.at(-1).reply, '对焦水滴。')
  equal(turns[1].turns.at(-1).reply, '打开侧光。')
  for (const [, , body] of calls) {
    const context = JSON.parse(body.messages[1].content)
    equal(context.要求, input.prompt)
    assert(!('素材名称' in context || '参考' in context))
  }
  equal(calls.length, 2)
  doesNotMatch(JSON.stringify([first, turns, await a.read()]), /fixture-model/)
  const change = (opts) => a.post('agent/model', { type: 'configure', ...opts })
  const other = await change({ provider: 'gemini', revision: 1, model: 'another' })
  equal(other.hasKey, false)
  const back = await change({ provider: 'deepseek', revision: 2, model: 'different' })
  equal(back.hasKey, true)
  equal(back.profiles.gemini.model, 'another')
  const cleared = await change({ ...back, forget: true })
  equal(cleared.hasKey, false)
  equal((await b.read()).agentModel.hasKey, true)
  await stop()
  for (const account of [id, second])
    equal(readFileSync(join(dir, 'accounts', account, 'studio.sqlite')).includes('fixture-model'), false)
  const next = await start()
  equal((await next.a.read()).agentModel.model, 'different')
  const again = accountClient(next.origin, second)
  equal((await again.read()).agentModel.hasKey, false)
  await again.post('agent', await talk(again, 1), 400)
  equal(calls.length, 2)
  await next.stop()
  const archive = join(tempDir(t, 'model-backup-'), 'one')
  backup(dir, id, archive)
  const dest = tempDir(t, 'model-restored-')
  const restored = restore(dest, archive)
  const copy = openDatabase(join(dest, 'accounts', restored.id))
  try {
    const active = models(copy, 'agent').config()
    equal(active.model, 'different')
    equal(active.hasKey, false)
    equal(copy.get('SELECT COUNT(*) AS n FROM agent_runs').n, 1)
  } finally { copy.close() }
})

test('remote script generation requires approval on retry and preserves the chosen model in flight', async (t) => {
  const calls = []
  const gate = Promise.withResolvers()
  const { a } = await setup(t, async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body })
    if (calls.length === 1) return Response.json(chat({ shots: [] }))
    await gate.promise
    return Response.json(responses({
      title: '水滴练习', description: '记录一次拍摄',
      shots: ['调低曝光。', '靠近窗户。', '对焦水滴。', '按下快门。'].map((line) => ({ line, visual: '窗边' })),
    }))
  })
  await a.post('agent/model', fixture)
  const first = await a.post('agent', { ...await talk(a, 1), mode: 'write', scriptOnly: true })
  const failed = await finish(a, first)
  equal(failed.retryWrites, true)
  equal(failed.board.shots.length, 0)
  await a.post('agent/model', { ...fixture, provider: 'openai', model: 'script-demo', revision: 1 })
  const retry = { id: randomUUID(), episode: first.episode, retry: first.id, modelRevision: 2 }
  await a.post('agent', retry, 403)
  equal(calls.length, 1)
  const accepted = await a.post('agent', { ...retry, allowCloud: true })
  await a.post('agent/model', { type: 'configure', revision: 2, provider: 'local' })
  gate.resolve()
  const done = await finish(a, accepted)
  equal(done.turns.at(-1).phase, 'script')
  equal(done.board.shots.length, 4)
  equal(done.model.model, 'script-demo')
  equal((await a.read()).agentModel.provider, 'local')
  equal(calls[1].body.text.format.schema.properties.shots.minItems, 4)
  equal(calls.length, 2)
})

test('custom changes cannot forward saved secrets and provider errors are not exposed', async (t) => {
  const calls = []
  const { a } = await setup(t, async (url, init) => {
    calls.push([url, init.headers.get('authorization')])
    if (calls.length === 1) return new Response('private response', { status: 401 })
    return Response.json(chat({ status: fixture.credential }))
  })
  const baseUrl = 'https://example.org/v1'
  const custom = { ...check, provider: 'custom', baseUrl, protocol: 'chat' }
  for (const input of ['http://example.org', 'https://127.0.0.1/v1', 'http://localhost:11434/private',
    'https://10.1.2.3/v1', 'https://api.internal/v1', baseUrl + '?key=private', baseUrl + '#private',
    'https://abc:abc@example.org', baseUrl + '/../admin', baseUrl + '/responses', baseUrl + '/' + fixture.credential])
    await a.post('agent/model', { ...custom, baseUrl: input }, 400)
  const saved = await a.post('agent/model', { ...custom, type: 'configure' })
  equal(saved.hasKey, true)
  const probe = { ...custom, credential: '', revision: 1 }
  await a.post('agent/model', { ...probe, baseUrl: 'https://other.example.org/v1' }, 400)
  await a.post('agent/model', { ...probe, protocol: 'plain' }, 400)
  equal(calls.length, 0)
  const denied = await a.post('agent/model', probe, 502)
  match(denied.error, /密钥无效/)
  doesNotMatch(JSON.stringify(denied), /private response/)
  const reflected = await a.post('agent/model', probe, 502)
  doesNotMatch(JSON.stringify(reflected), /fixture-model/)
  equal(calls.length, 2)
  const changed = await a.post('agent/model', { ...probe, type: 'configure', baseUrl: 'https://other.example.org' })
  equal(changed.endpoint, 'https://other.example.org/v1/chat/completions')
  equal(changed.hasKey, false)
})

test('loopback sends plain Chat Completions to /v1 once and refuses redirects', async (t) => {
  const calls = []
  const api = await listen(t, createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    calls.push({ path: req.url, auth: req.headers.authorization, payload: JSON.parse(raw) })
    if (calls.length === 2) res.writeHead(307, { Location: '/elsewhere' }).end()
    else res.end(JSON.stringify(chat(ping)))
  }))
  const { a } = await setup(t)
  const probe = { ...check, provider: 'custom', baseUrl: api.origin + '/v1/chat/completions',
    protocol: 'plain', credential: '' }
  equal((await a.post('agent/model', probe)).ok, true)
  await a.post('agent/model', probe, 502)
  equal(calls.length, 2)
  equal(calls[0].auth, undefined)
  equal(calls[0].path, '/v1/chat/completions')
  equal(calls[0].payload.response_format, undefined)
  match(calls[0].payload.messages[0].content, /JSON Schema/)
})

test('upgrade keeps previous knowledge configuration without enabling API creation', (t) => {
  const dir = tempDir(t, 'model-upgrade-')
  const old = oldStudio(dir, 16)
  old.exec("INSERT INTO analysis_preferences VALUES(1,'openai','demo-previous','medium',7); PRAGMA user_version=16")
  old.close()
  const db = openDatabase(dir)
  try {
    const saved = models(db, 'knowledge').config()
    equal(saved.provider, 'openai')
    equal(saved.revision, 7)
    equal(saved.model, 'demo-previous')
    equal(saved.effort, 'medium')
    equal(saved.hasKey, false)
    equal(models(db, 'agent').config().provider, 'local')
    deepEqual(db.all('PRAGMA foreign_key_check'), [])
  } finally { db.close() }
})

test('Agent model dialog works on narrow screens, tests without saving and clears the active key', async (t) => {
  const calls = []
  const { a } = await setup(t, async (url, init) => {
    const input = JSON.parse(init.body).messages[1].content
    calls.push([url, input])
    return Response.json(chat(input === 'JSON connection test' ? ping : { answer: '从侧面拍摄水滴。' }))
  })
  const p = await chromePage(t, 1280, 900)
  p.setDefaultTimeout(6000)
  const { click, field, label, button } = controls(p)
  const sizes = checkLayout(p, 900, { extra: ',.agent-quick,.sheet,.toast' })
  await p.goto(a.url + '#agent')
  await click('模型设置')
  await label('模型服务').selectOption('deepseek')
  await field('credential').fill('fixture-model-draft')
  await label('模型服务').selectOption('custom')
  equal(await field('credential').inputValue(), '')
  await label('API 地址').fill('https://gateway.example.org/v1')
  await field('model').fill('long-' + 'a'.repeat(123))
  await field('credential').fill(fixture.credential)
  await sizes('custom dialog')
  p.once('dialog', (d) => d.dismiss())
  await click('测试连接')
  equal(calls.length, 0)
  p.once('dialog', (d) => d.accept())
  await click('测试连接')
  await p.getByText(/连接成功，模型已返回有效 JSON/).waitFor()
  equal((await a.read()).agentModel.provider, 'local')
  await click('保存模型设置')
  await button('保存模型设置').waitFor({ state: 'hidden' })
  equal(calls.length, 1)
  await sizes('saved model')
  await label('创作方式').selectOption('talk')
  await label('创作指令或脚本').fill('如何拍出雨滴？')
  p.once('dialog', (d) => d.dismiss())
  await click('发送')
  equal(calls.length, 1)
  equal(await label('创作指令或脚本').inputValue(), '如何拍出雨滴？')
  p.once('dialog', (d) => d.accept())
  await click('发送')
  await p.getByText('从侧面拍摄水滴。').waitFor()
  equal(calls.length, 2)
  await click('模型设置')
  equal(await field('credential').inputValue(), '')
  await click('清除密钥')
  await button('清除密钥').waitFor({ state: 'hidden' })
  equal((await a.read()).agentModel.hasKey, false)
  await p.reload()
  await p.getByText(/补填密钥/).waitFor()
  await sizes('requires key')
})
