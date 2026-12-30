import test from 'node:test'
import assert, { deepEqual, equal, match, notEqual } from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { server } from '../server/main.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { tempDir, listen, request, accountClient, sampleMedia, chromePage, controls, checkLayout, oldStudio } from './helpers.mjs'
import { schemaVersion, openDatabase } from '../storage/database.mjs'
import { offline } from './douyin-fixture.mjs'

const demo = {
  title: '窗前光影', description: '两次拍摄的光线对比。',
  shots: ['先看窗边。', '再看桌面。', '对比两张图。'].map((line) => ({ line, visual: '窗边' })),
}
const infer = async ({ input }) => {
  const context = JSON.parse(input)
  const output = context.只改第几镜 ? { line: '哪边更亮？', visual: '对比' } : demo
  return { text: JSON.stringify(output) }
}
async function start(t, data, agentInference = infer) {
  const app = server(data, { agentInference, douyinWorker: offline('agent') })
  const { origin, stop } = await listen(t, app)
  const [first] = (await request(origin + '/api/accounts')).accounts
  const client = (id) => accountClient(origin, id)
  return { a: client(first.id), origin, stop, client }
}
async function upload(c, path) {
  const res = await fetch(c.base + 'assets', {
    method: 'POST', body: readFileSync(path),
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'studio.mp4' },
  })
  equal(res.status, 201)
  return (await res.json()).id
}
const job = (fields) => ({ id: randomUUID(), mode: 'write', prompt: '白纸补光', revision: 0, ...fields })
async function finish(c, token) {
  for (let i = 0; i < 400; i++) {
    const { phase } = await c.post('agent/status/' + token.id)
    if (!['writing', 'cutting', 'exporting'].includes(phase)) {
      const state = await c.post('agent/' + token.episode)
      const turn = state.turns.at(-1)
      return { ...state, turn, episode: token.episode }
    }
    await sleep(80)
  }
  assert.fail('本地任务超时')
}

test('Agent: isolate the same request and file name, resume project, revise one cue and verify a publication', async (t) => {
  const dir = tempDir(t, 'studio-agent-')
  const data = join(dir, 'data')
  const { a, client, origin, stop } = await start(t, data)
  const b = client((await request(origin + '/api/accounts', { name: '乙' }, 201)).id)
  const file = join(dir, 'studio.mp4')
  sampleMedia(file, 'testsrc2=size=480x270:rate=30:duration=3', 'sine=frequency=480:duration=3')
  const asset = await upload(a, file)
  const other = await upload(b, file)
  notEqual(asset, other)
  const task = job({ workspaceRevision: (await a.read()).revision, assets: [asset], ratio: 'source' })
  await b.post('agent', task, 404)
  await b.post('agent', { ...task, assets: ['../private'] }, 404)
  await a.post('agent', { ...task, mode: 'publish' }, 400)
  equal((await b.read()).episodes.length, 0)
  const [one, two] = await Promise.all([
    a.post('agent', task), b.post('agent', { ...task, assets: [other], prompt: '第二个项目' }),
  ])
  deepEqual(await a.post('agent', task), one)
  notEqual(one.episode, two.episode)
  await b.post('agent/' + one.episode, null, 404)
  const [first, second] = await Promise.all([finish(a, one), finish(b, two)])
  for (const { turn, board } of [first, second]) {
    equal(turn.phase, 'ready', turn.reply)
    equal(board.shots.length, 3)
    deepEqual(board.shots.map((r) => r.offsetFrames), [0, 30, 60])
    equal(board.script, demo.shots.map((r) => r.line).join('\n'))
  }
  const episode = first.episode
  const initial = await a.read()
  equal(initial.episodes.length, 1)
  equal(initial.reviews.length, 0)
  equal(initial.publications.length, 0)
  equal(initial.captionVersions[0].frames, 90)
  equal(initial.captionVersions[0].audio, true)
  equal((await fetch(origin + initial.captionVersions[0].url)).status, 200)
  await a.post('agent', job({ episode }), 409)
  const revision = first.board.revision
  const update = job({ episode, revision, prompt: '只改开头，先让观众猜' })
  const edited = await finish(a, await a.post('agent', update))
  equal(edited.turn.phase, 'ready', edited.turn.reply)
  notEqual(edited.turn.version, first.turn.version)
  deepEqual(edited.board.shots.slice(1), first.board.shots.slice(1))
  equal(edited.board.shots[0].line, '哪边更亮？')
  const version = edited.turn.version
  const form = { episode, version, mode: 'check', title: demo.title, description: demo.description, ai: false, tags: '', cover: '', revision: 0 }
  await a.post('douyin', form, 409)
  await a.cmd({ type: 'review', episode, version, boardRevision: revision, result: '通过' }, 409)
  await a.cmd({ type: 'review', episode, version, boardRevision: edited.board.revision, result: '通过' })
  equal((await a.read()).publications.length, 0)
  await a.post('douyin', form)
  const until = async (phase) => {
    for (let i = 0; i < 250; i++) {
      const state = await a.post('douyin', { episode, version, mode: 'status' })
      if (state.job?.phase === phase && (phase !== 'checked' || !state.job.active)) return state
      assert(state.job?.active, state.job?.message)
      await sleep(100)
    }
    assert.fail('未进入 ' + phase)
  }
  const checked = await until('checked')
  assert(!checked.selection)
  await a.post('douyin', { ...form, mode: 'open', revision: checked.draft.revision })
  const pending = await until('confirm')
  assert(!pending.selection)
  await a.post('douyin', { episode, version, mode: 'confirm', job: pending.job.id })
  const ready = await until('ready')
  assert(ready.selection.ready)
  equal((await a.read()).publications.length, 0)
  await a.cmd({
    type: 'publication', version, episode, platform: '测试平台', phase: '已发布',
    copy: demo.description, cover: '', confirmed: true, url: 'https://example.org/synthetic/agent',
    published: '2026-01-01T12:00:00+08:00',
  })
  const result = await a.read()
  equal(result.watches.length, 3)
  equal(result.publications[0].version, version)
  equal((await b.read()).reviews.length, 0)
  await stop()
  const archive = join(dir, 'archive'), restored = join(dir, 'restored')
  await backup(data, result.account.id, archive)
  await restore(restored, archive)
  const restarted = await start(t, restored)
  const current = await restarted.a.post('agent/' + episode)
  equal(current.turns.at(-1).version, version)
  deepEqual(current.board.shots, edited.board.shots)
  equal((await restarted.a.read()).publications.length, 1)
})

test('Agent: original script and conflict cannot overwrite manual edits', async (t) => {
  const wait = Promise.withResolvers()
  const { a } = await start(t, tempDir(t, 'agent-resume-'), async () => { await wait.promise; return infer({ input: '{}' }) })
  const prompt = '第一句。\n第二句。\n第三句。'
  const task = job({ mode: 'script', prompt, workspaceRevision: (await a.read()).revision })
  const { episode, board, turn } = await finish(a, await a.post('agent', task))
  equal(turn.phase, 'script')
  equal(board.original, prompt)
  equal(board.script, prompt)
  const writing = await a.post('agent', job({ episode, revision: 1 }))
  await a.post('agent', job({ episode, revision: 1 }), 409)
  await a.post('board', { ...board, episode, script: '手动保存' })
  wait.resolve()
  const failed = await finish(a, writing)
  equal(failed.turn.phase, 'failed')
  equal(failed.board.script, '手动保存')
  equal(failed.retryable, false)
  await a.post('agent', job({ episode, retry: writing.id }), 409)
  await a.post('agent', job({ episode, revision: 2, mode: 'cut' }), 409)
  match(failed.turn.reply, /其他页面/)
})

test('Agent: cancelled local work, retry after restart, saved topic and chat are account scoped', async (t) => {
  const dir = tempDir(t, 'cancel-retry-')
  const { a, stop } = await start(t, dir, async ({ signal }) => {
    await sleep(10000, null, { signal })
    return { text: '{}' }
  })
  const state = await a.read()
  const { topics } = await a.cmd({ type: 'topic', title: '合成选题', kind: state.options.kinds[0], budget: 0 })
  const task = job({ topic: topics[0].id, workspaceRevision: (await a.read()).revision })
  const run = await a.post('agent', task)
  await a.post('agent', { mode: 'cancel', id: run.id })
  equal((await finish(a, run)).turn.phase, 'stopped')
  await stop()
  const restarted = await start(t, dir, async ({ input }) =>
    JSON.parse(input).要求 === '交流' ? { text: '{"answer":"试一下逆光。"}' } : infer({ input }))
  const c = restarted.a
  const again = job({ episode: run.episode, retry: run.id })
  const saved = await finish(c, await c.post('agent', again))
  equal(saved.turn.phase, 'script')
  equal((await c.read()).episodes.length, 1)
  const talk = job({ episode: run.episode, revision: 1, mode: 'talk', prompt: '交流' })
  const after = await finish(c, await c.post('agent', talk))
  equal(after.turn.reply, '试一下逆光。')
  deepEqual(after.board.shots, saved.board.shots)
  equal(after.board.revision, saved.board.revision)
})

test('Agent: upgrade a v15 account without adding history or replacing preferences', (t) => {
  const dir = tempDir(t, 'agent-v15-')
  const old = oldStudio(dir, 15)
  old.exec("PRAGMA user_version=15; UPDATE profile SET style='合成测试风格'")
  old.close()
  const db = openDatabase(dir)
  try {
    equal(db.get('PRAGMA user_version').user_version, schemaVersion)
    equal(db.get('SELECT style FROM profile').style, '合成测试风格')
    equal(db.get('SELECT COUNT(*) n FROM agent_runs').n, 0)
    equal(db.get('SELECT COUNT(*) n FROM topic_scripts').n, 0)
    deepEqual(db.all('PRAGMA foreign_key_check'), [])
  } finally { db.close() }
})

test('Agent: keep the chosen idea separate from the recommended one and preserve duration on later attachment', async (t) => {
  const dir = tempDir(t, 'agent-idea-')
  const ideas = ['侧光拍杯子', '逆光拍玻璃', '俯拍桌面']
  let context
  const { a } = await start(t, join(dir, 'data'), async ({ input, outputSchema }) => {
    context = JSON.parse(input)
    const value = outputSchema.properties.ideas ? { ideas, answer: '推荐逆光拍玻璃。' } : demo
    return { text: JSON.stringify(value) }
  })
  const ask = job({ mode: 'talk', prompt: '聊三个选题', workspaceRevision: (await a.read()).revision })
  const { episode, ideas: saved } = await finish(a, await a.post('agent', ask))
  deepEqual(saved, ideas)
  const reply = job({ episode, prompt: '选第 1 个方向，写一条 2 秒的脚本。' })
  const script = await finish(a, await a.post('agent', reply))
  equal(script.turn.phase, 'script')
  equal(context.选题, ideas[0])
  assert(!JSON.stringify(context).includes(ideas[1]))
  equal((await a.read()).episodes[0].title, demo.title)
  const file = join(dir, 'film.mp4')
  sampleMedia(file, 'testsrc2=size=480x270:rate=30:duration=4')
  const asset = await upload(a, file)
  const cut = job({ episode, revision: 1, mode: 'cut', prompt: '按分镜剪辑', ratio: 'source', assets: [asset] })
  const output = await finish(a, await a.post('agent', cut))
  equal(output.turn.phase, 'ready', output.turn.reply)
  equal((await a.read()).captionVersions[0].frames, 60)
})

test('browser: chat film from blank account to a saved local receipt and watch windows', async (t) => {
  const dir = tempDir(t, 'agent-ui-')
  const { a } = await start(t, join(dir, 'studio'))
  const file = join(dir, 'shot.mp4')
  sampleMedia(file, 'testsrc2=size=480x270:rate=30:duration=2')
  const p = await chromePage(t, 1280, 900)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(13000)
  const { click, button, label, field } = controls(p)
  const layout = checkLayout(p, 900, { extra: ', .agent-box,.agent-paper,.agent-cue' })
  await p.goto(a.url)
  await label('创作指令或脚本').waitFor()
  await layout('welcome')
  await click('我有完整脚本')
  await label('创作指令或脚本').fill('清晨的街道。\n雨后的屋檐。')
  await p.locator('input[type=file]').setInputFiles(file)
  await button('1 · shot.mp4').waitFor()
  await click('创作设置')
  await label('输出画幅').selectOption('source')
  await layout('composer')
  await click('发送')
  await button('确认定稿').waitFor()
  await layout('sample')
  await p.reload()
  await button('确认定稿').waitFor()
  await click('手改第 1 句')
  await label('上屏字幕').fill('看这条街。')
  await click('保存这句')
  await button('看这条街。').waitFor()
  await button('确认定稿').waitFor()
  await click('确认定稿')
  await click('发布到抖音')
  await field('title').waitFor()
  await layout('upload')
  await click('保存并预检')
  await p.getByText(/本地预检通过/).waitFor()
  await click('关闭')
  await click('登记发布去向')
  await field('phase').selectOption('已发布')
  await field('platform').fill('演示频道')
  await field('published').fill('2026-01-01T12:00')
  await field('url').fill('https://example.org/post/only-a-test')
  await field('confirmed').check()
  await layout('receipt')
  await click('保存登记')
  await p.getByText('演示频道 · 已发布', { exact: true }).waitFor()
  await p.reload()
  await p.getByText('演示频道 · 已发布', { exact: true }).waitFor()
  equal((await a.read()).watches.length, 3)
  deepEqual(errors, [])
})

test('browser: an existing topic carries its complete original, opening line and material into the agent', async (t) => {
  const dir = tempDir(t, 'agent-original-')
  const { a, client, origin } = await start(t, join(dir, 'data'))
  const b = client((await request(origin + '/api/accounts', { name: '空白账号' }, 201)).id)
  const file = join(dir, 'scene.mp4')
  sampleMedia(file, 'testsrc2=size=480x270:rate=30:duration=3')
  const asset = await upload(a, file)
  const original = '先看这里。\n然后向后退一步。'
  const { topics } = await a.cmd({
    type: 'topic', title: '测试选题', kind: (await a.read()).options.kinds[0],
    hook: '先看这里。', asset, original, budget: 0,
  })
  const id = topics[0].id
  await b.post('agent/topic/' + id, null, 404)
  const p = await chromePage(t, 1280, 900)
  const { click, label, button } = controls(p)
  await p.goto(a.url + '#agent')
  await click('已有选题')
  await p.getByRole('link', { name: '测试选题', exact: true }).click()
  await p.waitForFunction(() => document.querySelector('textarea')?.value.includes('然后向后退一步'))
  equal(await label('创作指令或脚本').inputValue(), original)
  equal(await label('创作方式').inputValue(), 'script')
  await button('1 · studio.mp4').waitFor()
  await click('创作设置')
  await label('输出画幅').selectOption('source')
  await click('发送')
  await button('确认定稿').waitFor()
  const state = await a.read()
  equal(state.episodes[0].topic, id)
  const { board } = await a.post('agent/' + state.episodes[0].id)
  equal(board.original, original)
  equal(board.script, original)
  equal(board.shots[0].asset, asset)
})

test('Agent plan resumes from persisted approvals, never across accounts, and stops at local publication prep', async (t) => {
  const dir = tempDir(t, 'studio-plan-')
  const data = join(dir, 'data')
  const choices = ['光线的方向', '对比两个角度', '窗边逆光']
  const calls = []
  const model = async ({ tool, input }) => {
    calls.push({ tool, input: JSON.parse(input) })
    if (tool === 'next_action') {
      const previous = JSON.parse(input).results.at(-1).tool
      return { text: JSON.stringify({ tool: { inspect: 'write', write: 'arrange', arrange: 'review' }[previous], shots: 0 }) }
    }
    return { text: JSON.stringify(tool ? { goal: '短片', tools: ['topics', 'inspect', 'write', 'cut', 'package'],
      shot: 0, seconds: 3, ideas: choices, response: '建议第一条。' } : demo) }
  }
  const { a, client, origin, stop } = await start(t, data, model)
  const b = client((await request(origin + '/api/accounts', { name: '隔离' }, 201)).id)
  const file = join(dir, 'studio.mp4')
  sampleMedia(file, 'testsrc2=size=320x180:rate=30:duration=3', 'sine=frequency=480:duration=3')
  const [asset, other] = await Promise.all([upload(a, file), upload(b, file)])
  const auto = job({ mode: 'auto', plannerRevision: 0, modelRevision: 0, assets: [asset],
    workspaceRevision: (await a.read()).revision, prompt: '请帮我找选题', ratio: 'source' })
  await b.post('agent', auto, 404)
  const [one, two] = await Promise.all([a.post('agent', auto), b.post('agent', { ...auto, assets: [other] })])
  const [ideas, different] = await Promise.all([finish(a, one), finish(b, two)])
  equal(ideas.flow.gate, 'idea')
  equal(ideas.board.revision, 0)
  deepEqual(ideas.ideas, choices)
  equal(calls[0].tool, 'plan_creation')
  const choose = { id: randomUUID(), parent: one.id, episode: one.episode, revision: 0, decision: 'idea', choice: 1 }
  await b.post('agent', choose, 409)
  await a.post('agent', { ...choose, choice: 90 }, 400)
  const declined = await finish(b, await b.post('agent', { ...choose, episode: two.episode, decision: 'reject' }))
  equal(declined.retryable, false)
  equal(declined.board.revision, different.board.revision)
  await stop()
  const { a: current } = await start(t, data, model)
  const draft = await current.post('agent', choose)
  deepEqual(await current.post('agent', choose), draft)
  const saved = await finish(current, draft)
  equal(saved.flow.gate, 'draft', saved.turn.reply)
  equal(saved.board.shots.length, 3)
  equal(saved.board.shots[0].asset, asset)
  equal(saved.flow.steps.find((s) => s.tool === 'inspect').status, 'completed')
  const writer = calls.find((c) => !c.tool)
  equal(writer.input.选题, choices[1])
  equal(writer.input.素材时长[0], 3)
  deepEqual(calls.slice(2).map((c) => c.tool || 'writer'), ['next_action', 'writer', 'next_action', 'next_action'])
  equal((await current.read()).captionVersions.length, 0)
  await current.post('agent', { ...choose, id: randomUUID() }, 409)
  const approve = { id: randomUUID(), parent: draft.id, episode: one.episode, decision: 'draft', revision: 0 }
  await current.post('agent', approve, 409)
  const ready = await finish(current, await current.post('agent', { ...approve, revision: saved.board.revision }))
  equal(ready.turn.phase, 'ready', ready.turn.reply)
  equal(ready.flow.gate, 'review')
  equal(calls.length, 6)
  const { episode, version } = ready.turn
  await current.cmd({ type: 'review', episode, version, boardRevision: ready.board.revision, result: '通过' })
  const handoff = await current.post('agent/' + episode)
  assert(handoff.flow.steps.every((s) => s.status === 'completed'))
  equal(handoff.packet.version, version)
  equal(handoff.packet.title, demo.title)
  equal((await current.read()).publications.length, 0)
  await current.cmd({ type: 'review', episode, version, boardRevision: ready.board.revision, result: '需修改' })
  assert(!(await current.post('agent/' + episode)).packet)
})

const result = (value) => ({ text: JSON.stringify(value) })
const videoPlan = { goal: '演示光线', tools: ['write', 'cut', 'package'], shot: 0, seconds: 12, ideas: [], response: '' }
const next = (tool, shots = 0) => result({ tool, shots })

test('tool results drive replanning, failed writing is corrected once and the real timeline is rechecked', async (t) => {
  const dir = tempDir(t, 'agent-loop-')
  const reports = [], drafts = []
  const { a } = await start(t, join(dir, 'accounts'), async ({ tool, input }) => {
    const ctx = JSON.parse(input)
    if (tool === 'plan_creation') return result(videoPlan)
    if (tool === 'next_action') {
      reports.push(ctx)
      const last = ctx.results.at(-1)
      if (last.tool === 'inspect') return next('write', 3)
      if (!last.ok) return next('shorten', 2)
      if (last.tool === 'shorten') return next('arrange')
      if (last.tool === 'arrange') return next('rebalance')
      return next('review')
    }
    drafts.push(ctx)
    if (drafts.length === 1) return result({ ...demo, shots: [{ line: '长'.repeat(40), visual: '窗' }] })
    return result({ ...demo, shots: [{ line: '看。', visual: '窗' }, { line: '对比左右两边的光线。', visual: '墙' }] })
  })
  const file = join(dir, 'short.mp4')
  sampleMedia(file, 'testsrc2=size=320x180:rate=30:duration=4')
  const asset = await upload(a, file)
  const token = await a.post('agent', job({ mode: 'auto', plannerRevision: 0, modelRevision: 0, assets: [asset],
    prompt: '写一条十二秒的视频', workspaceRevision: (await a.read()).revision }))
  const state = await finish(a, token)
  equal(state.flow.gate, 'draft', state.turn.reply)
  equal(drafts.length, 2)
  equal(drafts[1].目标秒数, 4)
  equal(drafts[1].目标镜数, 2)
  equal(reports[0].durations[0], 4)
  equal(reports[1].results.at(-1).ok, false)
  deepEqual(reports[2].lines, state.board.shots.map((s) => s.line))
  deepEqual(reports[2].frames, [60, 60])
  deepEqual(reports[2].results.map((r) => r.tool), ['inspect', 'write', 'shorten', 'arrange'])
  const frames = state.board.shots.map((s) => s.frames)
  deepEqual(reports[3].frames, frames)
  equal(frames[0] + frames[1], 120)
  assert(frames[1] > 60)
  equal(state.board.shots[1].offsetFrames, frames[0])
  deepEqual(state.flow.trace.slice(-2).map((r) => r.tool), ['rebalance', 'review'])
  equal(state.board.revision, 1)
  equal(state.flow.trace.some((r) => !r.ok), true)
  equal((await a.read()).captionVersions.length, 0)
})

test('unauthorized tools cannot approve a draft or spin indefinitely', async (t) => {
  let attempts = 0
  const { a } = await start(t, tempDir(t, 'loop-guard-'), async ({ tool }) => {
    if (tool === 'plan_creation') return result(videoPlan)
    if (tool === 'next_action') {
      attempts++
      return next('upload')
    }
    return result(demo)
  })
  const state = await finish(a, await a.post('agent', job({ mode: 'auto', modelRevision: 0, plannerRevision: 0,
    workspaceRevision: (await a.read()).revision })))
  equal(state.turn.phase, 'failed')
  assert(attempts >= 1 && attempts <= 2)
  equal(state.board.revision, 0)
  equal((await a.read()).publications.length, 0)
})

test('cancel during a decision, restore one account and resume without a second plan or script', async (t) => {
  const root = tempDir(t, 'studio-loop-resume-')
  const data = join(root, 'desk')
  const { promise, resolve } = Promise.withResolvers()
  const { a, origin, stop } = await start(t, data, async ({ tool, signal }) => {
    if (tool === 'plan_creation') return result(videoPlan)
    if (!tool) return result(demo)
    resolve()
    await sleep(20000, null, { signal })
  })
  const [{ id }] = (await request(origin + '/api/accounts')).accounts
  const run = await a.post('agent', job({ mode: 'auto', plannerRevision: 0, workspaceRevision: (await a.read()).revision }))
  await promise
  await a.post('agent', { mode: 'cancel', id: run.id })
  const interrupted = await finish(a, run)
  equal(interrupted.turn.phase, 'stopped')
  equal(interrupted.board.revision, 0)
  equal(interrupted.retryLoop, true)
  await stop()
  const archive = join(root, 'archive')
  backup(data, id, archive)
  const separate = join(root, 'new')
  restore(separate, archive)
  const calls = []
  const { a: other } = await start(t, separate, async ({ tool, input }) => {
    calls.push(tool)
    return next(JSON.parse(input).frames ? 'review' : 'arrange')
  })
  const again = await other.post('agent', { episode: run.episode, retry: run.id, id: randomUUID() })
  const resumed = await finish(other, again)
  equal(resumed.flow.gate, 'draft', resumed.turn.reply)
  deepEqual(calls, ['next_action', 'next_action'])
  equal(resumed.board.script, demo.shots.map((s) => s.line).join('\n'))
  const { a: original } = await start(t, data)
  equal((await original.post('agent/' + run.episode)).board.revision, 0)
})

test('an infeasible shot split returns a draft for new media without exporting a broken timeline', async (t) => {
  const dir = tempDir(t, 'studio-loop-material-')
  const { a } = await start(t, join(dir, 'data'), async ({ tool, input }) => {
    if (tool === 'plan_creation') return result(videoPlan)
    if (!tool) return result(demo)
    const last = JSON.parse(input).results.at(-1)
    return next(!last.ok ? 'draft_only' : last.tool === 'inspect' ? 'write' : 'arrange')
  })
  const file = join(dir, 'tiny.mp4')
  sampleMedia(file, 'testsrc2=size=320x180:rate=30:duration=0.1')
  const asset = await upload(a, file)
  const task = await a.post('agent', job({ mode: 'auto', assets: [asset], plannerRevision: 0, workspaceRevision: (await a.read()).revision }))
  const state = await finish(a, task)
  equal(state.flow.gate, 'draft', state.turn.reply)
  assert(state.flow.trace.some((r) => r.tool === 'arrange' && !r.ok))
  assert(state.flow.trace.some((r) => r.tool === 'draft_only' && r.ok))
  assert(state.board.shots.every((s) => !s.asset))
  equal((await a.read()).captionVersions.length, 0)
  await a.post('agent', { decision: 'draft', episode: task.episode, parent: task.id,
    revision: state.board.revision, id: randomUUID() }, 400)
})

test('a planner can correct the title using the arranged lines without paying for a second script', async (t) => {
  const seen = []
  const { a } = await start(t, tempDir(t, 'loop-title-'), async ({ tool, input }) => {
    seen.push(tool)
    if (tool === 'plan_creation') return result(videoPlan)
    if (!tool) return result({ ...demo, title: '十个摄影动作' })
    const { title, lines, frames, allowed } = JSON.parse(input)
    if (!frames) return next('arrange')
    if (title === '十个摄影动作' && lines.length === 3 && allowed.includes('retitle'))
      return result({ tool: 'retitle', shots: 0, title: '窗边的光线对比' })
    return next('review')
  })
  const run = await a.post('agent', job({ mode: 'auto', plannerRevision: 0, workspaceRevision: (await a.read()).revision }))
  const saved = await finish(a, run)
  equal(saved.flow.gate, 'draft', saved.turn.reply)
  equal(saved.turn.title, '窗边的光线对比')
  equal(seen.filter((name) => !name).length, 1)
  equal(saved.board.revision, 1)
})
