import { request } from 'node:http'
import { teamServer } from '../server/team.mjs'
import { strict as assert } from 'node:assert'
import { realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
export const origin = 'https://studio.example.invalid'
export async function team(t, options = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'studio-team-'))
  let now = Date.now(),
    app,
    base
  const issuer = 'https://identity.example.invalid'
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
  await start(bootstrap)
  const stop = () => new Promise((ok) => app.close(ok))
  t.after(async () => {
    if (app.listening) await stop()
    rmSync(root, { recursive: true, force: true })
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
    login,
    call,
    provider,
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
