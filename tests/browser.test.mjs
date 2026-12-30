import { checkLayout, controls, chromePage } from './helpers.mjs'
import test from 'node:test'
import assert, { deepEqual, equal, match } from 'node:assert/strict'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { openDatabase } from '../storage/database.mjs'
import { fixture } from './fixture.mjs'

test('browser: motion follows real counts and selections and respects reduced motion', async (t) => {
  const { url, read, post } = await fixture(t)
  const initial = await read()
  for (let i = initial.topics.length; i < 9; i++) {
    const response = await post({
      type: 'topic', title: '合成选题' + i, budget: 0, kind: initial.topics[0].kind,
      revision: initial.revision + i - initial.topics.length,
    })
    equal(response.status, 200)
  }
  const page = await chromePage(t, 1280, 844)
  const { button, click, field } = controls(page)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(5000)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(url)
  const count = (n) => page.getByRole('link', { name: '候选选题 ' + n, exact: true }).waitFor()
  await count(9)
  const counter = page.locator('.overview-stats number-flow-react').first()
  const watchRolls = () => counter.evaluate((el) => {
    window.rolls = 0
    el.addEventListener('animationsstart', () => window.rolls++)
  })
  await watchRolls()
  await click('新建选题')
  const dialog = page.locator('dialog[open]')
  const animation = (locator) => locator.evaluate((node) => getComputedStyle(node).animationName)
  assert((await animation(dialog)) !== 'none')
  await field('title').fill('合成的第十个选题')
  await click('保存选题')
  await count(10)
  equal(await page.evaluate(() => window.rolls), 1)
  const resume = Promise.withResolvers()
  await page.route('**/api/state?view=desk', async (route) => {
    await resume.promise
    await route.continue()
  }, { times: 1 })
  const sync = button('同步本地项目')
  await click('同步本地项目')
  try {
    equal(await sync.getAttribute('aria-busy'), 'true')
    assert(await sync.isDisabled())
    assert((await animation(sync.locator('svg'))) !== 'none')
  } finally {
    resume.resolve()
  }
  await page.getByText('已同步本地项目和导出文件').waitFor()
  equal(await sync.getAttribute('aria-busy'), 'false')
  equal(await page.evaluate(() => window.rolls), 1)

  // Change direction before the first move settles. Only the decoration may travel.
  await page.locator('nav a[href="#topics"]').click()
  const tabs = page.locator('.topics .tabs')
  const switchTabs = () => tabs.evaluate(async (group) => {
    const buttons = group.querySelectorAll('[aria-pressed]')
    const animated = []
    for (const i of [2, 1]) {
      buttons[i].click()
      await new Promise(requestAnimationFrame)
      animated.push(group.querySelector('.active .selection').getAnimations().length > 0)
    }
    return animated
  })
  deepEqual(await switchTabs(), [true, true])
  await page.getByText('暂无已选选题').waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  deepEqual(await switchTabs(), [false, false])
  await click('新建选题')
  equal(await animation(dialog), 'none')
  await page.keyboard.press('Escape')
  await page.locator('nav a[href="#home"]').click()
  await count(10)
  await watchRolls()
  await page.getByRole('button', { name: '跳过' }).first().click()
  await count(9)
  equal(await page.evaluate(() => window.rolls), 0)
  equal(await animation(page.locator('.toast')), 'none')
  deepEqual(errors, [])
})

test('browser: topic, review, two local composes, fees, reporting and narrow screen', async (t) => {
  const { url, read, dir, prefix, root } = await fixture(t)
  const raw = readFileSync(prefix + '.mp4')
  const page = await chromePage(t, 1280, 810)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5500)
  const { button, click, field, exact } = controls(page)
  const shown = (text) => exact(text).first().waitFor()
  await page.goto(url)
  await button('新建选题').focus()
  await page.keyboard.press('Enter')
  await field('title').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert(await button('新建选题').evaluate((b) => b === document.activeElement))
  await click('新建选题')
  await field('title').fill('测试选题：空值与来源')
  await exact('补充开场、受众与来源').click()
  await field('source').fill('https://example.org')
  await click('保存选题')
  await shown('测试选题：空值与来源')
  await button('选这条').first().click()
  await click('确认选题')
  await shown('复制接续说明')
  await page.reload()
  await shown('测试选题：空值与来源')
  equal((await read('/api/queue')).episodes[0].brief.source, 'https://example.org')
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
  equal(await field('source').inputValue(), 'https://example.org/hot')
  await click('取消')
  await page.goto(url + '/#review')
  await click('字幕已关')
  await click('字幕时间轴')
  await page.locator('.cue').first().click()
  await shown('这是一句测试')
  await click('修改笔记')
  await exact('口播预检与开头备选').click()
  match(await page.locator('.tool-fields textarea').inputValue(), /这是一句测试/)
  await exact('口播预检与开头备选').click()
  await page.getByPlaceholder('暂停在想改的位置，记下要改什么…').fill('卡片往左')
  await click('添加笔记')
  await shown('卡片往左')
  equal((await read()).notes[0].time, 0.5)
  assert(await button('确认定稿').isDisabled())
  const resolve = page.getByTitle('标为已处理')
  for (const [width, height] of [
    [1280, 800],
    [1458, 800],
    [1440, 900],
    [390, 844],
    [320, 840],
  ]) {
    await page.setViewportSize({ width, height })
    await resolve.scrollIntoViewIfNeeded()
    await resolve.click({ trial: true, timeout: 2000 })
    await resolve.focus()
    assert(
      await resolve.evaluate((b) => {
        const { x, y, width, height } = b.getBoundingClientRect()
        return b.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }),
    )
  }
  await page.keyboard.press('Enter')
  await page.setViewportSize({ width: 1280, height: 810 })
  await click('确认定稿')
  await shown('已定稿')
  await click('编辑信息卡')
  await click('在此添加')
  await page.getByPlaceholder('例如　视频时长').fill('本地预览')
  await page.getByPlaceholder('例如　5 秒').fill('2 秒')
  const submit = async () => {
    const response = page.waitForResponse((r) => r.url().endsWith('/api/render'), {
      timeout: 30000,
    })
    await click('导出新版')
    const r = await response
    const data = await r.json()
    equal(r.status(), 200, JSON.stringify(data))
    await page.waitForURL('**/#review/' + data.id)
    await page.locator('dialog').waitFor({ state: 'detached' })
    return data.id
  }
  const first = await submit()
  const file = (id) => join(dir, 'renders', id, 'preview.mp4')
  const a = (await read()).projects[0].exports[0]
  equal(a.key, first)
  equal(a.width, 1080)
  equal(a.height, 1920)
  equal(a.frames, 48)
  equal(a.audio, true)
  equal(a.cues, readFileSync(prefix + '.srt', 'utf8'))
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
  equal(audio(file(first)), audio(prefix + '.mp4'))
  await click('编辑信息卡')
  await click('移除卡片')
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
  const before = new Map(['1.0', '0.1'].map((time) => [time, frame(first, time)]))
  const second = await submit()
  const diff = (time) => {
    const x = before.get(time),
      y = frame(second, time)
    return x.reduce((sum, b, i) => sum + Math.abs(b - y[i]), 0)
  }
  assert(diff('1.0') > 1000)
  assert(diff('0.1') < 500)
  equal((await read()).projects[0].exports.length, 2)
  deepEqual(readFileSync(prefix + '.mp4'), raw)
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
  equal(m.retention, null)
  equal(m.followers, 0)
  await click('更新')
  await field('url').fill('https://example.org/edited')
  await field('plays').fill('10000000')
  await click('保存')
  await shown('10000000')
  const corrected = (await read()).metrics
  deepEqual(
    corrected.map((x) => [x.id, x.url]),
    [[m.id, 'https://example.org/edited']],
  )
  const graph = await read('/api/knowledge')
  assert(graph.nodes.some((n) => n.kind === '费用台账' && n.body.includes('2.50 CNY')))
  assert(graph.edges.some(([a, b]) => a === 'project:' + m.episode && b === 'metric:' + m.id))
  const note = (await read()).notes[0]
  assert(graph.edges.some(([a, b]) => a === 'version:' + note.version && b === 'note:' + note.id))
  match(
    graph.nodes.find((n) => n.key === 'metric:' + m.id).body,
    /完播率 — · 作品新增关注 0/,
  )
  // Exercise new navigation entries too. Wait for the active page instead of a timer.
  const routes = await page.locator('nav a').evaluateAll((links) => links.map((a) => a.hash))
  assert(routes.includes('#atlas') && routes.includes('#knowledge'))
  assert(routes.includes('#publish'))
  equal(await page.locator('nav > a').count(), 5)
  assert(routes.length >= 12)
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
      deepEqual(layout, { fits: true, icons: true, selects: true }, hash + ' at ' + width)
    }
  }
  // A hit beyond the first batch must be searchable before scrolling.
  const db = openDatabase(dir)
  const add = db.prepare("INSERT INTO assets VALUES (?,?,'','text',?,?,?)")
  for (let i = 0; i < 40; i++) {
    const id = 'doc' + i
    writeFileSync(join(root, id + '.txt'), id)
    add.run(id, '示例' + i, id + '.txt', id, i)
  }
  db.close()
  await page.goto(url + '/#assets')
  await page.reload()
  const cards = page.locator('.assetgrid button')
  await cards.first().waitFor()
  assert((await cards.count()) < 40)
  const search = page.getByLabel('搜索素材')
  await search.fill('示例0')
  await shown('示例0')
  equal(await cards.count(), 1)
  await search.clear()
  await page.getByText('加载更多素材').scrollIntoViewIfNeeded()
  await cards.nth(15).waitFor({ state: 'attached' })
  deepEqual(errors, [])
})

test('browser: V2 scoring gates, rubric, snapshot persistence and calibration panels fit narrow screens', async (t) => {
  const { url, read, dir } = await fixture(t)
  const db = openDatabase(dir)
  db.exec(`
    INSERT INTO assets VALUES ('history', '合成记录', '', 'text', 'history.txt', 'synthetic', 0);
    INSERT INTO research_items(asset, position, collected, batch, title, source_url, grade, format,
      needs_quota, demand, emotion, headline, value, timeliness, coverage, interaction, differentiation)
    VALUES ('history', 1, '2020-01-01', '候选', '历史核实测试', 'https://example.org/history',
      'A', 'A', 1, 90, 90, 90, 90, 90, 90, 90, 90);
    WITH RECURSIVE n(x) AS (VALUES(2) UNION ALL SELECT x+1 FROM n WHERE x < 90)
    INSERT INTO research_items(asset, position, collected, batch, title)
      SELECT 'history', x, '2020-01-01', '采样', '历史采样' || x FROM n;
  `)
  db.close()
  const page = await chromePage(t, 1280, 844)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(8000)

  const { exact } = controls(page)
  const checkWidth = checkLayout(page, 844, { widths: [320, 390, 1280] })
  await page.goto(url + '/#topics')
  const samples = page.locator('.history')
  await samples.locator('summary').click()
  const search = samples.getByLabel('搜索历史选题')
  assert((await samples.locator('article').count()) < 90)
  await search.fill('历史采样90')
  await samples.getByText('历史采样90', { exact: true }).waitFor()
  equal(await samples.locator('article').count(), 1)
  await samples.locator('summary').click()
  await exact('候选评分与证据核对（V2）').click()
  await exact('试评新选题（V2）').click()
  await exact('查看各维度评分标准（V2 试行）').click()

  const card = page.locator('.scorecard')
  await card.getByLabel('选题名称').fill('门槛拦截测试')
  await card.getByLabel('原始链接或台账编号').fill('https://example.org/v2')
  await card.getByLabel('证据等级').selectOption('A')
  await card.getByLabel('消耗额度').selectOption('0')
  const dims = [
    '用户需求',
    '账号匹配',
    '情绪传播',
    '内容价值',
    '原创差异化',
    '涨粉潜力',
    '时效趋势',
    '互动潜力',
  ]
  for (const name of dims) {
    await card
      .locator('label')
      .filter({ hasText: name })
      .locator('input')
      .fill(name === '用户需求' ? '0' : '100')
  }
  await page.getByText(/未过核心门槛：需求不足/).waitFor()
  assert(await card.getByRole('button', { name: '用试评结果新建选题' }).isDisabled())
  await checkWidth('topics scorecard')

  await card.locator('label').filter({ hasText: '用户需求' }).locator('input').fill('88')
  await card.getByText(/需补采集日期/).waitFor()
  const date = card.getByLabel('采集日期', { exact: false })
  const today = await date.getAttribute('max')
  await date.fill(today)
  await card.getByText(/S 级 · 优先制作/).waitFor()
  await card.getByRole('button', { name: '用试评结果新建选题' }).click()
  await page.locator('dialog').getByRole('button', { name: '保存选题' }).click()
  await exact('S · 97.6').first().waitFor()
  equal((await read()).topicScores.length, 1)
  equal((await read()).topicScores[0].total, 97.6)

  // Reload and verify snapshot persists and topic modal score panel fits narrow screens
  await page.reload()
  await exact('S · 97.6').first().waitFor()
  await page.getByRole('button', { name: '选这条' }).first().click()
  await page
    .locator('dialog')
    .getByText(/V2 选题评分 · S 级 97.6 分/)
    .click()
  equal(await page.locator('dialog input[type=date]').inputValue(), today)
  await checkWidth('topic score modal')
  await page.locator('dialog').getByRole('button', { name: '关闭' }).click()

  await exact('候选评分与证据核对（V2）').click()
  await page.getByRole('button', { name: '按 V2 补评' }).click()
  for (const name of ['账号匹配', '涨粉潜力']) {
    await card.locator('label').filter({ hasText: name }).locator('input').fill('90')
  }
  equal(await date.inputValue(), '2020-01-01')
  await card.getByText(/时效已过期/).waitFor()
  await date.fill(today)
  await card.getByText(/素材待核实/).waitFor()
  assert(await card.getByLabel('消耗额度').isDisabled())
  await checkWidth('historical gates')
  await card.getByLabel('A 类素材核实').selectOption('1')
  await card.getByLabel('额度确认').selectOption('1')
  await card.getByRole('button', { name: '用试评结果新建选题' }).click()
  await page.locator('dialog').getByRole('button', { name: '保存选题' }).click()
  await exact('S · 90').first().waitFor()
  await page.reload()
  await page.getByRole('button', { name: '选这条' }).first().click()
  const modal = page.locator('dialog')
  await modal.getByText(/V2 选题评分 · S 级 90 分/).click()
  equal(await modal.getByLabel('A 类素材核实').inputValue(), '1')
  equal(await modal.getByLabel('额度确认').inputValue(), '1')
  equal(
    await modal.getByLabel('原始链接或台账编号').inputValue(),
    'https://example.org/history',
  )
  await modal.getByLabel('采集日期').fill('2020-01-01')
  await modal.getByText(/时效已过期/).waitFor()
  equal(await modal.getByLabel('A 类素材核实').inputValue(), '0')
  await modal.getByRole('button', { name: '更新评分快照' }).click()
  await page
    .getByText(/S · 90 · 时效待核/)
    .first()
    .waitFor({ state: 'attached' })
  const saved = (await read()).topicScores[0]
  equal(saved.eligible, false)
  equal(saved.collected, '2020-01-01')
  equal(saved.format, 'A')
  await modal.getByRole('button', { name: '关闭' }).click()

  // Review delivery score check
  await page.goto(url + '/#review')
  await page
    .getByText(/成片交付评分/)
    .first()
    .click()
  await checkWidth('review delivery check')

  // Report calibration panel
  await page.goto(url + '/#report')
  await page
    .getByText(/评分校准回测/)
    .first()
    .click()
  await checkWidth('report calibration panel')

  deepEqual(errors, [])
})
