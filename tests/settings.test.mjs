import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  symlinkSync,
  readdirSync,
  copyFileSync,
  existsSync,
  realpathSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { server } from '../server/main.mjs'
import { registry } from '../storage/accounts.mjs'
import { openDatabase } from '../storage/database.mjs'
import { backup, restore } from '../tools/backup.mjs'
import { preflight } from '../modules/topics/preflight.mjs'
import { defaults, validFeed } from '../modules/topics/preferences.mjs'

function temp(t) {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'account checks-')))
  t.after(() => rmSync(r, { recursive: true, force: true }))
  return r
}
async function start(t, path) {
  const probes = []
  const app = server(path, {
    online: async (port) => {
      probes.push(port)
      return true
    },
  })
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  const close = () => (app.listening ? new Promise((ok) => app.close(ok)) : undefined)
  t.after(close)
  const url = 'http://127.0.0.1:' + app.address().port
  const ids = (await (await fetch(url + '/api/accounts')).json()).accounts.map((x) => x.id)
  return { probes, close, url, ids }
}
function api(url, id) {
  const base = url + '/w/' + id + '/api/'
  const read = async () => {
    const r = await fetch(base + 'state')
    assert.equal(r.status, 200)
    return r.json()
  }
  const post = async (endpoint, body, status = 200) => {
    const r = await fetch(base + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await r.json()
    assert.equal(r.status, status, data.error)
    return data
  }
  const cmd = async (body, status) =>
    post('action', { revision: (await read()).revision, ...body }, status)
  const patch = async (options, status) =>
    post('settings', { options, revision: (await read()).settingsRevision }, status)
  const link = async (body, status) =>
    post('connections', { revision: (await read()).settingsRevision, ...body }, status)
  return { base, read, cmd, post, patch, link }
}
function tree(dir) {
  mkdirSync(join(dir, 'demo'), { recursive: true })
  writeFileSync(
    join(dir, 'demo', 'project.json'),
    JSON.stringify({
      id: 'shared',
      name: 'MoliCat · 测试画布',
      canvases: [{ id: 'canvas', file: 'canvas.json' }],
    }),
  )
  writeFileSync(join(dir, 'demo', 'canvas.json'), '{"nodes":[],"edges":[]}')
}
function cut(dir) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'concat.json'), '{"name":"演示","video":{"width":640,"height":360}}')
  const path = join(dir, 'project.concat')
  writeFileSync(path, '{"concat-project":1,"lanes":{"main":{}},"items":{"a":{},"b":{}}}')
  return path
}
test('optional integrations isolate project roots, validate before replace, preserve source files across detach, restart and restore', async (t) => {
  const root = temp(t),
    data = join(root, 'data')
  const reg = registry(data),
    a = reg.create('甲'),
    b = reg.create('乙')
  reg.close()
  const { url, probes, close } = await start(t, data)
  const A = api(url, a.id),
    B = api(url, b.id)
  assert.deepEqual((await A.read()).connections, [])
  assert.equal((await fetch(A.base + 'queue')).status, 403)
  assert.equal((await B.read()).options.codex, false)
  assert.equal(probes.length, 0)
  const one = join(root, '一'),
    two = join(root, '二')
  tree(one)
  tree(two)
  const file = cut(join(root, '剪辑')),
    next = cut(join(root, '替换'))
  await A.link({ kind: 'opentv', op: 'add', path: data }, 400)
  await A.link({ kind: 'opentv', op: 'add', path: root }, 400)
  await A.link({ kind: 'opentv', op: 'add', path: join(root, '不存在') }, 400)
  await A.link({ kind: 'opentv', op: 'check', path: one })
  assert.equal((await A.read()).connections.length, 0)
  await Promise.all([
    A.link({ kind: 'opentv', op: 'add', path: one }),
    B.link({ kind: 'opentv', op: 'add', path: two }),
  ])
  assert.equal((await A.read()).projects[0].name, 'MoliCat · 测试画布')
  assert.equal((await B.read()).projects[0].id, 'shared')
  await A.link({ kind: 'opentv', op: 'replace', previous: one, path: two }, 400)
  await A.link({ kind: 'opentv', op: 'replace', previous: one, path: join(root, '剪辑') }, 400)
  assert.equal((await A.read()).connections[0].path, one)
  await A.link({ kind: 'concat', op: 'add', path: file })
  await B.link({ kind: 'concat', op: 'add', path: file }, 400)
  assert.equal((await A.read()).concat[0].items, 2)
  await A.link({ kind: 'concat', op: 'replace', path: next, previous: file })
  await A.patch({ port: 42222, codex: true })
  assert.equal((await fetch(A.base + 'queue')).status, 200)
  assert.equal((await fetch(B.base + 'queue')).status, 403)
  await A.read()
  assert.equal(probes.at(-1), 42222)
  await A.post('settings', { revision: 0, options: { codex: false } }, 409)
  await close()
  const restarted = await start(t, data)
  const again = api(restarted.url, a.id)
  const after = await again.read()
  assert.equal(after.options.codex, true)
  assert.equal(after.connections.length, 2)
  renameSync(one, join(root, 'removed'))
  writeFileSync(one, 'moved')
  assert.equal((await again.read()).projects.length, 0)
  assert.equal((await again.read()).connections.find((c) => c.kind === 'opentv').available, false)
  await again.link({ op: 'replace', kind: 'opentv', previous: one, path: join(root, 'removed') })
  await again.link({ op: 'remove', kind: 'opentv', previous: join(root, 'removed') })
  const count = restarted.probes.length
  assert.equal((await again.read()).projects.length, 0)
  assert.equal(restarted.probes.length, count)
  await again.patch({ codex: false })
  await restarted.close()
  const saved = join(root, 'backup'),
    dest = join(root, 'restore')
  backup(data, a.id, saved)
  const restored = restore(dest, saved)
  const restoreApp = await start(t, dest)
  const state = await api(restoreApp.url, restored.id).read()
  assert.equal(state.options.port, 42222)
  assert.equal(state.connections.length, 0)
  assert.equal(restoreApp.ids.length, 1)
  const clone = api(restoreApp.url, restored.id)
  await clone.link({ kind: 'opentv', op: 'add', path: join(root, 'removed') })
  assert.equal((await clone.read()).projects[0].id, 'shared')
  const original = await start(t, data)
  assert.deepEqual((await api(original.url, a.id).read()).projects, [])
  assert.equal((await api(original.url, b.id).read()).projects[0].id, 'shared')
  await original.close()
  assert(existsSync(file) && existsSync(next))
  assert.match(readFileSync(join(root, 'removed', 'demo', 'project.json'), 'utf8'), /MoliCat/)
})
test('versioned account defaults, independent content rules, platform and net follower observations', async (t) => {
  const dir = temp(t)
  const old = new DatabaseSync(join(dir, 'accounts.sqlite'))
  const id = randomUUID()
  old.exec(
    "CREATE TABLE accounts(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,preset TEXT NOT NULL CHECK(preset IN ('standard','molicat')), created INTEGER NOT NULL) STRICT",
  )
  old.prepare('INSERT INTO accounts VALUES(?,?,?,?)').run(id, '旧账号', 'molicat', 1)
  old.close()
  const accountDir = join(dir, 'accounts', id)
  mkdirSync(accountDir, { recursive: true })
  const db = new DatabaseSync(join(accountDir, 'studio.sqlite'))
  for (const name of [
    '001-studio',
    '002-profile',
    '003-library',
    '004-catalog',
    '005-research',
    '006-production',
  ]) {
    db.exec(
      readFileSync(new URL('../storage/migrations/' + name + '.sql', import.meta.url), 'utf8'),
    )
  }
  db.exec("PRAGMA user_version=6; UPDATE profile SET style='原始风格'")
  db.close()
  const reg = registry(dir)
  const custom = reg.create('独立模板', () => {}, 'travel')
  reg.close()
  const { url } = await start(t, dir)
  const A = api(url, id),
    B = api(url, custom.id)
  const legacy = await A.read()
  assert.equal(legacy.profile.style, '原始风格')
  assert.deepEqual(legacy.options, defaults('molicat'))
  assert.deepEqual((await B.read()).options, defaults('standard'))
  const setup = {
    kinds: ['城市'],
    budget: 0,
    currency: 'USD',
    feed: 'https://example.org/rss',
    windows: ['12h', '48h'],
    titleLimit: 3,
    lineLimit: 2,
    watchWords: ['测试'],
    ratio: 'square',
    language: 'auto',
    size: 120,
    color: '#aaaaaa',
  }
  await B.patch(setup)
  const flags = preflight({
    title: '四个汉字',
    text: '测试这句话',
    options: (await B.read()).options,
  }).issues
  assert.ok(flags.some((x) => x.includes('2 字')) && flags.some((x) => x.includes('测试')))
  assert.equal((await A.read()).options.budget, 10)
  for (const invalid of [
    { feed: 'http://localhost/feed' },
    { port: 1 },
    { size: 999 },
    { windows: ['xx'] },
    { kinds: [] },
    { codex: 'true' },
    { unknown: true },
    { plateAsset: 'not-in-current-library' },
  ])
    await B.patch(invalid, 400)
  for (const source of [
    'https://127.0.0.1/rss',
    'https://user@example.org/a',
    'https://example.org/a?q=1',
    'https://[::1]/feed',
  ])
    assert.equal(validFeed(source), false)
  await B.post('install', { part: 'other' }, 400)
  await B.cmd({ type: 'topic', title: '周末', budget: 0 }, 400)
  await B.cmd({ type: 'topic', title: '周末', kind: '其他', budget: 0 }, 400)
  const t1 = await B.cmd({ type: 'topic', title: '周末', kind: '城市', budget: 0 })
  await B.patch({ currency: 'CNY' }, 400)
  const project = await B.cmd({ type: 'choose', id: t1.topics[0].id })
  const info = {
    type: 'metrics',
    episode: project.episodes[0].id,
    platform: '旅行平台',
    window: '48h',
    url: 'https://example.org/1',
    startTotal: 9,
    endTotal: 6,
    followers: 2,
    startAt: '2026-01-01T00:00:00Z',
    endAt: '2026-01-03T00:00:00Z',
  }
  await B.cmd({ ...info, window: '24h' }, 400)
  await B.cmd({ ...info, startAt: '' }, 400)
  await B.cmd({ ...info, startAt: info.endAt }, 400)
  await B.cmd(info)
  const row = (await B.read()).metrics[0]
  assert.equal(row.endTotal - row.startTotal, -3)
  assert.equal(row.followers, 2)
  assert.equal(row.platform, '旅行平台')
  assert.equal((await A.read()).metrics.length, 0)
  const check = openDatabase(accountDir)
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 14)
  check.close()
})

async function project(client) {
  const { options } = await client.read()
  const state = await client.cmd({
    type: 'topic',
    title: '同名实验',
    kind: options.kinds[0],
    budget: 0,
    createProject: true,
  })
  return state.episodes[0].id
}
async function until(client, ready) {
  const end = Date.now() + 25000
  while (Date.now() < end) {
    const state = await client.read()
    if (ready(state)) return state
    await pause(250)
  }
  const s = await client.read()
  assert.fail(JSON.stringify([s.returns.status, s.captionVersions.map((v) => v.title), s.warnings]))
}
function clip(path, color, codec = 'libx264') {
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=' + color + ':s=160x90:r=10:d=1',
    '-c:v',
    codec,
    path,
  ])
}
test('Concat routes isolate accounts and versions, ignore partial inputs and catch up on restart', async (t) => {
  const root = temp(t),
    data = join(root, 'data')
  const reg = registry(data),
    a = reg.create('甲'),
    b = reg.create('乙'),
    dir = reg.root(a.id)
  reg.close()
  const app = await start(t, data)
  const A = api(app.url, a.id),
    B = api(app.url, b.id)
  const first = await project(A),
    second = await project(A),
    other = await project(B)
  const folder = join(root, '剪辑 一'),
    path = cut(folder),
    path2 = cut(join(root, '剪辑 二'))
  writeFileSync(
    path,
    JSON.stringify({ 'concat-project': 1, lanes: {}, media: { clip: { path: '原片.mp4' } } }),
  )
  const file = join(folder, '交付.mp4'),
    source = join(folder, '原片.mp4')
  clip(source, 'red')
  clip(join(folder, '忽略.part.mp4'), 'white')
  symlinkSync(source, join(folder, '外链.mp4'))
  writeFileSync(file, 'partial')
  await A.link({ op: 'add', kind: 'concat', path })
  await B.link({ op: 'add', kind: 'concat', path: path2 })
  await B.post('concat-route', { episode: other, path }, 400)
  await A.post('concat-route', { episode: other, path }, 404)
  await A.post('concat-route', { episode: first, path })
  await A.post('concat-route', { episode: second, path }, 409)
  await B.post('concat-route', { episode: other, path: path2 })
  const broken = await until(A, (s) => s.returns.status.issues.includes(first))
  assert.equal(broken.captionVersions.length, 0)
  clip(file, 'blue')
  const old = readFileSync(file)
  copyFileSync(file, join(folder, '改名.mp4'))
  copyFileSync(file, join(root, '剪辑 二', '交付.mp4'))
  const s = await until(
    A,
    (s) => s.captionVersions.length === 1 && !s.returns.status.pending.length,
  )
  const v = s.captionVersions[0]
  assert.equal(v.episodeId, first)
  assert.equal(v.frames, 10)
  assert.equal(v.kind, 'concat')
  const duplicate = (await until(B, (s) => s.captionVersions.length === 1)).captionVersions[0]
  assert.equal(duplicate.episodeId, other)
  assert.notEqual(duplicate.key, v.key)
  assert.equal((await fetch(app.url + v.url.replace(a.id, b.id))).status, 404)
  const review = { type: 'review', version: v.key, episode: first, result: '通过' }
  await A.cmd({ ...review, episode: second }, 400)
  await A.cmd(review)
  clip(file, 'green')
  const updated = await until(A, (s) => s.captionVersions.length === 2)
  assert.equal(updated.captionVersions[0].number, 2)
  assert.equal(updated.reviews[0].version, v.key)
  assert.deepEqual(Buffer.from(await (await fetch(app.url + v.url)).arrayBuffer()), old)
  writeFileSync(join(folder, '交付.srt'), '1\n00:00:00,000 --> 00:00:00,900\n样片')
  const third = await until(A, (s) => s.captionVersions.length === 3)
  assert.match(third.captionVersions[0].cues, /样片/)
  assert.equal(third.captionVersions[0].url, updated.captionVersions[0].url)
  assert.equal(readdirSync(join(dir, 'returns')).filter((n) => n.endsWith('.mp4')).length, 2)
  await A.post('concat-route', { episode: second, path, remove: true }, 409)
  await app.close()
  clip(join(folder, '新片.mov'), 'red')
  clip(join(folder, '另存.webm'), 'green', 'libvpx-vp9')
  const secondApp = await start(t, data)
  const again = api(secondApp.url, a.id)
  const more = await until(again, (s) => s.captionVersions.length === 5)
  assert.equal(more.captionVersions.at(-1).key, v.key)
  for (const f of ['mov', 'webm']) {
    const id = more.captionVersions
      .find((v) => v.format === f)
      .url.split('/')
      .pop()
    const proxy = await fetch(again.base + 'returns/' + id + '/preview')
    assert.equal(proxy.status, 200)
    assert.equal(Buffer.from(await proxy.arrayBuffer()).toString('ascii', 4, 8), 'ftyp')
  }
  await again.post('concat-route', { episode: first, path, remove: true })
  await again.post('concat-route', { episode: second, path })
  await again.link({ op: 'remove', kind: 'concat', previous: path })
  assert.deepEqual((await again.read()).returns.routes, [])
  await again.post('concat-route', { episode: first, path }, 400)
  assert(existsSync(file))
  await secondApp.close()
})

test('OpenTV identifies final assets only, preserves legacy review keys, and restores without links', async (t) => {
  const root = temp(t),
    data = join(root, 'data'),
    parent = join(root, '画布')
  tree(parent)
  const dir = join(parent, 'demo'),
    out = join(dir, '导出'),
    assets = join(dir, 'assets', 'videos')
  mkdirSync(out)
  mkdirSync(assets, { recursive: true })
  const file = join(out, '交付.mp4')
  clip(file, 'blue')
  writeFileSync(join(out, '交付.srt'), '1\n00:00:00,000 --> 00:00:00,900\n字幕')
  clip(join(assets, '交付.mp4'), 'red')
  clip(join(assets, '源.mp4'), 'pink')
  writeFileSync(
    join(dir, 'assets-index.json'),
    JSON.stringify({
      'assets/videos/源.mp4': { category: 'video' },
      'assets/videos/交付.mp4': { role: 'final', projectId: 'shared' },
      'assets/videos/../../导出/交付.mp4': { role: 'final' },
    }),
  )
  const app = await start(t, data)
  const id = app.ids[0],
    A = api(app.url, id)
  await A.link({ kind: 'opentv', path: parent, op: 'add' })
  const first = await project(A)
  const legacy = (await A.read()).projects[0].exports[0]
  await A.cmd({ type: 'bind', project: 'shared', episode: first })
  const s = await until(A, (s) => s.projects[0]?.exports.filter((v) => v.returned).length === 2)
  assert.equal(s.projects[0].exports.length, 2)
  assert(
    s.projects[0].exports.some(
      (x) => x.key === legacy.key && x.cues === legacy.cues && x.url === legacy.url,
    ),
  )
  await A.cmd({ type: 'note', episode: first, version: legacy.key, time: 0.1, text: '修改颜色' })
  await A.cmd({ type: 'unbind', project: 'shared', episode: first })
  const rec = await A.read()
  assert.equal(rec.captionVersions.length, 2)
  assert(rec.captionVersions.every((x) => x.episodeId === first))
  const cutFile = cut(join(root, '绑定'))
  await A.link({ op: 'add', kind: 'concat', path: cutFile })
  await A.post('concat-route', { episode: first, path: cutFile })
  await app.close()
  const archive = join(root, '备份'),
    copy = join(root, '恢复')
  backup(data, id, archive)
  const restored = restore(copy, archive)
  const app2 = await start(t, copy)
  const state = await api(app2.url, restored.id).read()
  assert.equal(state.connections.length, 0)
  assert.equal(state.returns.routes.length, 0)
  assert.equal(state.captionVersions.length, 2)
  assert.equal(state.notes[0].version, legacy.key)
  const raw = await fetch(app2.url + state.captionVersions.find((x) => x.key === legacy.key).url)
  assert.deepEqual(Buffer.from(await raw.arrayBuffer()), readFileSync(file))
})

test('observations correct by id without insert or collision and validate numbers independently', async (t) => {
  const dir = temp(t),
    r = registry(dir)
  const [a, b] = ['甲', '乙'].map((n) => r.create(n).id)
  r.close()
  const { url, close } = await start(t, dir)
  const A = api(url, a),
    B = api(url, b)
  const episode = await project(A),
    other = await project(B)
  const row = {
    type: 'metrics',
    episode,
    url: 'https://example.org/a',
    window: '24h',
    plays: 9999999,
  }
  const id = (await A.cmd(row)).metrics[0].id
  const change = {
    ...row,
    id,
    url: 'https://example.org/b',
    plays: 10000000,
    followers: 0,
    hours: '0.75',
  }
  const fixed = await A.cmd(change)
  assert.deepEqual(
    fixed.metrics.map((m) => m.id),
    [id],
  )
  assert.equal(fixed.metrics[0].retention, null)
  await A.cmd(row)
  const before = await A.read()
  await A.cmd({ ...row, id }, 409)
  await A.cmd(row, 409)
  await A.cmd({ ...change, revision: fixed.revision }, 409)
  await B.cmd({ ...change, episode: other }, 400)
  for (const fields of [
    { plays: -1 },
    { plays: 0.1 },
    { followers: 2 ** 53 },
    { finish: 101 },
    { hours: '-2' },
  ])
    await A.cmd({ ...change, ...fields }, 400)
  assert.deepEqual((await A.read()).metrics, before.metrics)
  await close()
  assert.deepEqual((await api((await start(t, dir)).url, a).read()).metrics, before.metrics)
})
test('one personal clock across accounts, explicit handoff, stale confirmation and recovery', async (t) => {
  const dir = temp(t),
    r = registry(dir)
  const [a, b] = ['甲', '乙'].map((n) => r.create(n).id)
  r.close()
  const { url, close } = await start(t, dir)
  const A = api(url, a),
    B = api(url, b)
  const [first, second, third] = [await project(A), await project(A), await project(B)]
  const startAt = (episode) => ({ episode, stage: '剪辑' })
  const old = await A.post('session', startAt(first))
  const conflict = await A.post('session', startAt(second), 409)
  assert.ok(conflict.code)
  assert.equal((await A.read()).production.sessions[0].ended, null)
  await B.post('session', startAt(first), 400)
  const current = await B.post('session', startAt(third), 409)
  const switched = await B.post('session', { ...startAt(third), replace: current.code })
  await A.post('session', { ...startAt(second), replace: conflict.code }, 409)
  assert.equal(
    (await A.read()).production.sessions.find((x) => x.id === old.id).ended,
    switched.started,
  )
  await close()
  const next = await start(t, dir),
    b2 = api(next.url, b)
  assert.equal((await b2.read()).production.sessions[0].ended, null)
  await b2.post('session', { episode: third, stop: switched.id, ended: switched.started - 1 }, 400)
  await b2.post('session', { episode: third, stop: switched.id, ended: switched.started })
  const results = await Promise.all(
    [
      [a, second],
      [b, third],
    ].map(([account, id]) =>
      fetch(api(next.url, account).base + 'session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(startAt(id)),
      }),
    ),
  )
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409])
})
