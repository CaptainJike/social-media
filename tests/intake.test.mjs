import { tempDir, listen, postJson } from './helpers.mjs'
import { python } from '../tools/runtime.mjs'
import test from 'node:test'
import assert, { deepEqual, equal, match, throws } from 'node:assert/strict'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { registry } from '../storage/accounts.mjs'
import { server } from '../server/main.mjs'
import { openDatabase } from '../storage/database.mjs'
import { backup, restore } from '../tools/backup.mjs'

test('catalog: isolated preview, rollback, deduplication, typed data, reimport, restore and video reuse', async (t) => {
  const temp = tempDir(t, 'studio-intake-')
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
    throws(() => intake(id, '--apply'), /数据目录不兼容/)
    throws(() => py(['tools/legacy/checkout.py', id, join(temp, 'copy')]), /数据目录不兼容/)
    rmSync(path)
  }
  throws(() => intake(other, '--apply'), /MoliCat/)
  const plan = intake(id)
  equal(plan.face_parts, 2)
  equal(plan.asset_sources, 11)
  equal(plan.newObjects, 9)
  const csv = join(source, '视频生成耗时.csv')
  const raw = readFileSync(csv)
  writeFileSync(csv, 'invalid')
  throws(() => intake(id, '--apply'), /表头/)
  deepEqual(readdirSync(join(dest, 'assets')), ['master.png'])
  writeFileSync(csv, raw)
  deepEqual(intake(id, '--apply'), { ...plan, apply: true })
  equal(intake(id, '--apply').newObjects, 0)
  writeFileSync(csv, raw.toString().replace('09876543212345678901', '22'))
  throws(() => intake(id, '--apply'), /不同内容/)
  writeFileSync(csv, raw)
  const selection = join(source, 'selection.json')
  const history = (...args) => intake(id, '--selection', selection, ...args)
  const selected = history()
  equal(selected.selected, 3)
  equal(selected.skipped, 1)
  equal(selected.research, 1)
  equal(selected.newObjects, 3)
  const invalid = join(source, 'invalid.json')
  writeFileSync(invalid, '{}')
  throws(() => intake(id, '--selection', invalid, '--apply'), /清单/)
  deepEqual(history('--apply'), { ...selected, apply: true })
  equal(history('--apply').newObjects, 0)
  const manifest = join(source, 'production.json')
  const production = (...args) => intake(id, '--production', manifest, ...args)
  const next = production()
  equal(next.newObjects, 7)
  equal(next.production_markers, 1)
  equal(next.production_events, 1)
  equal(next.export_samples, 1)
  equal(next.screening_examples, 1)
  const original = readFileSync(manifest)
  const broken = JSON.parse(original)
  broken['创作稿/工程/第二段.mp4'].sha256 = 'changed'
  writeFileSync(manifest, JSON.stringify(broken))
  throws(() => production('--apply'), /源文件已变化/)
  writeFileSync(manifest, original)
  throws(() => intake(other, '--production', manifest, '--apply'), /MoliCat/)
  deepEqual(production('--apply'), { ...next, apply: true })
  equal(production('--apply').newObjects, 0)
  const snap = join(temp, 'backup'),
    recovery = join(temp, 'restored')
  backup(data, id, snap)
  const recovered = restore(recovery, snap)
  const restored = registry(recovery)
  const db = openDatabase(restored.root(recovered.id))
  equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, next.assets)
  equal(db.prepare('SELECT count(*) AS n FROM connections').get().n, 0)
  equal(
    db.prepare('SELECT platform_id FROM generation_runs').get().platform_id,
    '09876543212345678901',
  )
  db.close()
  restored.close()
  rmSync(source, { recursive: true })
  const destination = join(temp, 'new project')
  const checkout = ['tools/legacy/checkout.py', id, destination]
  throws(() => py(['tools/legacy/checkout.py', other, destination]), /没有已导入/)
  py(checkout)
  match(readFileSync(join(destination, '创作稿/工程/参考.py'), 'utf8'), /never run/)
  throws(() => py(checkout), /不存在的目录/)
  const app = server(data, { online: async () => false })
  const { origin } = await listen(t, app)
  const base = origin + '/w/'
  const url = base + id + '/api/',
    blank = base + other + '/api/'
  const state = await fetch(url + 'state').then((r) => r.json())
  const view = async (base, name) => (await fetch(base + 'state?view=' + name)).json()
  const [desk, topics, fees, report, empty] = await Promise.all([
    view(url,'desk'), view(url,'topics'), view(url,'fees'), view(url,'report'), view(blank,'topics'),
  ])
  equal(desk.research, undefined)
  equal(desk.production.events, undefined)
  deepEqual(empty.research, [])
  deepEqual({ ...desk, ...topics, ...fees, ...report, production: {
    ...desk.production, ...topics.production, ...fees.production,
  } }, state)
  const [candidate] = state.research
  equal(candidate.value, 45)
  equal(candidate.source_url, null)
  equal(candidate.needs_quota, 0)
  deepEqual((await fetch(blank + 'state').then((r) => r.json())).research, [])
  equal(state.assets.filter((x) => x.collections.includes('样例作品')).length, 3)
  const text = 'assets/' + state.assets.find((x) => x.format === 'docx').id + '/text'
  equal((await fetch(url + text).then((r) => r.json())).body, '操作模板')
  equal((await fetch(blank + text)).status, 404)
  equal(state.production.examples.length, 1)
  deepEqual((await fetch(blank + 'state').then((r) => r.json())).production.examples, [])
  const timeline = state.assets.find((a) => a.hasMarkers)
  deepEqual(state.assets.find((a) => a.title === '说明').related, [timeline.id])
  const markers = 'assets/' + timeline.id + '/markers'
  equal((await fetch(blank + markers)).status, 404)
  equal((await fetch(url + markers).then((r) => r.json()))[0].end, 1.5)
  const run = state.generationRuns[0],
    obs = state.observations[0]
  equal(run.credits, 7)
  equal(run.queue_seconds, null)
  equal(state.assets.find((x) => x.id === run.asset).usage, 'h3')
  equal(obs.plays, 0)
  equal(obs.skip_2s, 45.25)
  equal(obs.followers, null)
  equal(state.assets.find((x) => x.aliases.includes('02-logo/copy.png')).parts.length, 2)
  deepEqual((await fetch(blank + 'state').then((r) => r.json())).generationRuns, [])
  const asset = state.assets.find((x) => x.usage === 'overlay').id
  const target = state.assets.find((x) => x.usage === 'portrait').id
  const topic = { type: 'topic', title: '测试', asset, kind: '经验分享', revision: 0, budget: 0 }
  equal((await postJson(blank + 'action', topic)).status, 400)
  equal((await postJson(url + 'action', topic)).status, 200)
  equal((await postJson(blank + 'overlay', { asset, target })).status, 400)
  equal((await postJson(url + 'overlay', { asset, target: '../fake' })).status, 400)
  const loaded = async () => fetch(url + 'state').then((r) => r.json())
  const current = await loaded()
  equal(
    (
      await postJson(url + 'action', {
        type: 'choose',
        id: current.topics[0].id,
        revision: current.revision,
      })
    ).status,
    200,
  )
  const episode = (await loaded()).episodes[0].id
  const start = { episode, stage: '剪辑' }
  equal((await postJson(blank + 'session', start)).status, 400)
  const concurrent = await Promise.all([postJson(url + 'session', start), postJson(url + 'session', start)])
  deepEqual(concurrent.map((r) => r.status).sort(), [200, 409])
  equal((await postJson(url + 'session', { episode, stop: 'stale' })).status, 409)
  const stop = (await loaded()).production.sessions[0].id
  equal((await postJson(url + 'session', { episode, stop })).status, 200)
  assert((await loaded()).production.sessions[0].ended)
  const clip = { asset: target, next: state.assets.find((a) => a.title === '第二段').id }
  equal((await postJson(blank + 'inspect', clip)).status, 400)
  equal((await postJson(blank + 'splice', clip)).status, 400)
  equal((await postJson(url + 'inspect', { asset: target, next: '../other' })).status, 400)
  const metrics = await postJson(url + 'inspect', { asset: target }).then((r) => r.json())
  equal(metrics.samples, 4)
  equal(metrics.stillPercent, 100)
  const comparison = await postJson(url + 'inspect', clip).then((r) => r.json())
  assert(comparison.difference > 100 && comparison.compatible)
  const joined = await postJson(url + 'splice', clip)
  equal(joined.status, 200)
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
  equal(probe.streams.length, 2)
  for (const stream of probe.streams) assert(Math.abs(+stream.duration - 3) < 0.12)
  const preview = await fetch(url + 'assets/' + asset + '/preview')
  equal(preview.status, 200)
  await preview.arrayBuffer()
  const res = await postJson(url + 'overlay', { asset, target })
  equal(res.status, 200)
  const output = join(temp, 'result.mp4')
  writeFileSync(output, Buffer.from(await res.arrayBuffer()))
  const info = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', output]),
  )
  equal(+info.streams[0].nb_frames, 20)
  equal(info.streams[1].codec_type, 'audio')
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
  deepEqual(await upload('alias.png', 'plate'), { id: 'master', reused: true })
  const pair = await Promise.all([upload('one.png', 'copy'), upload('two.png', 'copy')])
  assert(pair[0].id && pair[0].id === pair[1].id)
  equal(readdirSync(join(dest, 'assets')).length, next.assets + 1)
})
