import test from 'node:test'
import assert from 'node:assert/strict'
import { team, workspace } from './team-fixture.mjs'
import { server } from '../server/main.mjs'

test('B1 A01 two issuers of invitations, isolated sessions, invite-only directory, expiration', async (t) => {
  const f = await team(t)
  const a = await workspace(f),
    b = await workspace(f, 'blue')
  const x = await a.invite('one'),
    y = await b.invite('two'),
    z = await f.login('guest')
  assert.deepEqual((await x('spaces')).value, [])
  await a.grant(x, 'E')
  await b.grant(y, 'R')
  for (const [u, expected] of [
    [x, [a.id]],
    [y, [b.id]],
    [z, []],
    [a.owner, []],
  ]) {
    assert.deepEqual(
      (await u('spaces')).value.map((r) => r.id),
      expected,
    )
  }
  assert.equal((await z(a.org + '/members')).status, 404)
  assert.equal((await x('session', 'DELETE')).status, 204)
  assert.equal((await x('me')).status, 401)
  assert.throws(() => server(f.root), /部署模式/)
  await f.restart()
  assert.equal((await y('spaces')).value[0].id, b.id)
  f.advance(1800001)
  assert.equal((await y('spaces')).status, 401)
})
test('B1 A02 invitation ownership, owner transfer, last owner, stale requests and CSRF', async (t) => {
  const f = await team(t),
    a = await workspace(f)
  const user = await f.login('new'),
    stranger = await f.login('not-invited')
  const proof = (await a.owner(a.org + '/invitations', 'POST', { subject: user.subject })).value
    .proof
  const accept = (u) => u('invitations/accept', 'POST', { proof })
  assert.equal((await accept(stranger)).status, 404)
  assert.equal((await accept(user)).status, 200)
  assert.equal((await accept(user)).status, 404)
  assert.equal(
    (await a.owner(a.org + '/members/' + a.owner.userId, 'PATCH', { active: false }, 1)).status,
    409,
  )
  assert.equal(
    (await user('session', 'DELETE', null, null, { origin: 'https://other.invalid' })).status,
    403,
  )
  const move = a.org + '/owner-transfers'
  const offer = await a.owner(move, 'POST', { person: user.userId }, 1)
  assert.equal((await user(move + '/' + offer.value.id + '/accept', 'POST', {}, 1)).status, 200)
  assert.equal((await a.owner('me')).status, 401)
  assert.equal((await user('me')).value.organizations[0].role, 'owner')
})
