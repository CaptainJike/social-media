import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'

function temp(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'studio smoke-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function start(t, dir) {
  const app = server(dir, { online: async () => false })
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  async function stop() {
    if (!app.listening) return
    await new Promise((ok) => {
      app.close(ok)
      // Chrome can keep a speculative socket open until the browser teardown hook.
      app.closeAllConnections()
    })
  }
  t.after(stop)
  const url = 'http://127.0.0.1:' + app.address().port + '/'
  const base = (await fetch(url)).url
  const read = () => get(base + 'api/state')
  return { url, base, read, stop }
}
function sample(root) {
  const path = join(root, 'city.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=320x180:d=1:r=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=550:duration=1',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    path,
  ])
  return path
}
async function get(url) {
  const r = await fetch(url)
  assert.equal(r.status, 200)
  return r.json()
}
const post = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
async function pageFor(t, base) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1340, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(20000)
  await page.goto(base)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const shown = (name) =>
    page.getByText(name, { exact: true }).filter({ visible: true }).first().waitFor()
  return { page, click, shown, errors }
}
// A single-select must reserve room for the same inset chevron in dialogs,
// page toolbars and the subtitle editor's shadow root.
async function checkSelects(selectors, count) {
  await selectors.first().waitFor()
  const boxes = await selectors.evaluateAll((fields) =>
    fields.map((field) => {
      const css = getComputedStyle(field)
      const { left, right, height, width } = field.getBoundingClientRect()
      return {
        left,
        right,
        height,
        width,
        viewport: innerWidth,
        appearance: css.appearance,
        icon: css.backgroundImage,
        position: css.backgroundPosition,
        padding: parseFloat(css.paddingInlineEnd),
      }
    }),
  )
  assert.equal(boxes.length, count)
  for (const box of boxes) {
    assert.equal(box.appearance, 'none')
    assert.match(box.icon, /image\/svg\+xml/)
    assert.equal(box.position, 'calc(100% - 14px) 50%')
    assert(box.padding >= 38 && box.left >= 0 && box.right <= box.viewport)
    assert([36, 40].includes(box.height))
  }
  return boxes
}

test('browser: independent library MP4 to caption draft, assign without copying, edit card, approve, back up and reopen', async (t) => {
  const root = temp(t),
    video = sample(root),
    data = join(root, 'workspace')
  const { url, base, read, stop } = await start(t, data)
  const { page: p, click, shown, errors } = await pageFor(t, base)
  for (const width of [1280, 390, 320]) {
    await p.setViewportSize({ width, height: 900 })
    await p.goto(base + '#projects/missing')
    await shown('当前账号没有这个项目')
    await p.getByText('返回项目列表', { exact: true }).click()
    await p.goto(base + '#review/missing')
    await shown('这个版本已移动或发生变化。')
    await p.getByText('返回审片室', { exact: true }).click()
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
  }
  await p.setViewportSize({ width: 1340, height: 900 })
  await p.goto(base + '#review')
  await shown('去选题池')
  assert.doesNotMatch(await p.locator('body').innerText(), /OpenTV|Codex/)
  await p.goto(base + '#topics')
  await click('新建选题')
  await checkSelects(p.locator('dialog select[name=kind]'), 1)
  const close = p.getByRole('button', { name: '关闭', exact: true })
  const button = await close.boundingBox()
  const icon = await close.locator('svg').boundingBox()
  assert.equal(button.width, button.height)
  assert(button.width >= 36)
  for (const [axis, length] of [
    ['x', 'width'],
    ['y', 'height'],
  ]) {
    assert.equal(icon[axis] + icon[length] / 2, button[axis] + button[length] / 2)
  }
  await p.locator('[name=title]').fill('城市风景')
  await click('保存选题')
  await click('选这条')
  await click('确认选题')
  await shown('更新进度')
  assert.doesNotMatch(await p.locator('.detail').innerText(), /Codex|OpenTV/)
  const { account, episodes } = await read()
  await p.goto(base + '#assets')
  await p.locator('input[type=file]').setInputFiles(video)
  await p.getByText('city.mp4', { exact: true }).first().click()
  await p.getByRole('link', { name: '带入视频增强与字幕' }).click()
  await p.locator('.caption-drop strong').filter({ hasText: 'city.mp4' }).waitFor()
  const selectors = p.locator('.caption-import select')
  for (const width of [390, 1340]) {
    await p.setViewportSize({ width, height: 900 })
    const boxes = await checkSelects(selectors, 4)
    if (width === 390) for (const box of boxes) assert.equal(box.right, boxes[0].right)
  }
  await p.emulateMedia({ forcedColors: 'active' })
  const native = await selectors.first().evaluate((el) => {
    const css = getComputedStyle(el)
    return [css.appearance, css.backgroundImage]
  })
  assert.deepEqual(native, ['auto', 'none'])
  await p.emulateMedia({ forcedColors: 'none' })
  await p.getByLabel('输出画幅').selectOption('source')
  await p.getByLabel('识别语言').selectOption('auto')
  const sent = p.waitForRequest((r) => r.url().endsWith('/api/captions/process'))
  await click('准备底片并编辑字幕')
  const req = await sent
  assert.equal(req.headers()['x-asset-id'], (await read()).assets[0].id)
  assert.ok(req.postDataBuffer().length < readFileSync(video).length)
  await p.locator('#silent').click()
  await shown('已保存到本机')
  await p.reload()
  await shown('撤销本段无字')
  await p.locator('#text').fill('城市微光')
  await shown('320 × 180')
  await shown('已保存到本机')
  assert.equal(await p.locator('#overlay').evaluate((el) => el.width), 320)
  for (const width of [320, 390, 681, 981, 1340]) {
    await p.setViewportSize({ width, height: 900 })
    const [project] = await checkSelects(p.getByLabel('成片所属项目'), 1)
    assert(project.width >= (width <= 390 ? 200 : 140))
    const time = await p.locator('#time').boundingBox()
    const prev = await p.locator('#prev').boundingBox()
    assert(time.x + time.width < prev.x)
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
  }
  await p.locator('#export').click()
  await p.getByText('查看导出记录', { exact: true }).click()
  await click('归入项目')
  const [original] = (await read()).captionVersions
  assert.equal(original.episodeId, null)
  const src = join(data, 'accounts', account.id, 'renders', original.key, 'preview.mp4')
  const before = readFileSync(src)
  await click('归入并审片')
  await p.waitForURL('**/#review/' + original.key)
  await checkSelects(p.getByLabel('审片版本'), 1)
  assert.equal((await read()).captionVersions[0].episodeId, episodes[0].id)
  assert.deepEqual(readFileSync(src), before)
  await click('确认定稿')
  await shown('已定稿')
  await click('编辑信息卡')
  await click('在此添加')
  await p.getByPlaceholder('例如　视频时长').fill('城市')
  await p.getByPlaceholder('例如　5 秒').fill('夜色')
  const saved = p.waitForResponse((r) => r.url().endsWith('/api/render'))
  await click('另存为新版本')
  const r = await saved
  const body = await r.json()
  assert.equal(r.status(), 200, body.error)
  await p.waitForURL('**/#review/' + body.id)
  await click('确认定稿')
  await shown('已定稿')
  const s = await read()
  const result = s.captionVersions.find((v) => v.key === body.id)
  assert.deepEqual(
    [result.width, result.height, result.frames, result.audio, result.episodeId],
    [320, 180, 12, true, episodes[0].id],
  )
  assert.equal(s.reviews.filter((r) => r.result === '通过').length, 2)
  assert.equal(s.projects.length, 0)
  assert.deepEqual(s.concat, [])
  assert.deepEqual(readFileSync(src), before)
  assert.deepEqual(
    Buffer.from(await (await fetch(new URL(s.assets[0].url, url))).arrayBuffer()),
    readFileSync(video),
  )
  const b = await (await post(url + 'api/accounts', { name: '另一个账号' })).json()
  const other = url + 'w/' + b.id + '/api/'
  assert.equal(
    (
      await fetch(other + 'captions/process', {
        method: 'POST',
        headers: { 'X-Asset-ID': s.assets[0].id },
      })
    ).status,
    404,
  )
  assert.equal(
    (
      await post(other + 'action', {
        type: 'attach',
        episode: episodes[0].id,
        version: original.key,
        revision: 0,
      })
    ).status,
    400,
  )
  assert.equal(
    (await post(other + 'render', { episode: episodes[0].id, source: original.key, cards: [] }))
      .status,
    400,
  )
  assert.equal(
    (
      await post(base + 'api/action', {
        type: 'attach',
        episode: episodes[0].id,
        version: original.key,
        revision: s.revision,
      })
    ).status,
    400,
  )
  await p.close()
  assert.deepEqual(errors, [])
  await stop()
  const copy = join(root, 'copy'),
    restored = join(root, 'restored')
  backup(data, account.id, copy)
  restore(restored, copy)
  const reopened = await start(t, restored)
  const after = await reopened.read()
  assert.equal(after.captionVersions.length, 2)
  assert(after.captionVersions.every((x) => x.episodeId === episodes[0].id))
  assert.deepEqual(after.reviews, s.reviews)
  assert.equal(
    (await get(reopened.base + 'api/captions/drafts/' + original.draft)).cues[0].text,
    '城市微光',
  )
})
test('browser: choose and remove integrations, edit content rules and record a 48 h observation', async (t) => {
  const root = temp(t)
  const { base, read } = await start(t, join(root, 'data'))
  const { page: p, click, shown, errors } = await pageFor(t, base)
  const library = join(root, 'project folder'),
    dir = join(library, 'one'),
    cut = join(root, 'timeline')
  mkdirSync(dir, { recursive: true })
  mkdirSync(cut)
  writeFileSync(
    join(dir, 'project.json'),
    JSON.stringify({
      id: 'sample',
      name: '公园',
      canvases: [{ id: 'first', file: 'canvas.json' }],
    }),
  )
  writeFileSync(join(dir, 'canvas.json'), '{"nodes":[],"edges":[]}')
  writeFileSync(join(cut, 'concat.json'), '{"name":"外部样片","video":{"width":320,"height":180}}')
  writeFileSync(
    join(cut, 'project.concat'),
    '{"concat-project":1,"lanes":{"first":{}},"items":{"a":{}}}',
  )
  await click('切换或管理账号')
  await click('集成管理')
  for (const [name, path] of [
    ['OpenTV', library],
    ['Concat', cut],
  ]) {
    await click('关联 ' + name)
    const location = p.locator('.integration input:not([type])').first()
    await location.fill(join(root, 'missing'))
    await click('检查路径')
    await p.locator('dialog').getByRole('alert').filter({ hasText: '未找到路径' }).waitFor()
    await location.fill(path)
    await click('检查路径')
    await shown('工程文件检查通过，可以关联。')
    await click('确认关联')
    await shown(path.endsWith('timeline') ? '已关联 1 个' : '文件可用 · 服务离线')
  }
  await click('启用 Codex')
  await shown('停用 Codex')
  await p.setViewportSize({ width: 390, height: 844 })
  assert(await p.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  await click('停用 Codex')
  await shown('启用 Codex')
  for (const name of ['OpenTV', 'Concat']) {
    const box = p.locator('.integration').filter({ has: p.getByText(name, { exact: true }) })
    await box.getByRole('button', { name: '解除', exact: true }).click()
    await click('确认解除')
    await shown('关联 ' + name)
  }
  await click('创作规则')
  await p.getByLabel('栏目（逗号分隔）').fill('旅拍，风景')
  await p.getByLabel('单期默认预算').fill('0')
  await checkSelects(p.getByLabel('默认画幅'), 1)
  await p.getByLabel('默认画幅').selectOption('square')
  await click('保存创作规则')
  await shown('已保存至当前账号')
  assert.deepEqual((await read()).options.kinds, ['旅拍', '风景'])
  await click('关闭')
  await p.setViewportSize({ width: 1280, height: 900 })
  await p.reload()
  await click('新建选题')
  assert.equal(await p.locator('[name=kind]').inputValue(), '旅拍')
  assert.equal(await p.locator('[name=budget]').inputValue(), '0')
  await p.locator('[name=title]').fill('旅拍样例')
  await click('保存选题')
  await click('选这条')
  await click('确认选题')
  await shown('更新进度')
  await p.goto(base + '#report')
  await click('记录数据')
  const field = (k) => p.locator('[name=' + k + ']')
  await checkSelects(p.getByLabel('筛选项目'), 1)
  await checkSelects(p.locator('dialog select'), 2)
  await field('window').selectOption('48h')
  await p.getByText('账号粉丝总数', { exact: true }).click()
  for (const [key, value] of Object.entries({
    url: 'https://example.org/demo',
    startTotal: '80',
    endTotal: '79',
    startAt: '2026-01-01T00:00',
    endAt: '2026-01-03T00:00',
    followers: '2',
  }))
    await field(key).fill(value)
  await click('保存')
  await shown('-1')
  await shown('实测 48 小时')
  assert.equal((await read()).metrics[0].followers, 2)
  assert.deepEqual(errors, [])
})

test('home resumes the running project only for its own account and follows saved ideas', async (t) => {
  const root = temp(t)
  const { base, url, read, stop } = await start(t, join(root, 'data'))
  const { page, click, shown, errors } = await pageFor(t, base)
  const action = page.locator('.skyline a.primary')
  const title = '周末的第一条短片'
  await click('新建选题')
  await page.locator('[name=title]').fill(title)
  await click('保存选题')
  await page.goto(base + '#home')
  await shown('查看选题')
  await action.click()
  await click('确认选题')
  await page.locator('summary').filter({ hasText: '环节计时' }).click()
  await page.getByLabel('当前工作环节').selectOption('剪辑')
  await click('开始计时')
  await shown('结束计时')
  const id = (await read()).episodes[0].id
  const other = await (await post(url + 'api/accounts', { name: '另一频道' })).json()
  await page.goto(url + 'w/' + other.id + '/')
  await shown('制作第一条视频')
  assert.equal(await action.count(), 0)
  assert.ok(!(await page.locator('main').innerText()).includes(title))
  await stop()
  const restarted = await start(t, join(root, 'data'))
  await page.goto(restarted.base)
  await shown('剪辑计时中 · ' + title)
  assert.equal(await action.getAttribute('href'), '#projects/' + id)
  await action.click()
  await click('结束计时')
  await page.locator('summary').filter({ hasText: '环节计时 · 累计' }).waitFor()
  assert.ok((await restarted.read()).production.sessions[0].ended)
  await page.goto(restarted.base + '#home')
  await shown('继续制作 · ' + title)
  assert.equal(await action.getAttribute('href'), '#projects/' + id)
  assert.deepEqual(errors, [])
})

test('first project: reuse topic video, split manual captions, revise at a note and accept only the latest version', async (t) => {
  const root = temp(t),
    video = sample(root)
  const { base, read } = await start(t, join(root, 'data'))
  const { page: p, click, shown, errors } = await pageFor(t, base)
  const link = (name) => p.getByRole('link', { name, exact: true }).click()
  await shown('制作第一条视频')
  await p.goto(base + '#assets')
  await p.locator('input[type=file]').setInputFiles(video)
  await shown('city.mp4')
  const asset = (await read()).assets[0]
  await p.goto(base + '#home')
  await click('新建选题')
  await p.locator('[name=title]').fill('新手第一期')
  await p.locator('[name=asset]').selectOption(asset.id)
  await click('保存并创建项目')
  await shown('更新进度')
  const state = await read()
  assert.equal(state.topics.length, 1)
  assert.equal(state.episodes.length, 1)
  assert.equal(state.topics[0].status, '已选')
  assert.equal(state.episodes[0].topic, state.topics[0].id)
  assert.equal(state.revision, 1)
  await link('带入选题视频')
  await shown('当前画幅会在上下补黑边')
  assert.equal(await p.getByLabel('成片归属').inputValue(), state.episodes[0].id)
  await click('改为跟随原片')
  await click('准备底片并编辑字幕')
  const text = p.locator('#text')
  await text.fill('开头')
  await p.locator('#seek').press('Home')
  for (let i = 0; i < 5; i++) await p.locator('#seek').press('PageUp')
  await click('在此分句')
  await shown('2 句')
  await text.fill('结束')
  await click('上一句')
  await click('合并下句')
  await shown('1 句')
  assert.equal(await text.inputValue(), '开头结束')
  await click('撤销')
  await shown('2 句')
  await shown('已保存到本机')
  await p.reload()
  await shown('2 句')
  const exportAndReview = async () => {
    await click('确认导出')
    await link('进入审片室')
    await shown('确认定稿')
    assert.equal(await p.locator('.reviewbody .warn').count(), 0)
    return (await read()).captionVersions[0]
  }
  const first = await exportAndReview()
  assert.equal(first.episodeId, state.episodes[0].id)
  const path = base + 'api/captions/drafts/' + first.draft
  const doc = await get(path)
  assert.equal(doc.manual, true)
  assert.equal(doc.original.length, 1)
  assert.equal(doc.original[0].text, '')
  assert.deepEqual(
    doc.cues.map((x) => [x.start, x.end, x.text]),
    [
      [0, 0.5, '开头'],
      [0.5, 1, '结束'],
    ],
  )
  const [a, b] = doc.cues
  for (const cues of [
    [],
    [a],
    [{ ...a, end: 0.6 }, b],
    [a, { ...b, start: 0.6 }],
    [a, { ...b, end: 1.1 }],
    [
      { ...a, end: 0.1 },
      { ...b, start: 0.1 },
    ],
  ]) {
    const res = await fetch(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...doc, cues }),
    })
    assert.equal(res.status, 400)
  }
  assert.equal((await get(path)).rev, doc.rev)
  await click('字幕时间轴')
  await p.locator('.cue').last().click()
  await click('修改笔记')
  await p.locator('.comment textarea').fill('第二句点题')
  await click('添加笔记')
  await shown('第二句点题')
  assert(await p.getByRole('button', { name: '确认定稿' }).isDisabled())
  await click('需修改')
  await shown('重新审片')
  await link('编辑字幕')
  await shown('待处理的修改笔记')
  await p.locator('#text:enabled').waitFor()
  assert.equal(await text.inputValue(), '结束')
  assert.equal(await p.locator('#seek').inputValue(), '0.5')
  await text.fill('第一期结束')
  const second = await exportAndReview()
  assert.notEqual(first.key, second.key)
  assert.match(second.cues, /00:00:00,500 --> 00:00:01,000\s+第一期结束/)
  assert.equal(await p.locator('.past-notes').count(), 1)
  await p.waitForFunction(() => document.querySelector('.screen video')?.videoWidth > 0)
  for (const width of [390, 744, 910, 1280]) {
    await p.setViewportSize({ width, height: 768 })
    assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
  }
  assert(
    await p
      .locator('.screen video')
      .evaluate((el) => el.clientHeight - (el.clientWidth * el.videoHeight) / el.videoWidth >= 60),
  )
  await click('确认定稿')
  await shown('已定稿')
  await link('返回项目')
  await shown('查看已定稿成片')
  await p.goto(base + '#home')
  await p.reload()
  await shown('已定稿')
  assert.equal(await p.locator('.hero').getAttribute('href'), '#review/' + second.key)
  assert.equal(await p.locator('a[href="#review"] b').count(), 0)
  const after = await read()
  assert.equal(after.captionVersions.find((x) => x.key === first.key).cues, first.cues)
  assert.equal(after.notes[0].version, first.key)
  assert.equal(after.notes[0].resolved, false)
  assert.deepEqual(
    after.reviews.map((x) => x.result),
    ['通过', '需修改'],
  )
  assert.deepEqual(errors, [])
})

async function complete(url) {
  for (let i = 0; i < 300; i++) {
    const item = await get(url)
    if (item.status !== 'processing') {
      assert.equal(item.status, 'done', item.error)
      return item
    }
    await wait(100)
  }
  assert.fail('job timed out')
}
test('render profiles separate draft caches and preserve duration, audio, cues and dimensions', async (t) => {
  const root = temp(t),
    video = sample(root)
  const { base, read } = await start(t, join(root, 'data'))
  const api = base + 'api/captions/'
  const keys = new Set()
  const silent = join(root, 'silent.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-an', '-c:v', 'copy', silent])
  for (const [ratio, w, h, audio = true] of [
    ['horizontal', 1920, 1080],
    ['square', 1080, 1080],
    ['vertical', 1080, 1920],
    ['source', 320, 180, false],
  ]) {
    const form = new FormData()
    form.append('preset', 'standard')
    form.append('ratio', ratio)
    form.append('video', new Blob([readFileSync(audio ? video : silent)]), 'same.mp4')
    const job = await (await fetch(api + 'process', { method: 'POST', body: form })).json()
    const { draft } = await complete(api + 'status/' + job.id)
    keys.add(draft)
    const path = api + 'drafts/' + draft
    const d = await get(path)
    assert.deepEqual([d.width, d.height], [w, h])
    d.cues[0].text = '样片'
    const save = await (
      await fetch(path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(d),
      })
    ).json()
    const result = await (await post(path + '/export', { rev: save.rev })).json()
    const { version } = await complete(api + 'drafts/export/' + result.token)
    const row = (await read()).captionVersions.find((v) => v.key === version)
    assert.deepEqual(
      [row.width, row.height, row.frames, row.audio, row.duration],
      [w, h, 12, audio, 1],
    )
    assert.match(row.cues, /样片/)
  }
  assert.equal(keys.size, 4)
})

test('browser: a script becomes ordered, editable shots and a reviewable movie without opening external tools', async (t) => {
  const root = temp(t)
  const video = sample(root)
  const { base, read } = await start(t, join(root, 'data'))
  const { page: p, shown, click, errors } = await pageFor(t, base)
  const external = []
  p.on('request', (r) => {
    if (r.url().endsWith('/api/editors')) external.push(r.url())
  })
  await click('新建选题')
  await p.locator('[name=title]').fill('城市剪影')
  await p.getByText('补充开场、受众与来源', { exact: true }).click()
  await p.locator('[name=hook]').fill('走进街道。')
  await click('保存并创建项目')
  await p.getByRole('link', { name: '脚本与分镜' }).click()
  const script = p.getByLabel('脚本正文')
  assert.equal(await script.inputValue(), '走进街道。')
  await script.fill('走进街道。看天空！')
  await click('拆成分镜')
  await p.getByLabel('画面说明').fill('低角度')
  const actionHeights = await p
    .locator('.story-head > :is(.btn,button)')
    .evaluateAll((actions) => actions.map((el) => el.offsetHeight))
  assert.deepEqual(actionHeights, [40, 40])
  await p.getByLabel('剪辑画幅').selectOption('source')
  await p.getByLabel('镜头时长（秒）').fill('0.5')
  await p.locator('.story-media input[type=file]').setInputFiles(video)
  await p.locator('.story-preview video').waitFor()
  await click('镜头 2')
  await p.getByLabel('选择画面素材').selectOption({ label: '素材库 · city.mp4' })
  await p.getByLabel('镜头时长（秒）').fill('0.5')
  await p.getByLabel('素材入点（秒）').fill('0.5')
  await click('上移')
  assert.equal(await script.inputValue(), '看天空！\n走进街道。')
  await click('保存分镜')
  await shown('脚本与分镜已保存')
  await p.reload()
  await shown('已保存 · 第 1 版')
  assert.equal(await p.getByLabel('素材入点（秒）').inputValue(), '0.5')
  await click('镜头 2')
  assert.equal(await p.getByLabel('画面说明').inputValue(), '低角度')
  await script.fill('新内容')
  assert(await p.getByRole('button', { name: '生成剪辑并校对字幕' }).isDisabled())
  await click('还原镜头台词')
  for (const width of [320, 745, 1280]) {
    await p.setViewportSize({ width, height: 800 })
    assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
  }
  await click('生成剪辑并校对字幕')
  await p.locator('#text:enabled').waitFor()
  assert.equal(await p.locator('#text').inputValue(), '看天空！')
  await click('确认导出')
  await p.getByRole('link', { name: '进入审片室' }).click()
  await click('确认定稿')
  await shown('此版已定稿。上传需单独确认，最终在抖音发布。')
  const state = await read()
  assert.equal(state.captionVersions[0].episodeId, state.episodes[0].id)
  assert.equal(state.captionVersions[0].frames, 30)
  assert.equal(state.reviews[0].result, '通过')
  const { nodes, edges } = await get(base + 'api/knowledge')
  const episode = state.episodes[0].id
  const board = 'board:' + episode
  assert(edges.some(([a, b]) => a === 'project:' + episode && b === board))
  assert.deepEqual(
    edges.filter(([a]) => a === board).map(([, b, label]) => [b, label]),
    [
      ['asset:' + state.assets[0].id, '第 1 镜'],
      ['asset:' + state.assets[0].id, '第 2 镜'],
    ],
  )
  assert.match(
    nodes.find((n) => n.key === 'version:' + state.captionVersions[0].key).body,
    /已定稿/,
  )
  assert.deepEqual(external, [])
  assert.deepEqual(errors, [])
})
