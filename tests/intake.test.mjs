import { python } from '../tools/runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { registry } from '../storage/accounts.mjs'
import { server } from '../server/main.mjs'
import { openDatabase } from '../storage/database.mjs'
import { backup, restore } from '../tools/backup.mjs'

test('catalog: isolated preview, rollback, deduplication, typed data, reimport, restore and video reuse', async (t) => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'studio-intake-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const source = join(temp, '原工作区'),
    data = join(temp, 'data')
  const py = (args) =>
    execFileSync(python, ['-IB', ...args], {
      encoding: 'utf8',
      env: { ...process.env, SOCIAL_MEDIA_DATA: data },
      stdio: 'pipe',
    })
  py(['tests/intake_fixture.py', source])
  const accounts = registry(data)
  const other = accounts.create('空白').id
  const { id } = accounts.create(
    '样例',
    (folder, db) => {
      mkdirSync(join(folder, 'assets'))
      writeFileSync(join(folder, 'assets/master.png'), 'plate')
      db.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?,?)').run(
        'master',
        '母图',
        '',
        'image',
        'assets/master.png',
        createHash('sha256').update('plate').digest('hex'),
        1,
      )
      db.prepare('INSERT INTO connections VALUES(?,?)').run('opentv', join(source, 'OpenTV'))
    },
    'molicat',
  )
  const dest = accounts.root(id)
  accounts.close()
  const intake = (account, ...args) =>
    JSON.parse(py(['tools/legacy/intake.py', account, source, ...args]))
  for (const marker of ['.team', '.rehearsal']) {
    const path = join(data, marker)
    writeFileSync(path, '')
    assert.throws(() => intake(id, '--apply'), /数据目录不兼容/)
    assert.throws(() => py(['tools/legacy/checkout.py', id, join(temp, 'copy')]), /数据目录不兼容/)
    rmSync(path)
  }
  assert.throws(() => intake(other, '--apply'), /MoliCat/)
  const plan = intake(id)
  assert.equal(plan.face_parts, 2)
  assert.equal(plan.asset_sources, 11)
  assert.equal(plan.newObjects, 9)
  const csv = join(source, '视频生成耗时.csv')
  const raw = readFileSync(csv)
  writeFileSync(csv, 'invalid')
  assert.throws(() => intake(id, '--apply'), /表头/)
  assert.deepEqual(readdirSync(join(dest, 'assets')), ['master.png'])
  writeFileSync(csv, raw)
  assert.deepEqual(intake(id, '--apply'), { ...plan, apply: true })
  assert.equal(intake(id, '--apply').newObjects, 0)
  writeFileSync(csv, raw.toString().replace('09876543212345678901', '22'))
  assert.throws(() => intake(id, '--apply'), /不同内容/)
  writeFileSync(csv, raw)
  const selection = join(source, 'selection.json')
  const history = (...args) => intake(id, '--selection', selection, ...args)
  const selected = history()
  assert.equal(selected.selected, 3)
  assert.equal(selected.skipped, 1)
  assert.equal(selected.research, 1)
  assert.equal(selected.newObjects, 3)
  const invalid = join(source, 'invalid.json')
  writeFileSync(invalid, '{}')
  assert.throws(() => intake(id, '--selection', invalid, '--apply'), /清单/)
  assert.deepEqual(history('--apply'), { ...selected, apply: true })
  assert.equal(history('--apply').newObjects, 0)
  const manifest = join(source, 'production.json')
  const production = (...args) => intake(id, '--production', manifest, ...args)
  const next = production()
  assert.equal(next.newObjects, 7)
  assert.equal(next.production_markers, 1)
  assert.equal(next.production_events, 1)
  assert.equal(next.export_samples, 1)
  assert.equal(next.screening_examples, 1)
  const original = readFileSync(manifest)
  const broken = JSON.parse(original)
  broken['创作稿/工程/第二段.mp4'].sha256 = 'changed'
  writeFileSync(manifest, JSON.stringify(broken))
  assert.throws(() => production('--apply'), /源文件已变化/)
  writeFileSync(manifest, original)
  assert.throws(() => intake(other, '--production', manifest, '--apply'), /MoliCat/)
  assert.deepEqual(production('--apply'), { ...next, apply: true })
  assert.equal(production('--apply').newObjects, 0)
  const snap = join(temp, 'backup'),
    recovery = join(temp, 'restored')
  backup(data, id, snap)
  const recovered = restore(recovery, snap)
  const restored = registry(recovery)
  const db = openDatabase(restored.root(recovered.id))
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, next.assets)
  assert.equal(db.prepare('SELECT count(*) AS n FROM connections').get().n, 0)
  assert.equal(
    db.prepare('SELECT platform_id FROM generation_runs').get().platform_id,
    '09876543212345678901',
  )
  db.close()
  restored.close()
  rmSync(source, { recursive: true })
  const destination = join(temp, 'new project')
  const checkout = ['tools/legacy/checkout.py', id, destination]
  assert.throws(() => py(['tools/legacy/checkout.py', other, destination]), /没有已导入/)
  py(checkout)
  assert.match(readFileSync(join(destination, '创作稿/工程/参考.py'), 'utf8'), /never run/)
  assert.throws(() => py(checkout), /不存在的目录/)
  const app = server(data, { online: async () => false })
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  t.after(() => new Promise((ok) => app.close(ok)))
  const base = 'http://127.0.0.1:' + app.address().port + '/w/'
  const url = base + id + '/api/',
    blank = base + other + '/api/'
  const state = await fetch(url + 'state').then((r) => r.json())
  const [candidate] = state.research
  assert.equal(candidate.value, 45)
  assert.equal(candidate.source_url, null)
  assert.equal(candidate.needs_quota, 0)
  assert.deepEqual((await fetch(blank + 'state').then((r) => r.json())).research, [])
  assert.equal(state.assets.filter((x) => x.collections.includes('样例作品')).length, 3)
  const text = 'assets/' + state.assets.find((x) => x.format === 'docx').id + '/text'
  assert.equal((await fetch(url + text).then((r) => r.json())).body, '操作模板')
  assert.equal((await fetch(blank + text)).status, 404)
  assert.equal(state.production.examples.length, 1)
  assert.deepEqual((await fetch(blank + 'state').then((r) => r.json())).production.examples, [])
  const timeline = state.assets.find((a) => a.hasMarkers)
  assert.deepEqual(state.assets.find((a) => a.title === '说明').related, [timeline.id])
  const markers = 'assets/' + timeline.id + '/markers'
  assert.equal((await fetch(blank + markers)).status, 404)
  assert.equal((await fetch(url + markers).then((r) => r.json()))[0].end, 1.5)
  const run = state.generationRuns[0],
    obs = state.observations[0]
  assert.equal(run.credits, 7)
  assert.equal(run.queue_seconds, null)
  assert.equal(state.assets.find((x) => x.id === run.asset).usage, 'h3')
  assert.equal(obs.plays, 0)
  assert.equal(obs.skip_2s, 45.25)
  assert.equal(obs.followers, null)
  assert.equal(state.assets.find((x) => x.aliases.includes('02-logo/copy.png')).parts.length, 2)
  assert.deepEqual((await fetch(blank + 'state').then((r) => r.json())).generationRuns, [])
  const send = (to, body) =>
    fetch(to, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const asset = state.assets.find((x) => x.usage === 'overlay').id
  const target = state.assets.find((x) => x.usage === 'portrait').id
  const topic = { type: 'topic', title: '测试', asset, kind: '经验分享', revision: 0, budget: 0 }
  assert.equal((await send(blank + 'action', topic)).status, 400)
  assert.equal((await send(url + 'action', topic)).status, 200)
  assert.equal((await send(blank + 'overlay', { asset, target })).status, 400)
  assert.equal((await send(url + 'overlay', { asset, target: '../fake' })).status, 400)
  const loaded = async () => fetch(url + 'state').then((r) => r.json())
  const current = await loaded()
  assert.equal(
    (
      await send(url + 'action', {
        type: 'choose',
        id: current.topics[0].id,
        revision: current.revision,
      })
    ).status,
    200,
  )
  const episode = (await loaded()).episodes[0].id
  const start = { episode, stage: '剪辑' }
  assert.equal((await send(blank + 'session', start)).status, 400)
  const concurrent = await Promise.all([send(url + 'session', start), send(url + 'session', start)])
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409])
  assert.equal((await send(url + 'session', { episode, stop: 'stale' })).status, 409)
  const stop = (await loaded()).production.sessions[0].id
  assert.equal((await send(url + 'session', { episode, stop })).status, 200)
  assert.ok((await loaded()).production.sessions[0].ended)
  const clip = { asset: target, next: state.assets.find((a) => a.title === '第二段').id }
  assert.equal((await send(blank + 'inspect', clip)).status, 400)
  assert.equal((await send(blank + 'splice', clip)).status, 400)
  assert.equal((await send(url + 'inspect', { asset: target, next: '../other' })).status, 400)
  const metrics = await send(url + 'inspect', { asset: target }).then((r) => r.json())
  assert.equal(metrics.samples, 4)
  assert.equal(metrics.stillPercent, 100)
  const comparison = await send(url + 'inspect', clip).then((r) => r.json())
  assert.ok(comparison.difference > 100 && comparison.compatible)
  const joined = await send(url + 'splice', clip)
  assert.equal(joined.status, 200)
  const saved = join(temp, 'joined.mp4')
  writeFileSync(saved, Buffer.from(await joined.arrayBuffer()))
  const probe = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-of',
      'json',
      '-show_entries',
      'stream=codec_type,duration',
      saved,
    ]),
  )
  assert.equal(probe.streams.length, 2)
  for (const stream of probe.streams) assert.ok(Math.abs(+stream.duration - 3) < 0.12)
  const preview = await fetch(url + 'assets/' + asset + '/preview')
  assert.equal(preview.status, 200)
  await preview.arrayBuffer()
  const res = await send(url + 'overlay', { asset, target })
  assert.equal(res.status, 200)
  const output = join(temp, 'result.mp4')
  writeFileSync(output, Buffer.from(await res.arrayBuffer()))
  const info = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', output]),
  )
  assert.equal(+info.streams[0].nb_frames, 20)
  assert.equal(info.streams[1].codec_type, 'audio')
  const pixel = (ss) =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-ss',
      ss,
      '-i',
      output,
      '-frames:v',
      '1',
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ])
  assert(pixel('0.2')[0] < 10 && pixel('1.5')[0] > 90)
  const upload = (name, body) =>
    fetch(url + 'assets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': name },
      body,
    }).then((r) => r.json())
  assert.deepEqual(await upload('alias.png', 'plate'), { id: 'master', reused: true })
  const pair = await Promise.all([upload('one.png', 'copy'), upload('two.png', 'copy')])
  assert(pair[0].id && pair[0].id === pair[1].id)
  assert.equal(readdirSync(join(dest, 'assets')).length, next.assets + 1)
})
