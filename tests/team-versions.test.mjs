import test from 'node:test'
import assert from 'node:assert/strict'
import { studio, ref, generation } from './team-fixture.mjs'
import { defaults } from '../modules/topics/preferences.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const silent = { mode: 'intentional_none' }
const input = ({ bound, payload, copyOf, ...s }) => s
test('CFG01 CFG02 CFG03 CFG06: blank rules, adoption, bindings and restricted payloads', async (t) => {
  const { project, ok, call, config, e, m, asset, save, f } = await studio(t)
  assert.equal(defaults('standard').feed, '')
  assert.equal(defaults('standard').studioWords, false)
  assert.equal(defaults('molicat').studioWords, true)
  const id = await project(),
    p = 'projects/' + id + '/'
  const red = await asset(),
    blue = await asset('blue')
  const a = await config('actor', { description: 'A', reference: red }),
    b = await config('actor', { description: 'B', reference: blue })
  const pet = await config('pet', { description: 'C', reference: blue }),
    scene = await config('scene', { description: 'D', reference: red })
  const draft = await config('brand', { style: 'private', watchWords: ['合成'] }, null, 'draft')
  const brand = await config('brand', draft.body, draft),
    other = await config('brand', { watchWords: [] })
  const template = await config('template', { pattern: '{visual} {line}' })
  const bad = async (s, field) => {
    const r = await call(e, p + 'preview', 'POST', { script: 'abc', shots: [s] }, 0)
    assert.equal(r.status, 422)
    assert.equal(r.value.field, 'shots.0.' + field)
  }
  for (const k of ['actor', 'pet', 'scene', 'model', 'seed']) await bad({ [k]: 'x' }, k)
  await bad(
    { generation: { ...generation('beta'), params: { seed: 7 } } },
    'generation.params.seed',
  )
  await bad({ generation: { ...generation('beta'), ratio: 'horizontal' } }, 'generation.model')
  await bad({ ratio: '4k' }, 'ratio')
  assert.equal(
    (
      await call(
        m,
        'config/template/versions',
        'POST',
        { name: 'bad', body: { pattern: '{visual} {secret}' } },
        0,
      )
    ).status,
    422,
  )
  const shots = [
    {
      line: '一',
      visual: '蓝',
      bindings: { actor: ref(a), pet: ref(pet), scene: ref(scene) },
      generation: { ...generation(), params: { seed: 0 }, references: ['actor'] },
    },
    { line: '二', visual: '红', bindings: { actor: ref(b) }, generation: generation('beta') },
  ]
  const saved = await save(id, shots, {
    configRefs: { brand: ref(brand), template: ref(template) },
  })
  assert.equal(saved.rev, 1)
  assert.equal(saved.warnings[0].word, '合成')
  const [one, two] = saved.shots
  assert.notEqual(one.bound.actor.id, two.bound.actor.id)
  assert.deepEqual(one.payload, {
    ...generation(),
    params: { seed: 0 },
    prompt: '蓝 一',
    references: [saved.files[red].digest],
  })
  assert.ok(!JSON.stringify(one.payload).includes('private'))
  await f.restart()
  assert.deepEqual((await ok(e, p + 'boards/1')).shots, saved.shots)
  const fresh = await save(id, [{ line: '一' }], { configRefs: { brand: ref(other) } }, 1)
  assert.equal(fresh.warnings.length, 0)
  assert.deepEqual(fresh.shots[0].bound, {})
  await ok(m, 'assets/' + red + '/rights', 'PUT', { allowed: false, reason: '用途停用' }, 1)
  assert.equal((await call(e, p + 'preview', 'POST', { script: 'x', shots }, 2)).status, 403)
  assert.equal((await ok(e, p + 'boards/1')).shots[0].bound.actor.id, a.id)
})
test('CFG05: copy and reorder identical lines, stale edits and keyed replay', async (t) => {
  const { project, save, e, ok, call } = await studio(t)
  const id = await project(),
    p = 'projects/' + id + '/'
  const shots = (await save(id, [{ line: 'x' }, { line: 'x' }])).shots.map(input)
  const body = { script: 'x', shots: [shots[1], shots[0], { line: 'x', copyOf: shots[0].shotId }] }
  const key = { 'idempotency-key': 'test-replay' }
  const { previewDigest } = await ok(e, p + 'preview', 'POST', body, 1)
  const put = (h) => call(e, p + 'board', 'PUT', { ...body, previewDigest }, 1, h)
  const r = await Promise.all([put(key), put(key)])
  assert.deepEqual(r[0].value, r[1].value)
  assert.equal(r[0].status, 200)
  const [a, b, c] = r[0].value.shots
  assert.equal(a.shotId, shots[1].shotId)
  assert.notEqual(c.shotId, b.shotId)
  assert.equal(c.copyOf, b.shotId)
  const unchanged = await save(id, [a, b, c].map(input), { script: 'x' }, 2)
  assert.equal(unchanged.rev, 2)
  assert.equal(unchanged.shots[2].copyOf, b.shotId)
  const stale = await put()
  assert.equal(stale.status, 412)
  assert.equal(stale.value.current, 2)
  const split = await save(id, [{ line: 'x' }], {}, 2)
  assert.equal(split.diff.removed.length, 3)
  assert.notEqual(split.shots[0].shotId, a.shotId)
})
test('CFG04 CFG07 CFG08: frozen defaults, four real sizes, explicit silence, failed captions and rollback', async (t) => {
  const { project, save, e, ok, call, config, asset } = await studio(t)
  const src = await asset(),
    x = { asset: src, frames: 9, caption: silent }
  const template = await config('template', { pattern: '{visual}' }),
    brand = await config('brand', { ratio: 'horizontal' })
  const id = await project({ configRefs: { brand: ref(brand), template: ref(template) } })
  await config('account', { ratio: 'square' })
  const newer = await config('template', { pattern: 'next {visual}' }, template)
  await config('brand', { ratio: 'vertical' }, brand)
  const fresh = await project()
  assert.equal((await save(fresh, [x])).effective.ratio, 'square')
  let rev = 0,
    first
  const p = 'projects/' + id + '/'
  const out = async (board) =>
    ok(e, p + 'exports', 'POST', { rev: board.rev, snapshotId: board.snapshotId })
  for (const [r, width, height] of [
    ['horizontal', 1920, 1080],
    ['square', 1080, 1080],
    ['vertical', 1080, 1920],
    ['source', 160, 90],
  ]) {
    const shots =
      r === 'horizontal'
        ? [x, { ...x, caption: { mode: 'text', text: '字幕', start: 1, end: 8 } }]
        : [x]
    const b = await save(id, shots, rev ? { ratio: r } : {}, rev++)
    assert.equal(b.effective.ratio, r)
    assert.equal(b.configs.template.rev, 1)
    const a = await out(b)
    first ??= a
    const path = 'artifacts/' + a.id + '/files/'
    const video = (await call(e, path + 'video')).resp.buffer
    const info = JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'stream=width,height,nb_frames', '-of', 'json', 'pipe:0'],
        { input: video },
      ),
    ).streams[0]
    assert.deepEqual([info.width, info.height, +info.nb_frames], [width, height, shots.length * 9])
    assert.equal(createHash('sha256').update(video).digest('hex'), a.manifest.digest)
    const s = await call(e, path + 'subtitles')
    if (shots.length === 2)
      assert.match(String(s.resp.buffer), /00:00:00,333 --> 00:00:00,567\n字幕/)
    else {
      assert.equal(s.status, 404)
      assert.equal(a.manifest.subtitles.mode, 'intentional_none')
    }
  }
  const pending = await save(id, [{ asset: src }], {}, rev++)
  const err = await call(e, p + 'exports', 'POST', {
    rev: pending.rev,
    snapshotId: pending.snapshotId,
  })
  assert.equal(err.status, 422)
  assert.equal(err.value.field, 'shots.0.caption')
  assert.equal(
    (
      await call(
        e,
        p + 'preview',
        'POST',
        { script: '', shots: [{ ...x, caption: { mode: 'text', text: 'abc', end: 10 } }] },
        rev,
      )
    ).status,
    422,
  )
  const old = await config('template', template.body, newer)
  const roll = await save(id, [x], { configRefs: { template: ref(old) } }, rev)
  assert.notEqual((await out(roll)).id, first.id)
  assert.deepEqual(await ok(e, 'artifacts/' + first.id), first)
  assert.equal((await call(e, 'artifacts/missing')).status, 404)
})
test('CFG01 CFG06 archived versions block new plans but remain readable', async (t) => {
  const s = await studio(t)
  const b = await s.config('brand', { ratio: 'square', watchWords: ['合成'] })
  const template = await s.config('template', { pattern: '场景 {visual}' })
  const project = await s.project({ configRefs: { brand: ref(b), template: ref(template) } })
  const shots = [{ visual: '画面', generation: generation() }]
  const saved = await s.save(project, shots)
  assert.equal(saved.shots[0].payload.prompt, '场景 画面')
  const path = 'projects/' + project + '/'
  await s.config('brand', b.body, b, 'archived')
  assert.equal(
    (await s.call(s.e, path + 'preview', 'POST', { script: 'text', shots }, 1)).status,
    409,
  )
  await s.config('template', template.body, template, 'archived')
  const original = await s.ok(s.e, path + 'boards/1')
  assert.equal(original.snapshotId, saved.snapshotId)
  const next = await s.save(project, shots, { configRefs: {} }, 1)
  assert.equal(next.shots[0].payload.prompt, '画面')
  assert.equal(next.warnings.length, 0)
})
