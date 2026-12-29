import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  realpathSync,
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  renameSync,
  appendFileSync,
} from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { capabilities } from '../tools/runtime.mjs'
import { episode, version, offline, seed } from './douyin-fixture.mjs'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), '投稿 验证-')))
  const data = join(root, 'data')
  const [a, b] = seed(data)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, data, a, b }
}

async function start(t, data, douyinWorker) {
  const app = server(data, { douyinWorker })
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  const stop = () =>
    app.listening &&
    new Promise((ok) => {
      app.close(ok)
      app.closeAllConnections()
    })
  t.after(stop)
  return {
    stop,
    client(id) {
      const base = 'http://127.0.0.1:' + app.address().port + '/w/' + id + '/'
      const post = async (route, data, expected = 200) => {
        const r = await fetch(base + 'api/' + route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
        const result = await r.json()
        assert.equal(r.status, expected, result.error)
        return result
      }
      const send = (mode, extra = {}, expected) =>
        post('douyin', { mode, version, episode, ...extra }, expected)
      async function review(result = '通过', key = version) {
        const { revision } = await (await fetch(base + 'api/state')).json()
        return post('action', { type: 'review', revision, episode, version: key, result })
      }
      async function until(phase, key = version) {
        for (let i = 0; i < 300; i++) {
          const s = await send('status', { version: key })
          if (s.job?.phase === phase && (phase === 'confirm' || !s.job.active)) return s
          if (!s.job?.active) assert.fail(JSON.stringify(s))
          await wait(80)
        }
        assert.fail('助手未进入 ' + phase)
      }
      return { base, review, send, until }
    },
  }
}
const form = {
  title: '标题',
  description: '说明',
  tags: '摄影， #测试',
  cover: 'version',
  ai: true,
  revision: 0,
}
const browserTest = { skip: !capabilities().douyin && '需安装抖音上传助手' }

test('Douyin: offline preflight, approval, malformed input and account paths', async (t) => {
  const { data, a, b } = fixture(t)
  const { client } = await start(t, data)
  const A = client(a),
    B = client(b)
  await A.send('check', form, 409)
  await A.review()
  await B.review()
  await A.send('check', { ...form, tags: '摄影 #摄影' }, 400)
  await A.send('check', { ...form, title: '\n' }, 400)
  await A.send('check', { ...form, cover: '../cover.png' }, 400)
  await A.send('check', { ...form, version: '../other' }, 400)
  await A.send('publish', form, 400)
  await A.send('open', { ...form, video: '../other.mp4' }, 400)
  await Promise.all([A.send('check', form), B.send('check', { ...form, title: '另一个标题' })])
  const [s, u] = await Promise.all([A.until('checked'), B.until('checked')])
  assert.equal(s.draft.tags, '#摄影 #测试')
  assert.equal(u.draft.title, '另一个标题')
  assert.equal(s.selection, undefined)
  assert(!JSON.stringify(s).includes(data))
  const dir = join(data, 'accounts', a)
  assert(!existsSync(join(dir, 'douyin')))
  await A.send('check', form, 409)
  const video = join(dir, 'renders', version, 'preview.mp4')
  renameSync(video, video + '.bak')
  symlinkSync(join(data, 'accounts', b, 'renders', version, 'preview.mp4'), video)
  await A.send('check', { ...form, revision: 1 }, 422)
  symlinkSync(join(data, 'accounts', b), join(dir, 'douyin'))
  await A.send('manage', {}, 400)
})

test(
  'Douyin: real worker with intercepted creator pages, approval race, cancellation, dedup and recovery',
  browserTest,
  async (t) => {
    const { data, root, a, b } = fixture(t)
    const first = await start(t, data, offline())
    const A = first.client(a),
      B = first.client(b)
    await Promise.all([A.review(), B.review()])
    await Promise.all([A.send('open', form), B.send('open', { ...form, title: '乙' })])
    const [one, two] = await Promise.all([A.until('confirm'), B.until('confirm')])
    assert(!one.selection && !two.selection)
    await A.send('open', form, 409)
    await A.send('confirm', { job: two.job.id }, 409)
    await B.review('需修改')
    await B.send('confirm', { job: two.job.id }, 409)
    await B.send('cancel', { job: two.job.id })
    assert(!(await B.until('cancelled')).selection)
    await A.send('confirm', { job: one.job.id })
    await A.send('confirm', { job: one.job.id }, 409)
    const ready = await A.until('ready')
    assert(ready.selection.ready)
    const other = 'b'.repeat(36)
    await A.review('通过', other)
    await A.send('open', { ...form, version: other, cover: '' })
    const dupe = await A.until('error', other)
    assert.match(dupe.job.message, /选片记录/)
    assert.equal(dupe.selection.id, one.job.id)
    await first.stop()
    const reopened = await start(t, data, offline())
    assert.equal((await reopened.client(a).send('status')).selection.id, one.job.id)
    assert(!(await reopened.client(b).send('status')).selection)
    await reopened.stop()
    backup(data, a, join(root, 'backup'))
    const path = join(root, 'restored')
    const restored = restore(path, join(root, 'backup'))
    assert(!existsSync(join(path, 'accounts', restored.id, 'douyin')))
    const C = (await start(t, path, offline())).client(restored.id)
    assert((await C.send('status')).selection.ready)
    await C.send('reset', { selection: one.job.id }, 409)
    await C.send('manage')
    await C.until('closed')
    await C.send('reset', { selection: one.job.id, verified: true })
    assert(!(await C.send('status')).selection)
  },
)

test(
  'Douyin: refuse changed files and existing drafts, retain receipt on upload error',
  browserTest,
  async (t) => {
    const { data, a } = fixture(t)
    let scenario = 'draft'
    const A = (await start(t, data, () => offline(scenario)())).client(a)
    await A.review()
    for (const [revision, mode] of ['draft', 'changed', 'failure'].entries()) {
      scenario = mode
      await A.send('open', { ...form, revision })
      const { job } = await A.until('confirm')
      if (mode === 'changed')
        appendFileSync(join(data, 'accounts', a, 'renders', version, 'preview.mp4'), 'changed')
      await A.send('confirm', { job: job.id })
      const result = await A.until('error')
      assert.match(
        result.job.message,
        { draft: /续编/, changed: /改变/, failure: /上传或登录/ }[mode],
      )
      assert.equal(!!result.selection, mode === 'failure')
    }
  },
)

test('Douyin: review modal persists copy locally and fits narrow screens', async (t) => {
  const { data, a } = fixture(t)
  const A = (await start(t, data, offline())).client(a)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  await page.goto(A.base + '#review/' + version)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('确认定稿').waitFor()
  assert.equal(await button('发布到抖音').count(), 0)
  await button('确认定稿').click()
  await button('发布到抖音').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('作品标题').fill('工作台测试')
  await dialog.getByLabel('话题', { exact: true }).fill('摄影 测试')
  await dialog.getByLabel('自主声明').selectOption('yes')
  assert.equal(
    await dialog.getByRole('combobox', { name: '封面', exact: true }).inputValue(),
    'version',
  )
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 780 })
    assert(
      await dialog.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
      ),
    )
  }
  await button('保存并预检').click()
  await page.getByText(/本地预检通过/).waitFor()
  await page.reload()
  await button('发布到抖音').click()
  assert.equal(await dialog.getByLabel('话题', { exact: true }).inputValue(), '#摄影 #测试')
  if (capabilities().douyin) {
    await button('打开抖音查重').click()
    await button('账号正确、无重复，确认上传').waitFor()
    await button('关闭').last().click()
    await button('发布到抖音').click()
    await button('账号正确、无重复，确认上传').click()
    await page.getByText(/曾进入预览/).waitFor()
    assert.equal(await button('打开抖音查重').count(), 0)
    await button('需要重新上传？').click()
    await button('保留记录').click()
    await button('仅打开作品管理').click()
    await page.getByText(/作品管理窗口已关闭/).waitFor()
  }
  assert.deepEqual(errors, [])
})
