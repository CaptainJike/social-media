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

test('planning calls a single constrained tool, keeps writer consent separate and rejects unlisted actions', async (t) => {
  const calls = []
  let tools = ['write', 'cut', 'package']
  const { a } = await setup(t, async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body, auth: init.headers.get('authorization') })
    const args = JSON.stringify({ goal: '室内静物', tools, shot: 0, seconds: 8, response: '', ideas: [] })
    if (body.model === 'writer') return Response.json(chat({
      title: '静物', description: '不同光线', shots: ['甲', '乙', '丙', '丁'].map((line) => ({ line, visual: '光' })),
    }))
    if (body.input) return Response.json({ status: 'completed', output: [
      { type: 'function_call', name: 'plan_creation', arguments: args },
    ] })
    return Response.json({ choices: [{ finish_reason: 'tool_calls',
      message: { tool_calls: [{ type: 'function', function: { name: 'plan_creation', arguments: args } }] } }] })
  })
  await a.post('agent/model', { ...fixture, model: 'writer' })
  const plan = { ...fixture, purpose: 'planner', provider: 'openai', credential: 'fixture-model-beta', model: 'planner' }
  await a.post('agent/model', plan)
  const op = { ...await talk(a, 1), mode: 'auto', plannerRevision: 1 }
  await a.post('agent', { ...op, plannerRevision: 0 }, 409)
  await a.post('agent', { ...op, allowCloud: false }, 403)
  equal(calls.length, 0)
  const task = await a.post('agent', op)
  const state = await finish(a, task)
  equal(state.flow.gate, 'cloud')
  equal(calls.length, 1)
  equal(calls[0].body.tools[0].name, 'plan_creation')
  equal(calls[0].body.tool_choice.name, 'plan_creation')
  equal(calls[0].auth, 'Bearer ' + plan.credential)
  const approve = { decision: 'cloud', parent: task.id, id: randomUUID(), episode: task.episode, revision: 0, modelRevision: 1 }
  await a.post('agent', { ...approve, decision: 'draft' }, 409)
  await a.post('agent', approve, 403)
  equal(calls.length, 1)
  const script = await finish(a, await a.post('agent', { ...approve, allowCloud: true }))
  equal(script.flow.gate, 'draft', script.turns.at(-1).reply)
  equal(calls[1].auth, 'Bearer ' + fixture.credential)
  equal(calls[1].body.model, 'writer')
  equal(calls.length, 2)
  await a.post('agent/model', { ...plan, provider: 'qwen', revision: 1 })
  tools = ['upload']
  const bad = await finish(a, await a.post('agent', { ...await talk(a, 2), mode: 'auto', plannerRevision: 2 }))
  equal(calls[2].body.tools[0].function.name, 'plan_creation')
  equal(bad.turns.at(-1).phase, 'failed')
  equal(bad.board.shots.length, 0)
  equal((await a.read()).publications.length, 0)
  equal(calls.length, 3)
})

test('named channels discover models only on confirmation and keep credentials scoped by slot and purpose', async (t) => {
  const calls = []
  const { a, start, stop } = await setup(t, async (url, init) => {
    calls.push([url, init.method, init.body, init.headers.get('authorization')])
    return Response.json({ data: [{ id: 'zeta' }, { id: 'demo' }, { id: 'demo' }] })
  })
  const first = { ...fixture, provider: 'custom', protocol: 'chat', baseUrl: 'https://gateway.example.org/v1/chat/completions',
    slot: 'new', name: '文案一' }
  const probe = { ...first, type: 'list', model: '' }
  await a.post('agent/model', probe, 403)
  deepEqual((await a.post('agent/model', { ...probe, confirmed: true })).models, ['demo', 'zeta'])
  deepEqual(calls[0], ['https://gateway.example.org/v1/models', 'GET', undefined, 'Bearer ' + fixture.credential])
  const one = await a.post('agent/model', first)
  const two = await a.post('agent/model', { ...first, name: '文案二', revision: 1, credential: 'fixture-model-beta' })
  assert(one.slot !== two.slot)
  equal(Object.keys(two.profiles).length, 2)
  const pick = { ...probe, slot: one.slot, revision: 2, confirmed: true, credential: '' }
  await a.post('agent/model', { ...pick, purpose: 'planner', revision: 0 }, 404)
  await a.post('agent/model', { ...pick, baseUrl: 'https://other.example.org' }, 400)
  await a.post('agent/model', pick)
  deepEqual(calls[1], calls[0])
  equal(calls.length, 2)
  await stop()
  const restarted = (await (await start()).a.read()).agentModel
  equal(restarted.slot, two.slot)
  equal(restarted.profiles[one.slot].name, '文案一')
  equal(restarted.profiles[one.slot].hasKey || restarted.hasKey, false)
})

test('v17 presets become editable slots without creating a separate planner key', (t) => {
  const dir = tempDir(t, 'model-upgrade-')
  const old = oldStudio(dir, 17)
  old.exec("INSERT INTO model_profiles VALUES('agent','custom','example','default','chat','https://proxy.example.org/v1',4); PRAGMA user_version=17")
  old.close()
  const db = openDatabase(dir)
  try {
    const cfg = models(db, 'agent').config()
    equal(cfg.revision, 4)
    equal(cfg.slot, 'custom')
    equal(cfg.model, 'example')
    equal(cfg.hasKey, false)
    equal(models(db, 'planner').config().follow, true)
  } finally { db.close() }
})

test('blank planner follows writer, validates tool support and displays approvals in the existing conversation', async (t) => {
  const calls = []
  const { a } = await setup(t, async (url, init) => {
    if (init.method === 'GET') return Response.json({ data: [{ id: 'example-plan' }] })
    const body = JSON.parse(init.body)
    calls.push(body.model)
    if (!body.tools) return Response.json(chat({
      title: '雨天', description: '观察雨滴', shots: ['开窗', '看雨', '听雨', '关窗'].map((line) => ({ line, visual: '窗' })),
    }))
    if (body.tools[0].function.name === 'next_action') {
      const ctx = JSON.parse(body.messages[1].content)
      const tool = ctx.frames ? 'review' : 'arrange'
      return Response.json({ choices: [{ finish_reason: 'tool_calls', message: {
        tool_calls: [{ function: { name: 'next_action', arguments: JSON.stringify({ tool, shots: 0 }) } }],
      } }] })
    }
    const probe = body.messages[1].content === 'JSON connection test'
    const args = { goal: '拍雨', tools: [probe ? 'answer' : 'topics'], shot: 0, seconds: 0,
      ideas: probe ? [] : ['拍水珠', '拍雨帘', '拍倒影'], response: probe ? 'ok' : '推荐拍倒影。' }
    return Response.json({ choices: [{ finish_reason: 'tool_calls', message: {
      tool_calls: [{ function: { name: 'plan_creation', arguments: JSON.stringify(args) } }],
    } }] })
  })
  await a.post('agent/model', fixture)
  const p = await chromePage(t, 1280, 900)
  p.setDefaultTimeout(8000)
  const { click, button, label } = controls(p)
  const layout = checkLayout(p, 900, { extra: ',.agent-paper,.sheet,.toast,.agent-starters' })
  await p.goto(a.url)
  await click('模型设置')
  await label('模型用途').selectOption('planner')
  equal(await label('模型服务').inputValue(), 'follow')
  equal(await button('保存模型设置').isEnabled(), true)
  equal(await button('测试连接').count(), 0)
  await label('模型服务').selectOption('custom')
  await click('另存为新渠道')
  await label('渠道名称').fill('独立规划'.repeat(8))
  await label('API 地址').fill('http://127.0.0.1:11434/v1')
  p.on('dialog', (dialog) => dialog.accept())
  await click('获取模型列表')
  await label('可用模型').selectOption('example-plan')
  await click('测试连接')
  await p.getByText(/已验证规划接口/).waitFor()
  await layout('independent planning channel')
  await click('保存模型设置')
  await click('帮我找选题')
  await click('发送')
  await button('选第 2 条').waitFor()
  await p.locator('summary').filter({ hasText: '创作计划' }).click()
  await layout('ideas')
  await p.reload()
  await click('选第 2 条')
  await button('先补素材').waitFor()
  await layout('approve')
  deepEqual(calls, ['example-plan', 'example-plan', fixture.model, 'example-plan', 'example-plan'])
  await click('退回修改')
  await p.getByText(/已暂停，原稿保留/).waitFor()
  equal((await a.read()).captionVersions.length, 0)
})

test('multi-call consent binds both channels and expires on a service failure, retry reuses the checked draft', async (t) => {
  const calls = []
  const { a } = await setup(t, async (url, init) => {
    const body = JSON.parse(init.body)
    const name = body.tools?.[0]?.name
    calls.push(name || 'writer')
    if (!name) return Response.json(chat({ title: '早餐', description: '简单早餐', shots:
      ['洗菜', '切菜', '下锅', '装盘'].map((line) => ({ line, visual: '厨房' })) }))
    if (calls.length === 3) return new Response('private', { status: 429 })
    const data = JSON.parse(body.input)
    const args = name === 'plan_creation'
      ? { goal: '早餐', tools: ['write'], shot: 0, seconds: 10, response: '', ideas: [] }
      : { tool: data.frames ? 'review' : 'arrange', shots: 0 }
    return Response.json({ status: 'completed', output: [
      { type: 'function_call', name, arguments: JSON.stringify(args) },
    ] })
  })
  await a.post('agent/model', { ...fixture, purpose: 'planner', provider: 'openai' })
  await a.post('agent/model', fixture)
  const grant = { rounds: { planner: 7, writer: 2 }, plannerRevision: 1, writerRevision: 1, modelRevision: 1, allowCloud: true }
  const op = { ...await talk(a, 1), ...grant, mode: 'auto' }
  await a.post('agent', { ...op, writerRevision: 0 }, 409)
  await a.post('agent', { ...op, rounds: { planner: 100, writer: 100 } }, 403)
  equal(calls.length, 0)
  const token = await a.post('agent', op)
  const failed = await finish(a, token)
  equal(failed.turns.at(-1).phase, 'failed')
  equal(failed.board.revision, 0)
  equal(failed.retryLoop, true)
  doesNotMatch(JSON.stringify(failed), /private|fixture-model-alpha/)
  const resume = { id: randomUUID(), episode: token.episode, retry: token.id, ...grant }
  await a.post('agent', { ...resume, allowCloud: false }, 403)
  await a.post('agent', { ...resume, rounds: null }, 403)
  deepEqual(calls, ['plan_creation', 'writer', 'next_action'])
  const saved = await finish(a, await a.post('agent', resume))
  equal(saved.flow.gate, 'draft', saved.turns.at(-1).reply)
  deepEqual(calls, ['plan_creation', 'writer', 'next_action', 'next_action', 'next_action'])
})
