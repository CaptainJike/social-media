import { request } from 'node:http'
import { teamServer } from '../server/team.mjs'
import { strict as assert } from 'node:assert'
import { realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
export const origin = 'https://studio.example.invalid'
export async function team(t, options = {}, drill) {
  const root = drill?.trial ?? mkdtempSync(join(realpathSync(tmpdir()), 'studio-team-'))
  let now = Date.now(),
    app,
    base
  const issuer = drill?.issuer ?? 'https://identity.example.invalid'
  const codes = new Map()
  const provider = {
    issuer,
    authorize: (params) => issuer + '/?' + new URLSearchParams(params),
    exchange: async (url, checks) => {
      const id = url.searchParams.get('code'),
        row = codes.get(id)
      codes.delete(id)
      assert.equal(checks.expectedNonce, row.nonce)
      assert.equal(checks.expectedState, url.searchParams.get('state'))
      assert.ok(checks.pkceCodeVerifier)
      return { iss: issuer, sub: row.subject }
    },
  }
  const bootstrap = ['red', 'blue'].map((name) => ({
    name,
    owner: name + '-owner',
    admin: name + '-admin',
  }))
  function start(seed) {
    app = teamServer(root, { origin, provider, bootstrap: seed, clock: () => now, ...options })
    return new Promise((ok, fail) =>
      app.once('error', fail).listen(0, '127.0.0.1', () => {
        base = 'http://127.0.0.1:' + app.address().port
        ok()
      }),
    )
  }
  await start(drill ? undefined : bootstrap)
  const stop = () => new Promise((ok) => app.close(ok))
  t.after(async () => {
    if (app.listening) await stop()
    if (!drill) rmSync(root, { recursive: true, force: true })
  })
  async function call(cookie, path, method = 'GET', data, rev, extra = {}) {
    const resp = await new Promise((ok, fail) => {
      const req = request(
        base + '/api/v1/' + path,
        {
          method,
          headers: {
            host: new URL(origin).host,
            origin,
            'x-studio-action': '1',
            'idempotency-key': randomUUID(),
            cookie,
            'content-type': 'application/json',
            ...(rev != null ? { 'if-match': '"' + rev + '"' } : {}),
            ...extra,
          },
        },
        async (res) => {
          const bytes = []
          try {
            for await (const b of res) bytes.push(b)
            const buffer = Buffer.concat(bytes)
            ok({
              status: res.statusCode,
              headers: {
                get: (k) => res.headers[k],
                getSetCookie: () => res.headers['set-cookie'] || [],
              },
              buffer,
              json: () => (buffer.length ? JSON.parse(buffer) : null),
            })
          } catch (err) {
            fail(err)
          }
        },
      )
      req.on('error', fail)
      req.end(data == null ? undefined : Buffer.isBuffer(data) ? data : JSON.stringify(data))
    })
    const value = resp.headers.get('content-type')?.includes('application/json')
      ? await resp.json()
      : null
    return { status: resp.status, value, resp }
  }
  async function login(subject) {
    const initial = await call('', 'auth/start')
    assert.equal(initial.status, 302)
    const params = new URL(initial.resp.headers.get('location')).searchParams
    assert.equal(params.get('code_challenge_method'), 'S256')
    const id = randomUUID()
    codes.set(id, { subject, nonce: params.get('nonce') })
    const cb = await call(
      initial.resp.headers.getSetCookie()[0].split(';')[0],
      'auth/callback?code=' + id + '&state=' + params.get('state'),
    )
    assert.equal(cb.status, 303)
    const cookie = cb.resp.headers.getSetCookie()[1].split(';')[0]
    const req = (...args) => call(cookie, ...args)
    const me = (await req('me')).value
    return Object.assign(req, me, { subject, cookie })
  }
  return {
    get url() {
      return base
    },
    root,
    stop,
    login,
    call,
    provider,
    simulation: (space) => app.simulation(space),
    advance: (ms) => (now += ms),
    restart: async () => {
      await stop()
      await start()
    },
  }
}
export async function workspace(f, name = 'red') {
  const owner = await f.login(name + '-owner'),
    admin = await f.login(name + '-admin')
  const org = 'orgs/' + owner.organizations[0].id
  const res = await owner(org + '/spaces', 'POST', { label: '同名空间' })
  assert.equal(res.status, 201)
  const id = res.value.id
  async function invite(subject) {
    const u = await f.login(subject)
    const proof = (await owner(org + '/invitations', 'POST', { subject })).value.proof
    const joined = await u('invitations/accept', 'POST', { proof })
    assert.equal(joined.status, 200)
    return u
  }
  async function grant(u, role) {
    const r = await owner(org + '/spaces/' + id + '/grants', 'POST', { person: u.userId, role })
    assert.equal(r.status, 201)
    if (r.value.status === 'pending')
      assert.equal(
        (await admin(org + '/grants/' + r.value.id + '/confirm', 'POST', {}, 1)).status,
        200,
      )
    return r.value.id
  }
  return { owner, admin, org, id, invite, grant, path: 'spaces/' + id + '/' }
}
export async function studio(t, instance, name = 'red') {
  const f = instance ?? (await team(t))
  const w = await workspace(f, name)
  const e = await w.invite(name + '-editor')
  const grant = await w.grant(e, 'E')
  const m = await w.invite(name + '-manager')
  await w.grant(m, 'M')
  const call = (user, path, method, body, rev, extra) =>
    user(w.path + path, method, body, rev, extra)
  async function ok(...args) {
    const r = await call(...args)
    assert.ok(
      r.status >= 200 && r.status < 300,
      args[1] + ' ' + r.status + ' ' + JSON.stringify(r.value),
    )
    return r.value
  }
  const config = (kind, body, prev, state = 'published') =>
    ok(
      m,
      'config/' + kind + '/versions',
      'POST',
      { name: '同名', id: prev?.id, state, body },
      prev?.rev ?? 0,
    )
  const project = async (opts = {}) =>
    (await ok(e, 'projects', 'POST', { title: '合成项目', ...opts })).id
  const save = async (id, shots, opts = {}, rev = 0) => {
    const b = { script: '合成对白', shots, ...opts }
    const p = 'projects/' + id + '/'
    const { previewDigest } = await ok(e, p + 'preview', 'POST', b, rev)
    return ok(e, p + 'board', 'PUT', { ...b, previewDigest }, rev)
  }
  const asset = async (color = 'red') => {
    const { execFileSync } = await import('node:child_process')
    const bytes = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=' + color + ':s=160x90',
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      'pipe:1',
    ])
    const { id } = await ok(e, 'assets', 'POST', bytes, null, {
      'content-type': 'image/png',
      'x-file-name': 'same.png',
    })
    await ok(m, 'assets/' + id + '/rights', 'PUT', { allowed: true, reason: '合成样片' }, 0)
    return id
  }
  return { f, w, m, e, grant, call, ok, config, project, save, asset }
}
export const ref = ({ id, rev }) => ({ id, rev })
export const generation = (which = 'alpha') => ({
  adapter: which,
  model: which === 'alpha' ? 'still-a' : 'still-b',
  ratio: 'square',
})
