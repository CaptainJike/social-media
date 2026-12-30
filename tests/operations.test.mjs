import { tempDir, listen, chromePage, postJson } from './helpers.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { agenda } from '../storage/agenda.mjs'
import { registry } from '../storage/accounts.mjs'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { episode, version, seed, offline } from './douyin-fixture.mjs'

function fixture(t) {
  const dir = tempDir(t, 'solo-plans-'),
    root = join(dir, 'data')
  const ids = seed(root),
    r = registry(root)
  ids.push(r.create('空白频道').id)
  r.close()
  return { root, ids }
}
async function serve(t, root) {
  const app = server(root, {
    online: async () => false,
    douyinWorker: offline(),
    analysisTransport: () => {
      throw Error('offline')
    },
  })
  const { origin, stop } = await listen(t, app)
  function client(id) {
    const url = origin + '/w/' + id + '/'
    const state = async () => (await fetch(url + 'api/state')).json()
    const send = async (body, status = 200, path = 'action') => {
      const res = await postJson(url + 'api/' + path, { revision: (await state()).revision, ...body })
      const data = await res.json()
      assert.equal(res.status, status, data.error)
      return data
    }
    return { state, send, url }
  }
  return { client, stop }
}
const approve = { type: 'review', episode, version, result: '通过' }
const plan = {
  type: 'publication',
  episode,
  version,
  platform: '第一平台',
  phase: '计划中',
  copy: '合成文案',
  cover: 'version',
  planned: '2026-01-01T17:00:00+08:00',
}
const posted = {
  ...plan,
  phase: '已发布',
  published: '2026-01-01T23:30:00-05:00',
  url: 'https://example.org/post/1',
  confirmed: true,
}
test('publication approvals, explicit receipt, clock arithmetic, defer, capture and account recovery', async (t) => {
  const { ids, root } = fixture(t)
  const { client, stop } = await serve(t, root)
  const [a, b, c] = ids.map(client)
  await a.send(plan, 400)
  await a.send(approve)
  await b.send(approve)
  await a.send({ ...posted, confirmed: false }, 400)
  await a.send({ ...posted, version: 'b'.repeat(36) }, 400)
  await a.send({ ...posted, cover: 'other-account' }, 400)
  const first = (await a.send(plan)).publications[0]
  await b.send({ ...plan, id: first.id }, 400)
  await a.send({ ...plan, id: first.id, planned: '2026-02-01T12:00Z' })
  await a.send({ ...plan, phase: '待核对', platform: '第二平台' })
  await a.send({ ...plan, phase: '仅归档' })
  assert.equal((await a.state()).watches.length, 0)
  const next = await a.send({ ...posted, id: first.id })
  const task = next.watches.find((x) => x.window === '24h')
  assert.equal(task.due, Date.parse('2026-01-03T04:30:00Z'))
  await a.send(posted, 409)
  const index = registry(root)
  try {
    for (const [delta, expected] of [
      [-1, 0],
      [0, 1],
      [86400000, 2],
      [172800000, 3],
    ])
      assert.equal(agenda(index, [ids[0]], task.due + delta).accounts[0].due, expected)
  } finally {
    index.close()
  }
  const watch = { type: 'watch', id: task.id }
  await a.send({ ...watch, mode: 'skip' })
  await a.send({ ...watch, mode: 'resume' })
  await a.send({ ...watch, mode: 'defer', until: new Date(Date.now() + 3600000).toISOString() })
  const metrics = {
    type: 'metrics',
    watch: task.id,
    episode,
    window: '24h',
    url: posted.url,
    platform: posted.platform,
    plays: 800,
    captured: '2026-01-03T06:00:00Z',
  }
  await b.send(metrics, 400)
  await a.send({ ...metrics, url: 'https://example.org/wrong' }, 400)
  const observation = (await a.send(metrics)).metrics[0]
  await a.send(metrics, 409)
  await a.send({ ...metrics, id: observation.id, window: '48h' }, 400)
  await a.send({ ...posted, id: first.id, published: '2026-01-02T04:00Z' })
  const saved = await a.state()
  assert.equal(saved.watches.length, 3)
  const done = saved.watches.find((w) => w.id === task.id)
  assert.equal(done.metric, observation.id)
  assert.equal(done.captured, Date.parse(metrics.captured))
  assert.equal(done.due, Date.parse('2026-01-03T04:00Z'))
  assert.equal(saved.metrics[0].plays, 800)
  await a.send({ ...plan, id: first.id }, 400)
  await a.send({ ...approve, result: '待审核' })
  await a.send({ ...plan, platform: '第三平台' }, 400)
  await a.send(approve)
  const other = next.publications.find((p) => p.phase === '待核对')
  await a.send({ ...plan, id: other.id }, 409)
  await a.send({ ...plan, id: other.id, reconfirmed: true })
  await a.send({ ...plan, id: other.id, phase: '取消' })
  assert.equal((await a.state()).watches.length, 3)
  assert.deepEqual((await b.state()).publications, [])
  assert.deepEqual((await c.state()).publications, [])
  await stop()
  const copy = join(root, '..', 'saved'),
    out = join(root, '..', 'fresh')
  backup(root, ids[0], copy)
  const restored = restore(out, copy)
  const again = await serve(t, out)
  assert.deepEqual((await again.client(restored.id).state()).watches, saved.watches)
})
test('three accounts, six manual receipts, eighteen tasks and minimal opt-in summaries', async (t) => {
  const { ids, root } = fixture(t)
  const { client, stop } = await serve(t, root)
  const [a, b, c] = ids.map(client)
  const summary = (ids, status) => a.send({ ids }, status, 'agenda')
  await summary(['../missing'], 400)
  await a.send(approve)
  await b.send(approve)
  await a.send({ type: 'brief', episode, body: '补拍镜头' })
  await b.send({ type: 'brief', episode, body: '不同简报' })
  await b.send({ episode, stage: '剪辑' }, 200, 'session')
  for (let i = 0; i < 6; i++)
    await (i % 2 ? b : a).send({ ...posted, platform: '平台' + i, url: posted.url + i })
  const views = await summary(ids)
  assert.equal(
    views.accounts.reduce((n, x) => n + x.due, 0),
    18,
  )
  assert.equal(views.accounts[1].running, 1)
  assert.equal(views.accounts[2].due, 0)
  assert.equal((await summary([ids[0]])).accounts.length, 1)
  assert.doesNotMatch(JSON.stringify(views), /example|同名测试|合成文案|补拍镜头/)
  assert.deepEqual((await c.state()).briefs, [])
  await stop()
  const restart = await serve(t, root)
  assert.equal((await restart.client(ids[0]).state()).briefs[0].body, '补拍镜头')
  assert.equal((await restart.client(ids[1]).state()).watches.length, 9)
  renameSync(join(root, 'accounts', ids[2]), join(root, 'missing'))
  const result = await restart.client(ids[0]).send({ ids }, 200, 'agenda')
  assert.equal(result.accounts[2].unavailable, true)
  assert.equal(result.accounts[0].due, 9)
})

test('browser: from approved version to a single timely observation, scoped pins and module switch', async (t) => {
  const { root, ids } = fixture(t)
  const { client } = await serve(t, root)
  const [a, b] = ids.map(client)
  await a.send(approve)
  await b.send(approve)
  await b.send(posted)
  const page = await chromePage(t)
  page.setDefaultTimeout(5500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator('dialog [name="' + name + '"]')
  const summary = (name) => page.locator('summary').filter({ hasText: name }).click()
  async function fits() {
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 840 })
      const ok = await page.evaluate(() => {
        const d = document.querySelector('dialog')
        const tag = document.querySelector('.account-tag')
        const table = document.querySelector('.metrics-list')
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          tag.clientWidth > 0 &&
          (!d || d.scrollWidth <= d.clientWidth + 1) &&
          (!table || table.scrollWidth <= table.clientWidth + 1)
        )
      })
      assert(ok, page.url().split('#')[1] + ' at ' + width)
    }
  }
  await page.goto(a.url + '#home')
  await button('汇总账号 · 1').click()
  await page.getByRole('checkbox', { name: '工作台测试乙' }).check()
  await button('应用选择').click()
  const peer = page.locator('.agenda a').filter({ hasText: '工作台测试乙' })
  await peer.waitFor()
  await fits()
  await page.getByLabel('可用时间').selectOption('5')
  assert.equal(await page.locator('.agenda a').count(), 1)
  await peer.click()
  await field('plays').waitFor()
  assert.equal(page.url(), b.url + '#report/due')
  await field('plays').fill('900')
  await fits()
  await button('保存').click()
  await page.locator('.metrics-list').getByText('900', { exact: true }).waitFor()
  await fits()
  assert.equal((await b.state()).metrics.length, 1)
  assert.equal((await a.state()).metrics.length, 0)
  await page.setViewportSize({ width: 1280, height: 800 })
  await button('切换或管理账号').click()
  await page.getByRole('link', { name: '工作台测试甲' }).click()
  await page.waitForURL(a.url + '#report')
  await summary('固定工具')
  assert.ok(
    await page
      .locator('nav summary, nav label')
      .evaluateAll((rows) =>
        rows.every(
          (row) =>
            row.offsetHeight >= 40 &&
            row.offsetLeft === rows[0].offsetLeft &&
            row.scrollWidth <= row.clientWidth &&
            (row.querySelector('input')?.offsetWidth ?? 16) === 16,
        ),
      ),
  )

  await page.locator('nav label').filter({ hasText: '素材库' }).locator('input').check()
  await page.reload()
  await page.locator('nav > a[href="#assets"]').waitFor()
  await page.goto(a.url + '#home')
  await page.locator('.agenda a').filter({ hasText: '核对定稿去向' }).click()
  await field('platform').fill('平台甲')
  await fits()
  await button('保存登记').click()
  await button('修改登记').click()
  await field('phase').selectOption('已发布')
  await field('published').fill('2026-01-01T06:00')
  await field('url').fill('https://example.org/local')
  await field('confirmed').check()
  await fits()
  await button('保存登记').click()
  await page.getByText('复盘窗口', { exact: true }).click()
  await button('延后').first().click()
  await button('确认延后').click()
  await button('恢复提醒').click()
  await button('跳过').first().click()
  await button('恢复提醒').waitFor()
  assert.equal((await a.state()).watches.filter((x) => x.skipped).length, 1)
  await b.send({ episode, stage: '剪辑' }, 200, 'session')
  await page.goto(a.url + '#home')
  await page.locator('.agenda a').filter({ hasText: '核对计时' }).click()
  await button('结束计时').click()
  await page.waitForURL(b.url + '#projects/' + episode, { timeout: 2000 })
  await page.reload()
  await summary('环节计时')
  await button('开始计时').waitFor()
  assert.equal((await b.state()).production.sessions.filter((x) => x.ended == null).length, 0)
  await page.goto(a.url + '#projects')
  await summary('制作简报')
  await page.locator('textarea[name=body]').fill('补充开场')
  await button('保存简报').click()
  await page.getByText('制作简报已保存', { exact: true }).waitFor()
  await page.reload()
  await summary('制作简报')
  assert.equal(await page.locator('textarea[name=body]').inputValue(), '补充开场')
  assert.deepEqual(errors, [])
})

test('v14 upgrade and restored backup keep approval, unknown receipt, distinct observations and overlap', async (t) => {
  const { root, ids } = fixture(t)
  const path = join(root, 'accounts', ids[0], 'studio.sqlite')
  const old = new DatabaseSync(path)
  old.exec(
    `DROP TABLE watches; DROP TABLE publications; DROP TABLE briefs; PRAGMA user_version=14;`,
  )
  old
    .prepare("INSERT INTO reviews VALUES('r',0,?,'2025-01-01',?,'样例','通过')")
    .run(episode, version)
  for (const key of ['a', 'b'])
    old
      .prepare(
        "INSERT INTO metrics(id,position,episode,window,url,plays) VALUES(?,?,?,'24h',?,123)",
      )
      .run(key, Number(key === 'b'), episode, 'https://example.org/' + key)
  old.prepare("INSERT INTO work_sessions VALUES('t1',?,'剪辑',100,500)").run(episode)
  old.close()
  const peer = new DatabaseSync(join(root, 'accounts', ids[1], 'studio.sqlite'))
  peer.prepare("INSERT INTO work_sessions VALUES('t1',?,'选题',400,800)").run(episode)
  peer.close()
  const copy = join(root, '..', 'before'),
    out = join(root, '..', 'rollback')
  backup(root, ids[0], copy)
  const { client, stop } = await serve(t, root)
  const a = client(ids[0])
  const after = await a.state()
  assert.equal(after.reviews[0].result, '通过')
  assert.deepEqual(after.publications, [])
  assert.deepEqual(after.watches, [])
  assert.deepEqual(
    after.metrics.map((x) => x.id),
    ['a', 'b'],
  )
  const summary = await a.send({ ids }, 200, 'agenda')
  assert.equal(summary.total, 700)
  assert.equal(summary.overlap, true)
  assert.equal(summary.accounts[0].undecided, 1)
  await stop()
  const restored = restore(out, copy)
  const db = new DatabaseSync(join(out, 'accounts', restored.id, 'studio.sqlite'), {
    readOnly: true,
  })
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 14)
  assert.equal(db.prepare('SELECT count(*) AS n FROM metrics').get().n, 2)
  db.close()
})

test('incremental saves preserve ordering, revision and unmodified rows after reopening', async (t) => {
  const { store } = await import('../server/store.mjs')
  const { applyChanges } = await import('../modules/topics/records.mjs')
  const dir = tempDir(t, 'edits-')
  const { db, run, read } = store(dir)
  let state = read()
  const save = (action) => {
    const patch = run({ ...action, revision: state.revision, delta: true })
    state = applyChanges(state, patch)
    assert.deepEqual(state, read())
  }
  const topic = { type: 'topic', kind: '经验分享', budget: 12.34, title: '合成选题' }
  save(topic)
  const id = state.topics[0].id
  const writes = () => db.prepare('SELECT total_changes() AS n').get().n
  const before = writes()
  save({ ...topic, title: '新选题' })
  assert.equal(writes() - before, 2)
  save({ ...topic, id, title: '修改旧条目', asset: '', createProject: true })
  assert.equal(state.topics[1].id, id)
  const episode = state.episodes[0].id
  save({ type: 'fee', episode, status: '预估', estimate: 1.2, title: '样例' })
  save({ type: 'settle', id: state.fees[0].id, actual: 1.21 })
  const metric = { type: 'metrics', episode, url: 'https://example.test/post', window: '24h' }
  save({ ...metric, plays: '0', followers: '0', retention: '' })
  save({ ...metric, id: state.metrics[0].id, finish: '12.34' })
  assert.throws(() => run({ ...topic, delta: true, revision: 0 }), /刷新/)
  db.close()
  const reopened = store(dir)
  assert.deepEqual(reopened.read(), state)
  reopened.db.close()
})
