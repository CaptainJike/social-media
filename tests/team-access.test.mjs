import { digest } from '../storage/identity.mjs'
import { writeFileSync, chmodSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { statSync, symlinkSync, renameSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { allows, permissions } from '../server/policy.mjs'
import { teamServer } from '../server/team.mjs'
import { authorize } from '../server/policy.mjs'
import { team, workspace, origin } from './team-fixture.mjs'
import { registry } from '../storage/accounts.mjs'
import { DatabaseSync } from 'node:sqlite'

test('A03 independently check nine roles by 26 actions, no implicit permissions', () => {
  const byRole = {
    M: [
      'space.enter',
      'space.manage',
      'config.read',
      'config.write',
      'project.read',
      'asset.preview',
      'artifact.view',
      'job.read',
      'job.cancel',
      'integration.manage',
    ],
    E: [
      'space.enter',
      'config.read',
      'project.read',
      'project.write',
      'asset.write',
      'asset.preview',
      'asset.download',
      'artifact.view',
      'artifact.export',
      'job.create',
      'job.read',
      'job.cancel',
      'analytics.write',
    ],
    R: [
      'space.enter',
      'config.read',
      'project.read',
      'asset.preview',
      'artifact.view',
      'review.decide',
    ],
    P: [
      'space.enter',
      'config.read',
      'artifact.view',
      'delivery.prepare',
      'delivery.confirm',
      'analytics.write',
    ],
    F: ['space.enter', 'budget.manage', 'spend.approve', 'cost.read', 'cost.reconcile'],
    K: ['space.enter', 'credential.manage'],
    D: ['space.enter', 'config.read', 'transfer.approve'],
    V: ['space.enter', 'config.read', 'project.read', 'asset.preview', 'artifact.view'],
    A: ['space.enter', 'audit.read'],
  }
  let n = 0
  for (const [role, actions] of Object.entries(byRole)) {
    for (const action of Object.keys(permissions)) {
      assert.equal(allows([role], action), actions.includes(action))
      n++
    }
    assert.equal(allows([role], 'unmapped'), false)
  }
  assert.equal(n, 234)
  assert.equal(allows([''], 'project.write'), false)
})
async function add(u, w) {
  const pic = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=160x160',
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    'pipe:1',
  ])
  const r = await u(w.path + 'assets', 'POST', pic, null, {
    'x-file-name': 'same.png',
    'content-type': 'image/png',
  })
  assert.equal(r.status, 201, JSON.stringify(r.value))
  return [pic, r.value.id]
}
test('A04 A05 A06 A08 A09: independent scopes, preview, ranges, restart and symlink refusal', async (t) => {
  const f = await team(t),
    a = await workspace(f),
    b = await workspace(f, 'blue')
  const x = await a.invite('x'),
    y = await b.invite('y'),
    v = await a.invite('viewer')
  await a.grant(x, 'E')
  await b.grant(y, 'E')
  await a.grant(v, 'V')
  for (const [w, u] of [
    [a, x],
    [b, y],
  ]) {
    const r = await u(w.path + 'projects', 'POST', { title: 'same' })
    assert.equal(r.status, 201)
    assert.equal(
      (await v(w.path + 'projects', 'POST', { title: 'same' })).status,
      w === a ? 403 : 404,
    )
    const other = w === a ? b : a
    assert.equal((await u(other.path + 'projects')).status, 404)
    assert.equal((await (w === a ? y : x)(other.path + 'projects/' + r.value.id)).status, 404)
  }
  const [[pic, aid], [, bid]] = await Promise.all([add(x, a), add(y, b)])
  assert.notEqual(aid, bid)
  const media = a.path + 'assets/' + aid + '/versions/1/'
  const bytes = await x(media + 'content', 'GET', null, null, { range: 'bytes=2-23' })
  assert.equal(bytes.status, 206)
  assert.deepEqual(bytes.resp.buffer, pic.subarray(2, 24))
  assert.equal((await x(media + 'content', 'HEAD')).status, 200)
  assert.equal(
    (await x(media + 'content', 'GET', null, null, { range: 'bytes=90000-' })).status,
    416,
  )
  assert.equal((await v(media + 'content', 'HEAD')).status, 403)
  assert.equal((await v(media + 'preview')).status, 200)
  assert.equal((await y(media + 'preview')).status, 404)
  assert.equal((await x(a.path + 'assets/' + bid + '/versions/1/content')).status, 404)
  for (const route of [
    'state',
    'action',
    'install',
    'captions',
    'knowledge',
    'queue',
    'media',
    'returns',
    'reveal-edit',
    'costs/unknown',
  ])
    assert.equal((await x(a.path + route)).status, 404)
  assert.equal((await x('../../w/' + a.id + '/api/state')).status, 404)
  assert.equal((await x(a.path + 'audit-events')).status, 403)
  assert.ok(!JSON.stringify((await v(a.path + 'assets')).value).includes('assets/'))
  await f.restart()
  assert.deepEqual((await x(media + 'content')).resp.buffer, pic)
  const dir = join(f.root, 'accounts', a.id)
  assert.equal(statSync(dir).mode & 0o077, 0)
  const original = join(dir, 'assets', aid + '.png')
  assert.equal(statSync(original).mode & 0o077, 0)
  writeFileSync(original, Buffer.alloc(pic.length))
  assert.equal((await x(media + 'content')).status, 409)
  renameSync(original, original + '.old')
  symlinkSync(original + '.old', original)
  assert.equal((await x(media + 'content')).status, 404)
  const other = join(f.root, 'accounts', b.id, 'assets', bid + '.png')
  assert.deepEqual(readFileSync(other), pic)
})
test('A07 A10: revocation invalidates held work and old sessions, no dual writer or fallback', async (t) => {
  const f = await team(t),
    a = await workspace(f),
    x = await a.invite('member')
  const id = await a.grant(x, 'E')
  const info = (await x(a.path + 'context')).value
  assert.ok(info.actions.includes('job.create'))
  assert.throws(() => teamServer(f.root, { origin, provider: f.provider }))
  assert.throws(() => registry(f.root))
  assert.equal(
    (
      await a.owner(a.org + '/spaces/' + a.id + '/grants', 'POST', {
        person: a.owner.userId,
        role: 'E',
      })
    ).status,
    403,
  )
  assert.equal(
    (await a.owner(a.org + '/spaces/' + a.id + '/grants/' + id, 'DELETE', null, 2)).status,
    204,
  )
  assert.equal((await x(a.path + 'projects', 'POST', { title: 'late' })).status, 401)
  const next = await f.login('member')
  assert.equal((await next(a.path + 'context')).status, 404)
  assert.throws(
    () =>
      authorize(
        { session: () => x.userId, visible: () => [{ ...info, epoch: info.epoch + 1 }] },
        'held',
        a.id,
        'job.create',
        info.epoch,
      ),
    /POLICY_CHANGED/,
  )
  const db = new DatabaseSync(join(f.root, '.team', 'identity.sqlite'), { readOnly: true })
  assert.ok(db.prepare("SELECT count(*) AS n FROM events WHERE action='revoke'").get().n)
  db.close()
})
test('A03 conflict, A10 failed identity provider never falls back to personal access', async (t) => {
  const f = await team(t),
    a = await workspace(f),
    x = await a.invite('custodian')
  await a.grant(x, 'K')
  const pending = await a.owner(a.org + '/spaces/' + a.id + '/grants', 'POST', {
    person: x.userId,
    role: 'F',
  })
  assert.equal(
    (await a.admin(a.org + '/grants/' + pending.value.id + '/confirm', 'POST', {}, 1)).status,
    409,
  )
  f.provider.exchange = async () => {
    throw Error('offline')
  }
  await assert.rejects(f.login('blocked'), /401/)
  assert.equal((await f.call('', 'spaces')).status, 401)
})
test(
  'A07 live revocation closes an authorized stream and aborts remaining reads',
  { timeout: 12000 },
  async (t) => {
    const f = await team(t),
      a = await workspace(f),
      u = await a.invite('media-editor')
    const gid = await a.grant(u, 'E')
    const [, asset] = await add(u, a)
    // Reserve a sparse synthetic payload so that backpressure keeps the stream open.
    const { truncateSync } = await import('node:fs')
    const { get } = await import('node:http')
    const fixtureFile = join(f.root, 'accounts', a.id, 'assets', asset + '.png')
    truncateSync(fixtureFile, 64 * 1024 * 1024)
    const db = new DatabaseSync(join(f.root, 'accounts', a.id, 'studio.sqlite'))
    db.prepare('UPDATE files SET digest=? WHERE asset=?').run(
      digest(readFileSync(fixtureFile)),
      asset,
    )
    db.close()
    const path = f.url + '/api/v1/' + a.path + 'assets/' + asset + '/versions/1/content'
    const res = await new Promise((ok, fail) =>
      get(path, { headers: { host: new URL(origin).host, cookie: u.cookie } }, ok).on(
        'error',
        fail,
      ),
    )
    assert.equal(res.statusCode, 200)
    res.pause()
    const closed = new Promise((ok) => {
      res.on('error', () => {})
      res.once('close', ok)
    })
    const start = performance.now()
    assert.equal(
      (await a.owner(a.org + '/spaces/' + a.id + '/grants/' + gid, 'DELETE', null, 2)).status,
      204,
    )
    await new Promise((done) => setTimeout(done, 650))
    res.resume()
    await closed
    assert.ok(performance.now() - start < 5000)
    assert.equal(res.complete, false)
  },
)
test('A08: private team root, no alternate account registry or accessible shared directory', async (t) => {
  const { mkdtempSync, realpathSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'local-ownership-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = registry(join(dir, 'a')),
    b = registry(join(dir, 'b'))
  const one = a.create('same'),
    two = a.create('other')
  const owner = a.localOwner(one.id)
  assert.ok(owner && a.localOwner(two.id) === owner)
  assert.notEqual(b.localOwner(b.create('same').id), owner)
  a.close()
  b.close()
  const again = registry(join(dir, 'a'))
  assert.equal(again.localOwner(one.id), owner)
  assert.throws(() => again.claimLocal('unknown'), /不存在/)
  again.close()
  const f = await team(t)
  await f.stop()
  chmodSync(f.root, 0o755)
  assert.throws(() => teamServer(f.root, { origin, provider: f.provider }), /PRIVATE_ROOT_REQUIRED/)
  chmodSync(f.root, 0o700)
})
test('A01 A09: one browser profile changes sessions, reopens same-name spaces without cached grants', async (t) => {
  const { chromium } = await import('playwright-core')
  const f = await team(t),
    a = await workspace(f),
    b = await workspace(f)
  const u = await a.invite('creator-one'),
    v = await b.invite('creator-two')
  const grant = await a.grant(u, 'E')
  await b.grant(v, 'V')
  await u(a.path + 'projects', 'POST', { title: 'private-project-one' })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block' })
  // Only the synthetic origin exists. Forward the browser cookie to the real local handler.
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/')
      return route.fulfill({ contentType: 'text/html', body: '<main>Test</main>' })
    if (!url.pathname.startsWith('/api/v1/')) return route.abort()
    const cookie = await req.headerValue('cookie')
    const out = await f.call(cookie ?? '', url.pathname.slice(8), req.method())
    return route.fulfill({
      status: out.status,
      body: out.resp.buffer,
      headers: {
        'cache-control': out.resp.headers.get('cache-control'),
        'content-type': 'application/json',
      },
    })
  })
  const page = await context.newPage()
  const enter = async (user) => {
    await context.addCookies([
      {
        name: '__Host-session',
        value: user.cookie.split('=')[1],
        url: origin + '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
    await page.goto(origin + '/')
  }
  const get = (path) =>
    page.evaluate(async (p) => {
      const resp = await fetch('/api/v1/' + p)
      return {
        status: resp.status,
        cache: resp.headers.get('cache-control'),
        text: await resp.text(),
      }
    }, path)
  await enter(u)
  const first = await get(a.path + 'projects')
  assert.match(first.text, /private-project-one/)
  assert.equal(first.cache, 'no-store')
  assert.equal((await get(b.path + 'projects')).status, 404)
  assert.equal((await u('session', 'DELETE')).status, 204)
  await page.reload()
  assert.equal((await get(a.path + 'projects')).status, 401)
  await enter(v)
  assert.equal((await get(a.path + 'projects')).status, 404)
  assert.equal((await get(b.path + 'projects')).text, '[]')
  assert.deepEqual(
    await page.evaluate(async () => [
      document.cookie,
      localStorage.length,
      sessionStorage.length,
      (await caches.keys()).length,
    ]),
    ['', 0, 0, 0],
  )
  await enter(await f.login(u.subject))
  assert.match((await get(a.path + 'projects')).text, /private-project-one/)
  await a.owner(a.org + '/spaces/' + a.id + '/grants/' + grant, 'DELETE', null, 2)
  await page.reload()
  assert.equal((await get(a.path + 'projects')).status, 401)
  await enter(await f.login(u.subject))
  assert.equal((await get(a.path + 'projects')).status, 404)
})
