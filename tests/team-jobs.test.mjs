import { rehearsal } from '../tools/rehearsal.mjs'
import { registry } from '../storage/accounts.mjs'
import { rmSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { studio, team, generation } from './team-fixture.mjs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
async function setup(t, f, name = 'red', adapter = 'alpha', mixed = false) {
  const s = await studio(t, f, name)
  const { w, e, ok, call, project, save } = s
  async function member(role) {
    const u = await w.invite(name + '-' + role)
    await w.grant(u, role)
    return u
  }
  const k = await member('K'),
    d = await member('D'),
    fin = await member('F')
  const p = await project(),
    base = 'projects/' + p + '/'
  const shots = Array.from({ length: 6 }, (_, i) => ({
    visual: '合成' + i,
    generation: { ...generation(adapter), ...(adapter === 'alpha' ? { params: { seed: i } } : {}) },
  }))
  if (mixed) {
    shots.length = 3
    shots[1].generation = generation('beta')
  }
  const board = await save(p, shots)
  async function connect(unit, service = adapter) {
    const row = await ok(k, 'connections', 'POST', { currency: 'CNY', unit, adapter: service })
    const cred = await ok(k, 'connections/' + row.id + '/credentials', 'POST', {}, 0)
    return { ...row, cred }
  }
  const link = await connect(4000)
  const budget = (scope, id, cap, rev = 0) =>
    ok(fin, 'budgets/' + scope + '/' + id, 'PUT', { cap, currency: 'CNY' }, rev)
  await budget('space', w.id, 50000)
  await budget('project', p, 50000)
  const quote = (indices = [0], l = link) =>
    ok(e, base + 'quotes', 'POST', {
      snapshotId: board.snapshotId,
      shotIds: indices.map((i) => board.shots[i].shotId),
      connection: l.id,
      operation: 'image',
    })
  const approval = (q, kind, who = kind === 'spend' ? fin : d) =>
    call(who, 'approval-requests/' + q.id + '/' + kind, 'POST', {
      binding: q.binding,
      accept: true,
      ...(kind === 'spend' ? { currency: 'CNY', cap: q.cap } : {}),
    })
  const approve = async (q) => {
    assert.equal((await approval(q, 'transfer')).status, 201)
    if (q.cap) assert.equal((await approval(q, 'spend')).status, 201)
    return q
  }
  const submit = (q, headers, path = base + 'jobs') =>
    call(e, path, 'POST', { quoteId: q.id, binding: q.binding }, null, headers)
  const create = async (indices, l) => {
    const r = await submit(await approve(await quote(indices, l)))
    assert.equal(r.status, 202, JSON.stringify(r.value))
    return r.value.jobs.map((j) => j.id)
  }
  const worker = () => s.f.simulation(w.id)
  const cost = () => ok(fin, 'costs')
  const get = (id) => ok(e, 'jobs/' + id)
  const dispatch = (id, mode) => worker().dispatch(worker().claim(id), mode)
  const receive = (ref, event, l = link) => worker().receive(l.id, ref, event)
  const charge = (amount, bill, extras = {}) => ({
    type: 'charge',
    bill,
    event: bill,
    currency: 'CNY',
    amount,
    ...extras,
  })
  return {
    ...s,
    worker,
    member,
    shots,
    board,
    p,
    base,
    k,
    d,
    fin,
    link,
    connect,
    budget,
    quote,
    approval,
    approve,
    submit,
    create,
    get,
    cost,
    dispatch,
    receive,
    charge,
  }
}
test('J01 J02: rotation, invalidation, missing, expired and self approvals fail closed', async (t) => {
  const s = await setup(t)
  const { w, call, e, fin, d, k, ok, quote, submit, link, approval, approve, worker } = s
  const q = await quote()
  assert.equal((await submit(q)).status, 403)
  assert.equal((await approval(q, 'transfer')).status, 201)
  assert.equal((await submit(q)).status, 403)
  const fview = await ok(fin, 'approval-requests/' + q.id)
  assert.ok(!('items' in fview))
  assert.equal((await approval(q, 'spend')).status, 201)
  const path = 'connections/' + link.id
  assert.equal((await call(k, path + '/credentials', 'POST', { key: 'synthetic' }, 1)).status, 422)
  const next = await ok(k, path + '/credentials', 'POST', {}, 1)
  assert.deepEqual(Object.keys(next).sort(), ['id', 'rev'])
  assert.equal((await submit(q)).status, 409)
  const q2 = await approve(await quote())
  await ok(fin, path + '/pricing', 'PUT', { unit: 4500 }, 1)
  assert.equal((await submit(q2)).status, 409)
  await w.grant(d, 'F')
  await w.grant(e, 'D')
  const q3 = await approve(await quote())
  s.f.advance(601000)
  assert.equal((await submit(q3)).status, 409)
  const q4 = await quote()
  assert.equal((await approval(q4, 'transfer', e)).status, 403)
  assert.equal((await approval(q4, 'transfer')).status, 201)
  assert.equal((await approval(q4, 'spend', d)).status, 403)
  const q5 = await approve(await quote())
  await s.save(s.p, s.shots, {}, 1)
  assert.equal((await submit(q5)).status, 409)
  await ok(k, path + '/credentials/' + next.id, 'DELETE', null, 2)
  assert.equal(worker().orders().length, 0)
})
test('J03 J05: atomic submission rollback, 20 concurrent clicks, durable replay and stale lease', async (t) => {
  const s = await setup(t)
  const q = await s.approve(await s.quote())
  const db = new DatabaseSync(join(s.f.root, 'accounts', s.w.id, 'studio.sqlite'))
  db.exec("CREATE TRIGGER fault BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'fault'); END")
  assert.equal((await s.submit(q)).status, 500)
  assert.equal(db.prepare('SELECT count(*) n FROM batches').get().n, 0)
  db.exec('DROP TRIGGER fault')
  db.close()
  const headers = { 'idempotency-key': 'submit-once' }
  const result = await Promise.all(Array.from({ length: 20 }, () => s.submit(q, headers)))
  assert.equal(result.filter((x) => x.status === 202).length, 1)
  assert.equal(new Set(result.map((x) => x.value.batchId)).size, 1)
  assert.equal((await s.submit(q)).status, 409)
  assert.equal((await s.submit({ ...q, binding: 'changed' }, headers)).status, 409)
  await s.f.restart()
  const r = await s.submit(q, headers)
  assert.equal(r.status, 200)
  const id = r.value.jobs[0].id
  const old = s.worker().claim(id)
  s.f.advance(31000)
  const lease = s.worker().claim(id)
  assert.throws(() => s.worker().dispatch(old), /LEASE_LOST/)
  s.worker().dispatch(lease, 'after_send')
  s.f.advance(31000)
  assert.equal(s.worker().recover(id), 'unknown')
  assert.throws(() => s.worker().claim(id), /BUSY/)
  assert.equal((await s.cost()).balances[0].held, 4000)
  const j = await s.get(id)
  await s.ok(s.e, 'jobs/' + id + '/recover', 'POST', {}, j.rev)
  assert.equal(s.worker().recover(id), 'accepted')
  const orders = s.worker().orders()
  assert.equal(orders.length, 1)
  assert.deepEqual(JSON.parse(orders[0].body), {
    model: 'still-a',
    prompt: '合成0',
    format: 'square',
    seed: 0,
    images: [],
  })
})
test('J04 J06: account and project caps, net settlement, refunds and mismatches', async (t) => {
  const s = await setup(t)
  const { cost, receive, charge } = s
  await s.budget('space', s.w.id, 10000, 1)
  await s.budget('project', s.p, 10000, 1)
  const amount = async (expected) =>
    assert.deepEqual(
      (await cost()).balances.map((b) => b.available),
      [expected, expected],
    )
  const [a] = await s.create([0])
  s.dispatch(a)
  receive('order-1', charge(3000, 'first'))
  await s.create([1], await s.connect(2000))
  await amount(5000)
  const q1 = await s.approve(await s.quote([2])),
    q2 = await s.approve(await s.quote([3]))
  const pair = await Promise.all([s.submit(q1), s.submit(q2)])
  assert.deepEqual(pair.map((r) => r.status).sort(), [202, 409])
  await amount(1000)
  const id = pair.find((r) => r.status === 202).value.jobs[0].id
  s.dispatch(id)
  receive('order-2', charge(3500, 'second'))
  await amount(1500)
  assert.ok(receive('order-2', charge(3500, 'second')).duplicate)
  assert.ok(receive('order-2', charge(3500, 'second', { event: 'new' })).duplicate)
  await amount(1500)
  receive('order-2', charge(-500, 'return', { refundOf: 'second' }))
  await amount(2000)
  assert.ok(receive('order-2', charge(3300, 'second')).conflict)
  assert.equal(
    (await s.submit(await s.approve(await s.quote([4], await s.connect(50))))).value.code,
    'FROZEN',
  )
  assert.equal(
    (await s.call(s.fin, 'budgets/project/' + s.p, 'PUT', { cap: 999999, currency: 'XYZ' }, 2))
      .status,
    422,
  )
})
test('J06 J07 J08: independent attempts, result-first recovery, broken download, repeat settlement', async (t) => {
  const s = await setup(t)
  const ids = await s.create([0, 1, 2])
  s.dispatch(ids[0])
  s.dispatch(ids[1], 'rejected')
  s.dispatch(ids[2])
  const q = await s.approve(await s.quote([1]))
  const r = await s.submit(q, {}, 'jobs/' + ids[1] + '/attempts')
  assert.equal(r.status, 202)
  assert.equal(r.value.jobs[0].attempt, 2)
  const second = r.value.jobs[0].id
  s.dispatch(second)
  assert.equal(s.worker().orders().length, 3)
  const order = (await s.get(second)).upstream
  s.receive(order, { type: 'result', event: 'done' })
  assert.ok(s.receive(order, { type: 'running', event: 'late' }).ignored)
  assert.equal(s.worker().collect(second, 'interrupt'), null)
  assert.throws(() => s.worker().collect(second, 'corrupt'), /BAD_DOWNLOAD/)
  assert.equal(s.worker().collect(second, 'after_file'), null)
  await s.f.restart()
  const asset = s.worker().collect(second)
  assert.equal(asset, s.worker().collect(second))
  assert.equal((await s.get(second)).state, 'succeeded')
  assert.equal((await s.get(ids[0])).attempt, 1)
  assert.equal((await s.get(ids[2])).attempt, 1)
  assert.equal(s.receive(order, s.charge(4800, 'extra')).reason, 'OVER_LIMIT')
  assert.equal((await s.cost()).lines[0].amount, 4800)
  assert.equal(s.worker().orders().length, 3)
})
test('J09 J11: beta unknown, cancel, result after revocation, identical upstream IDs', async (t) => {
  const f = await team(t),
    a = await setup(t, f),
    b = await setup(t, f, 'blue', 'beta')
  const [id, x, y] = await a.create([0, 1, 2])
  await a.ok(a.e, 'jobs/' + x + '/cancel', 'POST', {}, 1)
  assert.throws(() => a.dispatch(x), /BUSY/)
  a.dispatch(id)
  a.dispatch(y)
  const [other, u] = await b.create([0, 1])
  b.dispatch(other)
  b.dispatch(u, 'timeout')
  assert.equal((await b.get(other)).upstream, (await a.get(id)).upstream)
  assert.equal((await b.get(u)).state, 'unknown')
  assert.equal(JSON.parse(b.worker().orders()[0].body).engine, 'still-b')
  assert.equal((await b.call(b.e, 'jobs/' + id)).status, 404)
  await a.ok(a.e, 'jobs/' + id + '/cancel', 'POST', {}, (await a.get(id)).rev)
  assert.equal((await a.cost()).balances[0].held, 8000)
  a.receive('order-1', { event: 'cancel', type: 'cancelled', noCharge: true })
  a.receive('order-2', { event: 'already', type: 'result' })
  assert.equal(
    (await a.call(a.e, 'jobs/' + y + '/cancel', 'POST', {}, (await a.get(y)).rev)).status,
    409,
  )
  await a.w.owner(a.w.org + '/spaces/' + a.w.id + '/grants/' + a.grant, 'DELETE', null, 2)
  await f.restart()
  assert.equal(a.worker().collect(y), null)
  a.receive('order-2', a.charge(2500, 'local'))
  b.receive('order-1', b.charge(1500, 'local'))
  assert.equal((await a.cost()).balances[0].net, 2500)
  assert.equal((await b.cost()).balances[0].net, 1500)
  assert.equal((await a.call(a.e, 'jobs/' + y)).status, 401)
  assert.equal(a.worker().orders().length, 2)
  assert.equal(b.worker().orders().length, 2)
})
test('J10: review and upload intent remain independent, interrupted platform never publishes', async (t) => {
  const s = await setup(t)
  const { e, member, ok, call } = s
  const r = await member('R'),
    p = await member('P')
  const b = await s.save(
    s.p,
    [{ asset: await s.asset(), frames: 6, caption: { mode: 'intentional_none' } }],
    { ratio: 'source' },
    1,
  )
  const a = await ok(e, s.base + 'exports', 'POST', { rev: b.rev, snapshotId: b.snapshotId })
  const path = 'artifacts/' + a.id + '/',
    digest = a.manifest.digest
  const n = await ok(e, path + 'notes', 'POST', { frame: 0, text: '核对' })
  await ok(r, path + 'reviews', 'POST', { digest, decision: 'return' }, 0)
  assert.equal(
    (await call(r, path + 'reviews', 'POST', { digest, decision: 'approve' }, 1)).status,
    409,
  )
  await ok(r, path + 'notes/' + n.id, 'PATCH', { closed: true }, 1)
  await ok(r, path + 'reviews', 'POST', { digest, decision: 'approve' }, 1)
  const d = await ok(p, path + 'deliveries', 'POST', {
    target: 'mock-one',
    copy: '合成文案',
    digest,
  })
  const confirm = (intent, rev) =>
    call(
      p,
      'deliveries/' + d.id + '/confirm',
      'POST',
      { binding: d.binding, intent, confirm: true, simulateInterruption: intent === 'upload' },
      rev,
    )
  assert.equal((await confirm('duplicate-check', 1)).value.transmitted, false)
  const receipt = await confirm('upload', 2)
  assert.equal(receipt.value.status, 'unknown')
  assert.equal(receipt.value.published, false)
  assert.equal((await confirm('upload', 3)).status, 409)
  assert.equal((await confirm('publish', 3)).status, 403)
  assert.equal(s.worker().orders().length, 0)
})
test('J01 J05 J06: revoked connection prevents queued sends, no blind retry or unilateral unfreeze', async (t) => {
  const s = await setup(t)
  const second = await s.w.invite('second-reviewer')
  await s.w.grant(second, 'F')
  const [first, stuck, stale] = await s.create([0, 1, 2])
  s.dispatch(first)
  s.dispatch(stuck, 'before_send')
  s.f.advance(31000)
  assert.equal(s.worker().recover(stuck), 'unknown')
  await s.ok(s.k, 'connections/' + s.link.id + '/credentials', 'POST', {}, 1)
  assert.equal(s.dispatch(stale), 'rejected')
  assert.equal(s.worker().orders().length, 1)
  const { conflict: id } = s.receive('order-1', s.charge(4100, 'over'))
  const path = 'costs/reconciliations'
  await s.ok(s.fin, path, 'POST', { id, reason: '确认模拟超额凭证，保留原始金额' })
  assert.equal((await s.call(s.fin, path, 'POST', { id, confirm: true })).status, 403)
  assert.equal((await s.ok(second, path, 'POST', { id, confirm: true })).state, 'reviewed')
  const totals = (await s.cost()).balances[0]
  assert.equal(totals.net, 4100)
  assert.equal(totals.held, 4000)
})
test('M07 M08 E02: dual service storyboard to verified video, later revocation, held order and sealed T1', async (t) => {
  const lab = rehearsal()
  t.after(() => {
    lab.close()
    rmSync(lab.home, { recursive: true, force: true })
  })
  const accounts = registry(lab.source)
  const old = accounts.create('合成旧账号')
  accounts.close()
  const batch = lab.prepare([
    { id: old.id, org: 'red', owner: 'red-owner', admin: 'red-admin', recipient: 'archivist' },
  ])
  const trial = lab.activate(batch.id)
  const f = await team(t, {}, { trial, issuer: lab.issuer })
  const s = await setup(t, f, 'red', 'alpha', true)
  const beta = await s.connect(2000, 'beta')
  const [one, three] = await s.create([0, 2])
  const [two] = await s.create([1], beta)
  const shots = []
  for (const [i, id] of [one, two, three].entries()) {
    const l = i === 1 ? beta : s.link
    s.dispatch(id)
    const ref = (await s.get(id)).upstream
    s.receive(ref, { event: 'result-' + i, type: 'result' }, l)
    const asset = s.worker().collect(id)
    await s.ok(
      s.m,
      'assets/' + asset + '/rights',
      'PUT',
      { allowed: true, reason: '仅用于测试' },
      0,
    )
    shots.push({
      shotId: s.board.shots[i].shotId,
      asset,
      frames: 9,
      caption: { mode: 'text', text: '合成' + i },
    })
    const bill = s.charge(1000, 'line-' + i)
    s.receive(ref, bill, l)
    assert.ok(s.receive(ref, bill, l).duplicate)
  }
  const edit = await s.save(s.p, shots, { ratio: 'source' }, 1)
  const a = await s.ok(s.e, s.base + 'exports', 'POST', {
    rev: edit.rev,
    snapshotId: edit.snapshotId,
  })
  assert.deepEqual([a.manifest.width, a.manifest.height, a.manifest.frames], [256, 256, 27])
  assert.equal((await s.cost()).balances[0].net, 3000)
  const latest = await s.save(s.p, s.shots, {}, 2)
  const extra = await s.ok(s.e, s.base + 'quotes', 'POST', {
    snapshotId: latest.snapshotId,
    shotIds: [latest.shots[0].shotId],
    connection: s.link.id,
    operation: 'image',
  })
  const [pending] = (await s.submit(await s.approve(extra))).value.jobs
  s.dispatch(pending.id, 'after_send')
  s.f.advance(31000)
  assert.equal(s.worker().recover(pending.id), 'unknown')
  await s.w.owner(s.w.org + '/spaces/' + s.w.id + '/grants/' + s.grant, 'DELETE', null, 2)
  await f.restart()
  assert.equal((await s.call(s.e, 'artifacts/' + a.id)).status, 401)
  assert.equal(s.worker().orders().length, 4)
  assert.ok(s.receive('order-1', s.charge(1000, 'line-0')).duplicate)
  assert.equal((await s.cost()).balances[0].held, 4000)
  await f.stop()
  const result = lab.rollback()
  assert.equal(result.active, 'frozen')
  const db = new DatabaseSync(join(result.retained, 'accounts', s.w.id, 'studio.sqlite'), {
    readOnly: true,
  })
  assert.equal(db.prepare('SELECT count(*) n FROM mock_orders').get().n, 4)
  assert.equal(db.prepare('SELECT sum(amount) n FROM charges').get().n, 3000)
  assert.equal(
    db.prepare("SELECT hold FROM generation_jobs WHERE state='unknown'").get().hold,
    4000,
  )
  db.close()
  assert.ok(result.now.domains.find((x) => x.id === s.w.id).seq > 0)
})
