import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { fixture } from './fixture.mjs'

test('H3 preset checks dimensions and missing mark, lists saved repairs and reuses them', async (t) => {
  const { url, dir, root, prefix, read } = await fixture(t)
  const source = join(root, 'demo.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    prefix + '.mp4',
    '-t',
    '0.5',
    '-vf',
    'scale=768:1344',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-an',
    source,
  ])
  const bytes = readFileSync(source)
  const key = createHash('sha256').update(bytes).digest('hex').slice(0, 24)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1280, height: 810 } })
  p.setDefaultTimeout(12000)
  const errors = []
  p.on('pageerror', (err) => errors.push(err.message))
  await p.goto(url + '/#captions')
  const tab = p.getByRole('button', { name: '海螺 · 母图修复' })
  await tab.click()
  await p.getByText('上传海螺 H3 原片').waitFor()
  const upload = async (path) => {
    await p.locator('.caption-grid input[type=file]').setInputFiles(path)
    await p.getByRole('button', { name: '开始母图修复' }).click()
  }
  await upload(prefix + '.mp4')
  await p.getByText(/请使用海螺 H3 原片/).waitFor()
  await upload(source)
  await p.getByText(/未检测到匹配的海螺/).waitFor()
  assert.deepEqual(readdirSync(join(dir, 'hailuo')), [])
  const folder = join(dir, 'hailuo', key)
  mkdirSync(folder)
  writeFileSync(
    join(folder, 'source.json'),
    JSON.stringify({
      name: 'demo.mp4',
      created: Date.now(),
      frames: 12,
      duration: 0.5,
      audio: false,
    }),
  )
  writeFileSync(join(folder, 'clean.mp4'), bytes)
  await upload(source)
  await p.getByText(/已复用相同原片/).waitFor()
  await p.getByText('预览本次修复').click()
  await p.locator('dialog video').waitFor()
  await p.keyboard.press('Escape')
  const link = p.getByRole('link', { name: '下载 MP4' })
  const path = await link.getAttribute('href')
  assert.equal(path, '/media/h3-' + key)
  assert.deepEqual(Buffer.from(await (await fetch(url + path)).arrayBuffer()), bytes)
  assert.equal((await read()).assets.filter((x) => x.preset === 'moli-hailuo').length, 1)
  await p.setViewportSize({ width: 390, height: 810 })
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  )
  await p.getByRole('button', { name: '480P 增强与字幕' }).click()
  await p.getByText('上传 480P 原片').waitFor()
  assert.deepEqual(errors, [])
})
