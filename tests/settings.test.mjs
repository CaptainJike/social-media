import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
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
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 7)
  check.close()
})
