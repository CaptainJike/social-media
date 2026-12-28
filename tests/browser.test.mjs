import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fixture } from './fixture.mjs'
test('browser: topic, review, two local composes, fees, reporting and narrow screen', async (t) => {
  const { url, read, dir, prefix } = await fixture(t)
  const raw = readFileSync(prefix + '.mp4')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 810 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5500)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator('[name="' + name + '"]')
  const click = (name) => button(name).click()
  const shown = (text) => page.getByText(text, { exact: true }).first().waitFor()
  await page.goto(url)
  await click('新建选题')
  await field('title').fill('测试选题：空值与来源')
  await field('source').fill('https://example.org')
  await click('保存选题')
  await shown('测试选题：空值与来源')
  await button('选这条').first().click()
  await click('确认选题')
  await shown('复制接续说明')
  await page.reload()
  await shown('测试选题：空值与来源')
  assert.equal((await read('/api/queue')).episodes[0].brief.source, 'https://example.org')
  await page.goto(url + '/#topics')
  await page.route('**/api/feed', (route) =>
    route.fulfill({
      json: {
        at: Date.now(),
        items: [{ title: '离线热点', date: Date.now(), link: 'https://example.org/hot' }],
      },
    }),
  )
  await click('热点线索')
  await click('读取公开订阅')
  await click('拟选题')
  assert.equal(await field('source').inputValue(), 'https://example.org/hot')
  await click('取消')
  await page.goto(url + '/#review')
  await click('字幕已关')
  await click('字幕时间轴')
  await page.locator('.cue').first().click()
  await shown('这是一句测试')
  await click('审片意见')
  await page.getByText('口播预检与开头备选', { exact: true }).click()
  assert.match(await page.locator('.tool-fields textarea').inputValue(), /这是一句测试/)
  await page.getByText('口播预检与开头备选', { exact: true }).click()
  await page.getByPlaceholder('暂停在想改的位置，写下修改意见…').fill('卡片往左')
  await click('添加意见')
  await shown('卡片往左')
  assert.equal((await read()).notes[0].time, 0.5)
  assert(await button('通过此版').isDisabled())
  await page.getByTitle('标为已处理').click()
  await click('通过此版')
  await shown('通过')
  await click('编辑信息卡')
  await click('在此添加')
  await page.getByPlaceholder('例如　视频时长').fill('本地预览')
  await page.getByPlaceholder('例如　5 秒').fill('2 秒')
  const submit = async () => {
    const response = page.waitForResponse((r) => r.url().endsWith('/api/render'), {
      timeout: 30000,
    })
    await click('另存为新版本')
    const r = await response
    const data = await r.json()
    assert.equal(r.status(), 200, JSON.stringify(data))
    await page.waitForURL('**/#review/' + data.id)
    await page.locator('dialog').waitFor({ state: 'detached' })
    return data.id
  }
  const first = await submit()
  const file = (id) => join(dir, 'renders', id, 'preview.mp4')
  const a = (await read()).projects[0].exports[0]
  assert.equal(a.key, first)
  assert.equal(a.width, 1080)
  assert.equal(a.height, 1920)
  assert.equal(a.frames, 48)
  assert.equal(a.audio, true)
  assert.equal(a.cues, readFileSync(prefix + '.srt', 'utf8'))
  const audio = (path) =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      path,
      '-map',
      '0:a',
      '-c',
      'copy',
      '-f',
      'md5',
      '-',
    ]).toString()
  assert.equal(audio(file(first)), audio(prefix + '.mp4'))
  await click('编辑信息卡')
  await click('移除卡片')
  const second = await submit()
  const frame = (id, time) =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-ss',
      time,
      '-i',
      file(id),
      '-frames:v',
      '1',
      '-vf',
      'scale=108:192',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-',
    ])
  const diff = (time) => {
    const x = frame(first, time),
      y = frame(second, time)
    return x.reduce((sum, b, i) => sum + Math.abs(b - y[i]), 0)
  }
  assert(diff('1.0') > 1000)
  assert(diff('0.1') < 500)
  assert.equal((await read()).projects[0].exports.length, 3)
  assert.deepEqual(readFileSync(prefix + '.mp4'), raw)
  await page.goto(url + '/#fees')
  await click('对账')
  await field('actual').fill('2.50')
  await click('保存')
  await shown('已核实')
  await page.goto(url + '/#report')
  await click('记录数据')
  await field('url').fill('https://example.org/1')
  await field('plays').fill('300')
  await field('followers').fill('0')
  await click('保存')
  await shown('0.00')
  const m = (await read()).metrics[0]
  assert.equal(m.retention, null)
  assert.equal(m.followers, 0)
  // Exercise new navigation entries too. Wait for the active page instead of a timer.
  const routes = await page.locator('nav a').evaluateAll((links) => links.map((a) => a.hash))
  assert(routes.length >= 9)
  for (const hash of routes) {
    await page.goto(url + '/' + hash)
    await page
      .locator('nav a[aria-current="page"][href="' + hash + '"]')
      .waitFor({ state: 'attached' })
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      const layout = await page.evaluate(() => {
        const visible = (selector) =>
          [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility())
        return {
          fits: document.documentElement.scrollWidth <= innerWidth,
          icons: visible('.icon').every(
            (el) =>
              el.clientWidth === el.clientHeight &&
              el.clientHeight >= 36 &&
              el.getAttribute('aria-label') &&
              el.querySelector('svg')?.getBoundingClientRect().width === 18,
          ),
          selects: visible('select:not([multiple]):not([size])').every((el) => {
            const css = getComputedStyle(el)
            return css.appearance === 'none' && parseFloat(css.paddingInlineEnd) >= 38
          }),
        }
      })
      assert.deepEqual(layout, { fits: true, icons: true, selects: true }, hash + ' at ' + width)
    }
  }
  assert.deepEqual(errors, [])
})
