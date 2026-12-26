import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { fixture } from './fixture.mjs'

const api = '/api/breakdowns'
const page = {
  platform: '抖音',
  source: 'https://www.douyin.com/video/1234567890123456789',
  author: '测试作者',
  title: '一条测试片',
  desc: '仅发布文案 #测试',
  video_list: ['https://cdn.douyinvod.com/example?signature=private'],
  duration: 4,
}
const sample = () => ({
  duration: 4.5,
  engine: 'fixture',
  language: 'zh',
  segments: [
    { start: 0.1, end: 1.5, text: '开头说的问题' },
    { start: 2.25, end: 4, text: '这里给出答案' },
  ],
})
async function media(job) {
  if (job.op === 'parse') return page
  assert.equal(job.op, 'download')
  assert.equal(job.url, page.video_list[0])
  await writeFile(job.dest, 'test')
  return { size: 4 }
}
async function done(read) {
  for (let n = 0; n < 100; n++) {
    const { job } = await read(api + '/status')
    if (job && !job.stage) return job
    await wait(20)
  }
  assert.fail('提取任务超时')
}
function upload(url, name, body = 'synthetic') {
  return fetch(url + api, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(name),
    },
    body,
  })
}

test('link: separate caption, speech, provenance and timing, remove temporary media, reuse and edit safely', async (t) => {
  let file,
    calls = 0
  const { post, url, read, dir } = await fixture(t, media, async (path) => {
    calls++
    file = path
    assert.equal(await readFile(path, 'utf8'), 'test')
    return sample()
  })
  assert.equal((await post({ text: '测试链接', dest: '/tmp/fake' }, api)).status, 400)
  assert.equal((await post({ text: '分享文字' }, api)).status, 202)
  const { id } = await done(read)
  assert.match(id, /^[\da-f]{64}$/)
  const result = await read(api + '/' + id)
  assert.equal(result.body_text, page.desc)
  assert.equal(result.spoken_text, '开头说的问题\n这里给出答案')
  assert.equal(result.sourceDuration, 4)
  assert.equal((await read(api)).items[0].duration, 4)
  assert.ok((await readdir(dir)).includes('studio.sqlite'))
  assert.ok(!(await readdir(dir)).includes('breakdowns'))
  assert.ok(!JSON.stringify(result).includes('signature'))
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  const update = (text, version) =>
    fetch(url + api + '/' + id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, index: 0, version }),
    })
  assert.equal((await update('校对后的开场', 0)).status, 200)
  assert.equal((await update('过期修改', 0)).status, 409)
  assert.equal((await update('两行\n内容', 1)).status, 400)
  await post({ text: '同一作品的另一条分享' }, api)
  const next = await done(read)
  assert.equal(next.reused, true)
  assert.equal(calls, 1)
  const updated = await read(api + '/' + id)
  assert.equal(updated.segments[0].original, '开头说的问题')
  assert.equal(updated.spoken_text, '校对后的开场\n这里给出答案')
  assert.equal(updated.body_text, page.desc)
  assert.equal((await read()).revision, 0)
})

test('file: local only, serial execution, same bytes reuse; invalid input and cross-origin blocked', async (t) => {
  const gate = Promise.withResolvers()
  const { url, read } = await fixture(
    t,
    () => assert.fail('no network needed'),
    async (file) => {
      assert.equal(await readFile(file, 'utf8'), 'synthetic')
      await gate.promise
      return sample()
    },
  )
  assert.equal((await upload(url, '../bad.wav')).status, 400)
  assert.equal((await upload(url, 'bad.m3u8')).status, 400)
  assert.equal((await upload(url, 'empty.wav', '')).status, 413)
  assert.equal(
    (await fetch(url + api, { method: 'POST', headers: { Origin: 'https://example.org' } })).status,
    403,
  )
  assert.equal((await upload(url, '访谈.mp4')).status, 202)
  assert.equal((await upload(url, '重复.mov')).status, 409)
  gate.resolve()
  const first = await done(read)
  assert.equal((await read(api + '/' + first.id)).title, '访谈.mp4')
  await upload(url, '改名.mp4')
  const second = await done(read)
  assert.equal(second.id, first.id)
  assert.equal(second.reused, true)
  assert.equal((await read(api)).items.length, 1)
})

test('no speech and unavailable media never become a successful transcript', async (t) => {
  let path
  const { post, read } = await fixture(
    t,
    (job) => (job.text === '仅图文' ? { ...page, video_list: [] } : media(job)),
    (file) => {
      path = file
      throw Object.assign(Error('无音轨'), { status: 422, code: 'NO_AUDIO' })
    },
  )
  await post({ text: '仅图文' }, api)
  const partial = await done(read)
  assert.equal(partial.metadata.body_text, page.desc)
  assert.match(partial.error, /没有公开/)
  await post({ text: '无音轨' }, api)
  assert.equal((await done(read)).code, 'NO_AUDIO')
  await assert.rejects(readFile(path), { code: 'ENOENT' })
  assert.deepEqual((await read(api)).items, [])
})

test('browser: submit, review, mark quotes, export SRT, open topic editor and save only on confirmation', async (t) => {
  const { url, read } = await fixture(t, media, sample)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(6000)
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  await p.goto(url + '/#breakdowns')
  await p.getByLabel('分享链接').fill('合成分享文字')
  await click('提取口播')
  await p.getByText('开头说的问题', { exact: true }).waitFor()
  await p.locator('.ref-body summary').click()
  await p.getByText(page.desc, { exact: true }).waitFor()
  await p.getByTitle('校对这句话').first().click()
  await p.getByLabel('校对片段').fill('校对后的问题')
  await click('保存校对')
  await p.getByText('已校对', { exact: true }).waitFor()
  await p.getByTitle('标记为拆解证据').first().click()
  await p.getByLabel('搜索口播').fill('答案')
  assert.equal(await p.locator('.ref-list li').count(), 1)
  const downloading = p.waitForEvent('download')
  await click('SRT')
  const srt = await readFile(await (await downloading).path(), 'utf8')
  assert.match(srt, /00:00:00,100 --> 00:00:01,500\n校对后的问题/)
  assert.match(srt, /00:00:02,250 --> 00:00:04,000/)
  await click('创意复刻')
  await p.getByLabel('拆解笔记').fill('用自己的素材验证')
  await click('拟选题')
  assert.equal((await read()).revision, 0)
  assert.equal(await p.locator('[name=kind]').inputValue(), '爆款拆解')
  assert.equal(await p.locator('[name=source]').inputValue(), page.source)
  assert.match(await p.locator('[name=evidence]').inputValue(), /00:00\.1　校对后的问题/)
  await click('保存选题')
  await p.getByText('选题已保存', { exact: true }).waitFor()
  assert.equal((await read()).topics[0].title, '创意复刻｜一条测试片')
  await p.goto(url + '/#topics')
  await p.getByText('创意复刻｜一条测试片', { exact: true }).click()
  await p.getByRole('link', { name: '查看口播时间轴' }).click()
  await p.getByTitle('移除标记').waitFor()
  assert.equal(await p.getByLabel('拆解笔记').inputValue(), '用自己的素材验证')
  await p.setViewportSize({ width: 375, height: 800 })
  assert.ok(await p.evaluate(() => document.body.scrollWidth <= window.innerWidth))
  assert.deepEqual(errors, [])
})
