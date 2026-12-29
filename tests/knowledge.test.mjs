import { chromium } from 'playwright-core'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { server } from '../server/main.mjs'
import { openDatabase, referenceStore } from '../storage/database.mjs'
import { backup, restore } from '../tools/backup.mjs'

const post = (url, data) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
async function setup(t, analysisTransport) {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'data')
  async function start() {
    const app = server(dir, { analysisTransport })
    await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
    const close = () =>
      app.listening &&
      new Promise((ok) => {
        app.close(ok)
        app.closeAllConnections()
      })
    t.after(close)
    const base = 'http://127.0.0.1:' + app.address().port
    return { base, close, space: (id) => base + '/w/' + id }
  }
  const api = await start()
  const [{ id: a }] = (await (await fetch(api.base + '/api/accounts')).json()).accounts
  const { id: b } = await (
    await post(api.base + '/api/accounts', { name: '第二个演示空间' })
  ).json()
  return { ...api, start, a, b, root, dir }
}
const note = {
  type: 'save',
  title: '测试卡',
  body: '一段合成文字',
  kind: '脚本结构',
  tags: '分镜 反差',
  sources: [],
}
const read = async (url) => (await fetch(url + '/api/knowledge')).json()
test('knowledge isolates duplicate identifiers, concurrent edits, source references and account recovery', async (t) => {
  const { a, b, start, space, dir, root, close } = await setup(t)
  const A = space(a),
    B = space(b)
  assert.deepEqual((await read(A)).nodes, [])
  for (const id of [a, b]) {
    const db = openDatabase(join(dir, 'accounts', id))
    for (const n of ['a', 'b'])
      referenceStore(db).save({
        id: n.repeat(64),
        title: '同名.mp4',
        platform: '本地',
        author: '',
        created: 1,
        duration: 5,
        body_text: '',
        source: '',
        segments: [
          { start: 0, end: 2, text: id === a ? '甲的开场' : '乙的开场' },
          { start: 3, end: 5, text: '结尾' },
        ],
      })
    db.close()
  }
  const samples = ['a', 'b'].map((n) => 'ref:' + n.repeat(64))
  const save = (url, data) => post(url + '/api/knowledge', data)
  const [r1, r2] = await Promise.all([
    save(A, { ...note, kind: '博主蒸馏', sources: samples }),
    save(B, note),
  ])
  const card = await r1.json(),
    other = await r2.json()
  assert.equal(r1.status, 200)
  assert.notEqual(card.key, other.key)
  assert.equal(
    (await save(A, { ...note, kind: '博主蒸馏', sources: [samples[0], samples[0]] })).status,
    400,
  )
  assert.equal((await save(A, { ...note, kind: '爆款视频蒸馏', sources: samples })).status, 400)
  assert.equal((await save(B, { ...note, sources: [card.key] })).status, 400)
  assert.equal((await save(A, { type: 'pin', key: 'asset:../escape', active: true })).status, 400)
  assert.equal((await fetch(A + '/api/knowledge', { headers: { Referer: B + '/' } })).status, 403)
  assert.equal((await save(A, { type: 'pin', key: card.key, active: true })).status, 200)
  const edit = {
    ...note,
    key: card.key,
    revision: 1,
    kind: '博主蒸馏',
    sources: samples,
    body: '修改后的结论',
  }
  assert.equal((await save(A, edit)).status, 200)
  assert.equal((await save(A, edit)).status, 409)
  const topic = {
    type: 'topic',
    kind: '经验分享',
    budget: 0,
    revision: 0,
    title: '引用测试',
    knowledge: card.key,
    createProject: true,
  }
  assert.equal((await post(B + '/api/action', topic)).status, 400)
  assert.equal((await post(A + '/api/action', topic)).status, 200)
  await close()
  const saved = join(root, 'save')
  backup(dir, a, saved)
  const target = join(root, 'recover')
  const copy = restore(target, saved)
  const second = await start()
  const graph = await read(second.space(a))
  assert.equal(graph.nodes.find((x) => x.key === card.key).pinned, true)
  assert.equal(graph.edges.filter((e) => e.includes(card.key)).length, 3)
  assert.match(JSON.stringify(graph), /甲的开场/)
  assert.doesNotMatch(JSON.stringify(await read(second.space(b))), /甲的开场|修改后的结论/)
  const db = openDatabase(join(target, 'accounts', copy.id, ''))
  assert.equal(db.prepare('SELECT body FROM knowledge_cards').get().body, edit.body)
  db.close()
})

test('browser: theme, distillation, knowledge search, edit, draw, graph traversal and linked topics', async (t) => {
  const { a, b, dir, space } = await setup(t)
  const db = openDatabase(join(dir, 'accounts', a))
  for (const n of ['c', 'd']) {
    referenceStore(db).save({
      id: n.repeat(64),
      title: '样片' + n,
      platform: '本地',
      author: '测试作者',
      created: 1,
      duration: 5,
      body_text: '',
      source: '',
      segments: [
        { start: 0, end: 1, text: '开场？' },
        { start: 1, end: 3, text: '实验过程' },
        { start: 3, end: 5, text: '结束' },
      ],
    })
  }
  db.close()
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  const errors = []
  p.on('pageerror', (err) => errors.push(err.message))
  p.setDefaultTimeout(6000)
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  const check = async () => {
    for (const width of [1280, 390, 320]) {
      await p.setViewportSize({ width, height: 850 })
      assert(
        await p.evaluate(() => {
          const dialog = document.querySelector('dialog[open]')
          return (
            document.documentElement.scrollWidth <= innerWidth &&
            (!dialog || dialog.scrollWidth <= dialog.clientWidth + 1)
          )
        }),
        p.url() + ' ' + width,
      )
    }
  }
  await p.goto(space(a) + '/#knowledge')
  await click('夜间 · 切换至日间')
  await click('博主蒸馏 对比多条作品的表达习惯')
  const add = p.getByLabel('添加来源')
  await add.selectOption('ref:' + 'c'.repeat(64))
  assert(await p.getByRole('button', { name: '保存知识卡' }).isDisabled())
  await add.selectOption('ref:' + 'd'.repeat(64))
  await p.getByLabel('卡片标题').fill('一份开场观察' + '长标题'.repeat(32))
  await p.getByLabel('标签').fill('特殊测试标签')
  await check()
  await click('关闭')
  await p.goto(space(b) + '/#knowledge')
  await click('博主蒸馏 对比多条作品的表达习惯')
  assert.equal(await p.getByLabel('标签').inputValue(), '')
  await click('放弃草稿')
  await p.goto(space(a) + '/#knowledge')
  await click('博主蒸馏 对比多条作品的表达习惯')
  assert.equal(await p.getByLabel('标签').inputValue(), '特殊测试标签')
  await click('插入样本摘要')
  assert.match(await p.getByLabel('蒸馏结论').inputValue(), /2 条样本/)
  await click('保存知识卡')
  await p.locator('.inspector h2').waitFor()
  await p.reload()
  await p.locator('.inspector h2').waitFor()
  assert.equal(await p.locator('html').getAttribute('data-theme'), 'light')
  await check()
  await click('编辑知识卡')
  await p.getByLabel('卡片标题').fill('对照后的观察')
  await click('保存知识卡')
  await p.locator('.inspector h2').filter({ hasText: '对照后的观察' }).waitFor()
  await click('收藏资料')
  await p.getByRole('button', { name: '取消收藏' }).waitFor()
  await click('收藏')
  await p.getByLabel('搜索知识库').fill('特殊测试标签')
  assert.equal(await p.locator('.knowledge-grid button').count(), 1)
  await p.getByRole('link', { name: '定位到星图' }).click()
  await click('切换星云')
  await click('旋转星图')
  assert.equal(await p.locator('.star-node').count(), 3)
  await check()
  await click('用于新选题')
  assert.equal(await p.getByLabel('选题标题').inputValue(), '对照后的观察')
  await click('保存选题')
  await p.locator('.relation-list').getByText('灵感来源').waitFor()
  await p.locator('.star-node').filter({ hasText: '样片c' }).click()
  await p.getByRole('link', { name: '打开原记录' }).click()
  await p.getByRole('link', { name: '爆款视频蒸馏' }).click()
  await click('插入样本摘要')
  assert.match(await p.getByLabel('蒸馏结论').inputValue(), /中段　实验过程/)
  await click('保存知识卡')
  await p.locator('.inspector h2').filter({ hasText: '样片c' }).waitFor()
  await click('抽灵感')
  await p.locator('.deck-item.slot0').waitFor()
  await p.goto(space(b) + '/#atlas')
  await p.locator('.blank-atlas').waitFor()
  assert.equal(await p.locator('html').getAttribute('data-theme'), 'dark')
  assert.equal(await p.locator('.knowledge-grid button').count(), 0)
  await check()
  assert.deepEqual(errors, [])
})

const mockResult = {
  citations: [
    { sample: 1, segment: 1, finding: '设问' },
    { sample: 999, segment: 1, finding: '越界' },
  ],
  persona: '以试验带路的讲解者',
  audience: '新手拍摄者',
  style: '短问句与对照',
  structure: '样本 1 从问题转入演示',
  logic: '反差可能引发好奇',
  verify: '比较两种开场的留存率',
  topic: '如何用白纸校正室内偏色',
  hook: '同一张白纸怎么变黄了？',
  opening: { before: '为什么', slot: '物品', after: '变色了？' },
  turn: { before: '先别急着', slot: '操作', after: '。' },
  proof: { before: '对比一下', slot: '证据', after: '。' },
  ending: { before: '下次试试', slot: '方法', after: '。' },
}
const response = (result = mockResult) =>
  Response.json({
    status: 'completed',
    output: [
      { type: 'reasoning' },
      { content: [{ type: 'output_text', text: JSON.stringify(result) }] },
    ],
    usage: { input_tokens: 120, output_tokens: 80 },
  })
const refs = ['a', 'b'].map((c) => 'ref:' + c.repeat(64))
function seedAI(dir, id, word) {
  const db = openDatabase(join(dir, 'accounts', id))
  for (const ref of refs)
    referenceStore(db).save({
      id: ref.slice(4),
      title: '同名样片' + '长标题'.repeat(24),
      author: '私有署名',
      source: '私有链接',
      platform: '本机',
      duration: 10,
      created: 2,
      body_text: '私有文案',
      segments: [
        { start: 0, end: 2, text: word + '？', original: '旧文本' },
        { start: 2, end: 5, text: '过程'.repeat(4200) },
        { start: 5, end: 10, text: '结尾' },
      ],
    })
  db.close()
}
const configure = {
  type: 'configure',
  revision: 0,
  model: 'test-model',
  effort: 'high',
  provider: 'openai',
}
const analyze = {
  type: 'distill',
  revision: 1,
  kind: '博主蒸馏',
  sources: refs,
  versions: [0, 0],
  allowCloud: true,
}

test('cloud analysis requires consent, scopes credentials, rechecks corrections and preserves snapshots on restore', async (t) => {
  const calls = []
  let reject = false
  let pause
  const { a, b, start, space, close, dir, root } = await setup(t, async (url, init) => {
    calls.push({ url, init })
    if (pause) await pause
    return reject ? response({}) : response()
  })
  const A = space(a),
    B = space(b)
  const send = (url, body) => post(url + '/api/knowledge', body)
  seedAI(dir, a, '甲')
  seedAI(dir, b, '乙')
  for (const [url, credential] of [
    [A, 'mock-private-a'],
    [B, 'mock-private-b'],
  ]) {
    const saved = await send(url, { ...configure, credential })
    assert.equal(saved.status, 200)
    assert.doesNotMatch(await saved.text(), /mock-private/)
  }
  assert.equal((await send(A, configure)).status, 409)
  assert.equal((await send(A, { ...analyze, allowCloud: false })).status, 403)
  assert.equal((await send(A, { ...analyze, sources: [refs[0], 'ref:../outside'] })).status, 400)
  assert.equal((await send(A, { ...analyze, sources: [refs[0], refs[0]] })).status, 400)
  assert.equal(calls.length, 0)
  const results = await Promise.all([send(A, analyze), send(B, analyze)])
  assert.deepEqual(
    results.map((x) => x.status),
    [200, 200],
  )
  const { key } = await results[0].json()
  assert.equal((await (await send(A, analyze)).json()).cached, true)
  assert.equal(calls.length, 2)
  for (const { url, init } of calls) {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    const body = JSON.parse(init.body)
    assert.equal(body.store, false)
    assert.equal(body.model, 'test-model')
    assert.equal(body.reasoning.effort, 'high')
    assert.equal(body.text.format.strict, true)
    assert.equal(init.redirect, 'error')
    const records = JSON.parse(body.input)
    assert.equal(records.length, 2)
    assert.match(
      records[0].transcript,
      init.headers.get('Authorization').endsWith('-a') ? /甲？/ : /乙？/,
    )
    assert.ok(records[0].transcript.includes('过程'.repeat(4200)))
    assert.match(records[0].transcript, /5–10秒.*结尾/)
    assert.doesNotMatch(body.input, /私有|旧文本|ref:/)
  }
  const one = { ...analyze, kind: '爆款视频蒸馏', sources: [refs[0]], versions: [0] }
  reject = true
  assert.equal((await send(A, one)).status, 502)
  reject = false
  let release
  pause = new Promise((resolve) => {
    release = resolve
  })
  const running = send(A, one)
  for (let i = 0; i < 200 && calls.length < 4; i++) await new Promise((ok) => setTimeout(ok, 10))
  assert.equal(calls.length, 4)
  assert.equal((await send(A, one)).status, 409)
  const db = openDatabase(join(dir, 'accounts', a))
  referenceStore(db).correct('a'.repeat(64), { index: 0, version: 0, text: '校对' })
  db.close()
  release()
  assert.equal((await running).status, 409)
  assert.equal((await send(A, one)).status, 409)
  assert.equal((await send(A, { ...note, key, revision: 1 })).status, 400)
  const { nodes } = await read(A)
  assert.equal(nodes.filter((n) => n.analysis).length, 1)
  assert.equal(nodes.find((n) => n.key === key).analysis.stale, true)
  assert.deepEqual(nodes.find((n) => n.key === key).analysis.citations, [
    { sample: 1, segment: 1, start: 0, end: 2, text: '甲？', finding: '设问' },
  ])
  assert.equal((await read(B)).nodes.find((n) => n.analysis).analysis.stale, false)
  await close()
  const path = join(root, 'copy')
  backup(dir, a, path)
  const dest = join(root, 'recover')
  const copy = restore(dest, path)
  const restored = openDatabase(join(dest, 'accounts', copy.id))
  assert.equal(
    JSON.parse(restored.prepare('SELECT result FROM knowledge_analysis').get().result).hook,
    mockResult.hook,
  )
  restored.close()
  const next = await start()
  const saved = await read(next.space(a))
  assert.equal(saved.ai.hasKey, false)
  assert.equal(saved.ai.model, 'test-model')
  assert.equal((await send(next.space(a), { ...one, versions: [1] })).status, 400)
})

test('browser: configure, decline then run video analysis, reuse in topic and append in storyboard', async (t) => {
  let calls = 0
  const { a, b, dir, space } = await setup(t, async () => {
    calls++
    return response()
  })
  seedAI(dir, a, '光')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const p = await browser.newPage()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(6000)
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  async function sizes() {
    for (const width of [1280, 390, 320]) {
      await p.setViewportSize({ width, height: 850 })
      assert(
        await p.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll('dialog[open],.ai-lab')].every(
            (n) => n.scrollWidth <= n.clientWidth + 1,
          ),
        ),
        p.url() + ' ' + width,
      )
    }
  }
  await p.goto(space(a) + '/#knowledge')
  await click('爆款视频蒸馏 看开场、中段和收尾')
  await p.getByLabel('添加来源').selectOption(refs[0])
  await p.getByLabel('蒸馏结论').fill('手写笔记')
  await p.locator('dialog').getByRole('button', { name: '模型设置' }).click()
  await p.getByLabel('模型 ID').fill('test-model')
  await p.locator('[name=credential]').fill('mock-private-c')
  await sizes()
  await click('保存模型设置')
  await p.locator('[name=credential]').waitFor({ state: 'hidden' })
  await sizes()
  p.once('dialog', (d) => d.dismiss())
  await click('分析并存入知识库')
  assert.equal(calls, 0)
  p.once('dialog', (d) => d.accept())
  await click('分析并存入知识库')
  await p.getByText('脚本模板', { exact: true }).click()
  assert.equal(calls, 1)
  await sizes()
  await click('用于新选题')
  assert.equal(await p.locator('[name=hook]').inputValue(), mockResult.hook)
  await click('取消')
  await p.goto(space(b) + '/#home')
  await click('新建选题')
  await p.getByText('从知识库调用蒸馏选题').click()
  await p.getByText(/当前账号还没有 AI/).waitFor()
  await sizes()
  await p.goto(space(a) + '/#knowledge')
  await click('爆款视频蒸馏 看开场、中段和收尾')
  assert.equal(await p.getByLabel('蒸馏结论').inputValue(), '手写笔记')
  await click('关闭')
  await p.goto(space(a) + '/#home')
  await click('新建选题')
  await p.getByText('从知识库调用蒸馏选题').click()
  await click('填入选题并关联')
  assert.equal(await p.locator('[name=title]').inputValue(), mockResult.topic)
  await sizes()
  await click('保存并创建项目')
  await p.getByRole('link', { name: '脚本与分镜' }).click()
  await p.getByText('调用知识库脚本模板').click()
  await p.getByText(/填写模板变量/).click()
  await p.getByLabel('【物品】', { exact: true }).fill('白纸')
  await sizes()
  await click('追加脚本模板')
  assert.ok(
    (await p.getByLabel('脚本正文').inputValue()).startsWith(
      mockResult.hook + '\n' + '为什么白纸变色了？',
    ),
  )
  await sizes()
  await click('保存分镜')
  await p.getByText(/已保存 · 第 1 版/).waitFor()
  await p.reload()
  await p.getByLabel('脚本正文').waitFor()
  assert.ok((await p.getByLabel('脚本正文').inputValue()).endsWith('下次试试【方法】。'))
  assert.equal((await read(space(a))).edges.filter((e) => e[2] === '灵感来源').length, 1)
  assert.deepEqual(errors, [])
})

test('upgrading a v13 workspace preserves manual cards and adds empty analysis tables', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-upgrade-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const old = openDatabase(dir)
  old.exec(
    'DROP TABLE watches; DROP TABLE publications; DROP TABLE briefs; DROP TABLE knowledge_analysis; DROP TABLE analysis_preferences; PRAGMA user_version=13',
  )
  old
    .prepare('INSERT INTO knowledge_cards(id,kind,title,body,tags,updated) VALUES(?,?,?,?,?,?)')
    .run('legacy', note.kind, note.title, note.body, note.tags, 10)
  old.close()
  const db = openDatabase(dir)
  assert.equal(db.prepare('SELECT body FROM knowledge_cards').get().body, note.body)
  assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_analysis').get().n, 0)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 15)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  db.close()
})

test('changing model or effort does not fall back, expose errors or reuse other configurations', async (t) => {
  const calls = []
  const { a, b, space, dir } = await setup(t, async (_, init) => {
    calls.push(JSON.parse(init.body))
    return calls.length === 1 ? new Response('private diagnostic', { status: 401 }) : response()
  })
  seedAI(dir, a, '测试')
  const send = (body) => post(space(a) + '/api/knowledge', body)
  await send({ ...configure, credential: 'test-only-key', effort: 'default' })
  const bad = await send(analyze)
  assert.equal(bad.status, 502)
  assert.doesNotMatch(await bad.text(), /private diagnostic|test-only-key/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].reasoning, undefined)
  assert.equal((await send(analyze)).status, 200)
  const saved = await send({ ...configure, revision: 1, model: 'other-model', effort: 'max' })
  assert.equal((await saved.json()).hasKey, true)
  assert.equal((await send(analyze)).status, 409)
  assert.equal((await send({ ...analyze, revision: 2 })).status, 200)
  assert.equal(calls[2].reasoning.effort, 'max')
  assert.equal(calls[2].model, 'other-model')
  assert.equal((await read(space(b))).ai.hasKey, false)
  assert.equal((await read(space(b))).ai.revision, 0)
  assert.equal(
    (await (await send({ ...configure, revision: 2, forget: true })).json()).hasKey,
    false,
  )
})
