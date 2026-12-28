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
async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'data')
  async function start() {
    const app = server(dir)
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
