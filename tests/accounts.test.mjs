import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { server } from '../server/main.mjs'

const read = async (url) => {
  const r = await fetch(url)
  assert.equal(r.status, 200, url + ' ' + r.status)
  return r.json()
}
const send = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
async function start(t, dir, options = {}) {
  const app = server(dir, { online: async () => false, ...options })
  await new Promise((done) => app.listen(0, '127.0.0.1', done))
  const stop = () => (app.listening ? new Promise((done) => app.close(done)) : undefined)
  t.after(stop)
  return { origin: 'http://127.0.0.1:' + app.address().port, stop }
}
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), '账号 空间-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function complete(fn) {
  for (let i = 0; i < 120; i++) {
    const job = await fn()
    if (job && !job.stage && job.status !== 'processing') {
      assert.ok(!job.error, job.error)
      return job
    }
    await wait(100)
  }
  throw Error('测试任务未完成')
}
test('two accounts isolate same filename, same content ID, concurrent work, revisions and restart', async (t) => {
  const dir = await temp(t)
  const gate = Promise.withResolvers()
  let calls = 0
  const { origin, stop } = await start(t, dir, {
    recognize: async () => {
      const n = ++calls
      if (n === 1) await gate.promise
      return { duration: 3, segments: [{ start: 0, end: 3, text: '独立处理' + n }] }
    },
  })
  const api = origin + '/api/accounts'
  const [one] = (await read(api)).accounts
  const two = await (await send(api, { name: '旅行日记' })).json()
  assert.equal((await send(api, { name: '旅行日记' })).status, 409)
  assert.equal((await send(api, { name: '越界', path: '../' })).status, 400)
  const a = origin + '/w/' + one.id,
    b = origin + '/w/' + two.id
  assert.equal((await fetch(origin + '/api/state')).status, 404)
  assert.equal((await fetch(origin + '/w/unknown/api/state')).status, 404)
  assert.equal((await fetch(a + '/api/state', { headers: { Referer: b + '/' } })).status, 403)
  assert.equal(
    (await fetch(a + '/api/state', { headers: { Origin: 'https://example.invalid' } })).status,
    403,
  )
  const blank = await read(a + '/api/state')
  assert.deepEqual(blank.assets, [])
  assert.deepEqual(blank.topics, [])
  assert.deepEqual(blank.projects, [])
  const topic = (title) => ({ type: 'topic', revision: 0, kind: '经验分享', budget: 1.12, title })
  const response = await Promise.all([
    send(a + '/api/action', topic('甲')),
    send(b + '/api/action', topic('乙')),
  ])
  assert.deepEqual(
    response.map((r) => r.status),
    [200, 200],
  )
  assert.equal((await send(a + '/api/action', topic('过期'))).status, 409)
  assert.equal(
    (
      await send(b + '/api/profile', {
        platform: '视频号',
        audience: '用户乙',
        style: '手绘',
        revision: 0,
      })
    ).status,
    200,
  )
  const upload = (url, body) =>
    fetch(url, {
      method: 'POST',
      headers: { 'X-File-Name': 'name.mp4', 'Content-Type': 'application/octet-stream' },
      body,
    })
  const names = await Promise.all([upload(a + '/api/assets', 'a'), upload(b + '/api/assets', 'b')])
  assert.deepEqual(
    names.map((r) => r.status),
    [201, 201],
  )
  const file = (await read(a + '/api/state')).assets[0]
  assert.equal(await (await fetch(origin + file.url)).text(), 'a')
  assert.equal((await fetch(b + '/media/' + file.id)).status, 404)
  assert.equal((await upload(a + '/api/breakdowns', 'same')).status, 202)
  await wait(35)
  assert.equal((await upload(b + '/api/breakdowns', 'same')).status, 202)
  const job = await complete(async () => (await read(b + '/api/breakdowns/status')).job)
  assert.equal((await read(b + '/api/breakdowns/' + job.id)).spoken_text, '独立处理2')
  assert.equal((await fetch(a + '/api/breakdowns/' + job.id)).status, 404)
  gate.resolve()
  const jobA = await complete(async () => (await read(a + '/api/breakdowns/status')).job)
  assert.equal(job.id, jobA.id)
  assert.equal((await read(a + '/api/breakdowns/' + job.id)).spoken_text, '独立处理1')
  await stop()
  const reopened = await start(t, dir)
  const A = await read(reopened.origin + '/w/' + one.id + '/api/state')
  const B = await read(reopened.origin + '/w/' + two.id + '/api/state')
  assert.equal(A.topics[0].title, '甲')
  assert.equal(A.topics[0].budget, 1.12)
  assert.equal(A.profile.style, '')
  assert.equal(B.topics[0].title, '乙')
  assert.equal(B.profile.style, '手绘')
  assert.equal(A.assets[0].title, B.assets[0].title)
  assert.notEqual(A.assets[0].url, B.assets[0].url)
  assert.notEqual(
    (await stat(join(dir, 'accounts', one.id, 'studio.sqlite'))).ino,
    (await stat(join(dir, 'accounts', two.id, 'studio.sqlite'))).ino,
  )
})

test('browser: empty install, create, switch, account-specific profile, edit and export without a brand or ASR model', async (t) => {
  const dir = await temp(t)
  const { origin } = await start(t, dir)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1320, height: 920 } })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(11000)
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  await p.goto(origin)
  const initial = p.url()
  await click('切换或管理账号')
  await click('新建账号')
  await p.getByLabel('账号名称').fill('旅行图片')
  await click('创建并切换')
  await p.waitForURL((url) => url.href !== initial)
  const second = p.url()
  await click('切换或管理账号')
  await p.getByLabel('账号名称').fill('城市记录')
  await p.getByLabel('目标受众').fill('短途出行')
  await click('保存账号设置')
  await p.getByText('城市记录', { exact: true }).first().waitFor()
  await p.getByRole('button', { name: '新建选题', exact: true }).first().click()
  assert.equal(await p.locator('[name=audience]').inputValue(), '短途出行')
  await click('取消')
  await p.goto(second + '#assets')
  const video = join(dir, 'synthetic.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=128x96:d=1:r=12',
    '-c:v',
    'libx264',
    video,
  ])
  await p.locator('input[type=file]').setInputFiles(video)
  await p.getByText('synthetic.mp4', { exact: true }).first().waitFor()
  await p.goto(second + '#captions')
  await p.getByText('上传 MP4 原片').waitFor()
  await p.locator('input[type=file]').setInputFiles(video)
  await click('准备底片并编辑字幕')
  await p.locator('#text').fill('通用账号首条测试')
  assert.equal(await p.locator('#editor-account').textContent(), '城市记录')
  await p.getByText('保存到「城市记录」', { exact: true }).waitFor()
  await p.getByText('已保存到本机', { exact: true }).waitFor()
  const drafts = await read(second + 'api/captions/drafts')
  assert.equal(drafts.length, 1)
  const detail = await read(second + 'api/captions/drafts/' + drafts[0].id)
  assert.equal(detail.cues[0].text, '通用账号首条测试')
  const exp = await (
    await send(second + 'api/captions/drafts/' + drafts[0].id + '/export', { rev: detail.rev })
  ).json()
  await complete(() => read(second + 'api/captions/drafts/export/' + exp.token))
  const rendered = (await read(second + 'api/state')).captionVersions[0]
  assert.ok(rendered.url.startsWith(new URL(second).pathname + 'media/'))
  const srt = await (await fetch(origin + rendered.srt)).text()
  assert.match(srt, /通用账号首条测试/)
  await p.goto(second + '#home')
  await p.setViewportSize({ width: 390, height: 844 })
  await click('打开导航')
  await click('切换或管理账号')
  await p.getByRole('link', { name: '我的账号', exact: true }).click()
  await p.waitForURL(initial)
  assert.deepEqual((await read(initial + 'api/state')).assets, [])
  assert.deepEqual(await read(initial + 'api/captions/drafts'), [])
  assert.deepEqual((await read(initial + 'api/state')).captionVersions, [])
  assert.deepEqual(errors, [])
})
