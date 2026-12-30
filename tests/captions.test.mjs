import { chromePage } from './helpers.mjs'
import { openDatabase, transaction } from '../storage/database.mjs'
import { importDraft } from '../storage/import-draft.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { fixture } from './fixture.mjs'

test('workbench owns upload, editing, export, review and draft reuse', async (t) => {
  const { url, root, dir, read, prefix, post } = await fixture(t)
  const source = join(root, 'test-input.mp4')
  function scale(out, width, height) {
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      prefix + '.mp4',
      '-vf',
      'scale=' + width + ':' + height,
      '-c:a',
      'copy',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      out,
    ])
  }
  scale(source, 480, 854)
  const key = createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 24)
  const folder = join(dir, 'drafts', key)
  mkdirSync(folder, { recursive: true })
  const master = join(folder, 'clean.mp4')
  scale(master, 1080, 1920)
  const bytes = readFileSync(master)
  const cues = [{ text: '自动子幕', start: 0, end: 1.98, keys: [] }]
  const db = openDatabase(dir)
  transaction(db, () =>
    importDraft(db, {
      id: key,
      name: 'test-input.mp4',
      rev: 1,
      updated: Date.now() / 1000,
      duration: 2,
      cues,
      original: cues,
      style: { x: 496, y: 1651, size: 100, color: '#6cfaff' },
    }),
  )
  db.close()
  const response = await fetch(url + '/api/captions/drafts/' + key + '/video', {
    headers: { Range: 'bytes=0-27' },
  })
  assert.equal(response.status, 206)
  assert.equal((await response.arrayBuffer()).byteLength, 28)
  assert.equal((await fetch(url + '/api/captions/process-image', { method: 'POST' })).status, 404)
  assert.equal(
    (await fetch(url + '/api/captions/jobs', { headers: { Origin: 'https://example.org' } }))
      .status,
    403,
  )
  const p = await chromePage(t, 1280, 800)
  p.setDefaultTimeout(10000)
  const errors = []
  p.on('request', (request) => {
    if (!request.url().startsWith(url + '/')) errors.push(request.url())
  })
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(url + '/#projects/fixture-episode')
  await p.locator('.detail [href="#captions/fixture-episode"]').click()
  await p.locator('.caption-grid input[type=file]').setInputFiles(source)
  await p.getByText('准备底片并编辑字幕', { exact: true }).click()
  await p.waitForURL(url + '/#captions/fixture-episode/' + key)
  await p.locator('#text').fill('自动字幕')
  await p.locator('#text').evaluate((el) => {
    el.setSelectionRange(2, 4)
    el.dispatchEvent(new Event('select'))
  })
  await p.locator('#mark').click()
  await p.locator('#size').press('ArrowRight')
  await p.locator('#undo').dblclick()
  assert.equal(await p.locator('.chip').count(), 0)
  assert.equal(await p.locator('#size').inputValue(), '100')
  await p.locator('#redo').dblclick()
  await p.getByText('已保存到本机', { exact: true }).waitFor()
  await p.reload()
  await p.locator('.line').first().waitFor()
  assert.equal(await p.locator('#text').inputValue(), '自动字幕')
  assert.equal(await p.locator('#split').isVisible(), false)
  const path = url + '/api/captions/drafts/' + key
  const saved = await (await fetch(path)).json()
  assert.equal(saved.manual, false)
  const shifted = await fetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...saved, cues: saved.cues.map((c) => ({ ...c, end: c.end + 0.01 })) }),
  })
  assert.equal(shifted.status, 400)
  assert.match((await shifted.json()).error, /时间轴/)
  assert.equal(await p.locator('#size').inputValue(), '101')
  assert.equal(await p.locator('.chip button').first().innerText(), '字幕')
  assert.equal(await p.getByLabel('成片所属项目').inputValue(), 'fixture-episode')
  assert.equal(existsSync(join(dir, 'renders')), false)
  await p.locator('#export').click()
  await p.getByText('进入审片室', { exact: true }).click()
  await p.getByText('已嵌入 HUD 字幕', { exact: true }).waitFor()
  const state = await read()
  const [v] = state.captionVersions
  assert.equal(v.episodeId, 'fixture-episode')
  assert.equal(v.draft, key)
  assert.equal(v.frames, 48)
  assert.equal(v.audio, true)
  assert.equal(v.width, 1080)
  assert.equal(v.height, 1920)
  assert.equal(p.url(), url + '/#review/' + v.key)
  assert((await (await fetch(url + v.srt)).text()).includes('自动字幕'))
  assert((await (await fetch(url + v.csv)).text()).includes('字幕,自动字幕'))
  assert.equal(
    (
      await post({
        type: 'note',
        version: v.key,
        time: 0.1,
        text: 'check',
        episode: 'fixture-episode',
        revision: state.revision,
      })
    ).status,
    200,
  )
  await p.getByText('编辑字幕', { exact: true }).click()
  await p.waitForURL(url + '/#captions/fixture-episode/' + key)
  await p.locator('#back').click()
  await p.getByText('去审片', { exact: true }).waitFor()
  assert.deepEqual(readFileSync(master), bytes)
  assert.deepEqual(errors, [])
})
