import { randomUUID } from 'node:crypto'
import { digest, requireThat as check, cleanText } from '../storage/identity.mjs'
import { capabilities, snapshot, validateUsage, valid, shape } from './versions.mjs'
import { allows } from './policy.mjs'

const hash = (o) => digest(JSON.stringify(o))
const cents = (x) => Number.isSafeInteger(x) && x >= 0 && x <= 1e10
const currency = (x) => valid(['CNY', 'USD', 'EUR', 'GBP', 'HKD'].includes(x), 'currency')
function connection(c) {
  const { adapter, currency: cc, unit } = c.body
  shape(c.body, ['adapter', 'currency', 'unit'])
  currency(cc)
  valid(typeof adapter === 'string' && Object.hasOwn(capabilities, adapter), 'adapter')
  valid(cents(unit), 'unit')
  const id = randomUUID()
  c.run('INSERT INTO model_links VALUES(?,?,0,0,1,?,?)', id, adapter, unit, cc)
  return { id, rev: 0, adapter }
}
export function link(c, id) {
  valid(typeof id === 'string', 'connection')
  const row = c.get('SELECT * FROM model_links WHERE id=?', id)
  check(row, 404, 'NOT_FOUND')
  return row
}
function rotate(c) {
  shape(c.body, [])
  const row = link(c, c.params.c)
  c.match(row.rev)
  const id = randomUUID(),
    rev = row.rev + 1
  // Only a local synthetic identifier. No client-supplied key or external service.
  c.run(
    'INSERT INTO mock_handles VALUES(?,?,?,?)',
    row.id,
    rev,
    id,
    hash([c.space, row.id, rev, id]),
  )
  c.run('UPDATE model_links SET enabled=1,rev=? WHERE id=?', rev, row.id)
  return { id, rev }
}
function disable(c) {
  const row = link(c, c.params.c)
  c.match(row.rev)
  check(
    c.get(
      'SELECT 1 FROM mock_handles WHERE link=? AND id=? AND rev=?',
      row.id,
      c.params.k,
      row.rev,
    ),
    404,
    'NOT_FOUND',
  )
  c.run('UPDATE model_links SET enabled=0,rev=rev+1 WHERE id=?', row.id)
  return { id: row.id, rev: row.rev + 1 }
}
function price(c) {
  const row = link(c, c.params.c)
  c.match(row.price_rev)
  shape(c.body, ['unit'])
  valid(cents(c.body.unit), 'unit')
  c.run('UPDATE model_links SET unit=?,price_rev=price_rev+1 WHERE id=?', c.body.unit, row.id)
  return { id: row.id, rev: row.price_rev + 1 }
}
export function balance(c, scope) {
  const limit = c.get('SELECT * FROM limits WHERE scope=?', scope)
  if (!limit) return null
  const args = scope === c.space ? [] : [scope]
  const filter = args.length ? ' WHERE j.project=?' : ''
  const held = c.get('SELECT coalesce(sum(j.hold),0) n FROM generation_jobs j' + filter, ...args).n
  const net = c.get(
    'SELECT coalesce(sum(a.amount),0) n FROM charges a JOIN generation_jobs j ON j.id=a.job' +
      filter,
    ...args,
  ).n
  return { ...limit, held, net, available: limit.cap - held - net }
}
function budget(c) {
  const { scope, id } = c.params
  shape(c.body, ['currency', 'cap'])
  currency(c.body.currency)
  valid(cents(c.body.cap), 'cap')
  if (scope === 'space') check(id === c.space, 404, 'NOT_FOUND')
  else
    check(scope === 'project' && c.get('SELECT 1 FROM episodes WHERE id=?', id), 404, 'NOT_FOUND')
  const row = balance(c, id)
  c.match(row?.rev ?? 0)
  check(!c.get('SELECT 1 FROM limits WHERE currency!=?', c.body.currency), 409, 'CURRENCY_MISMATCH')
  check(!row || row.held + row.net <= c.body.cap, 409, 'ALREADY_COMMITTED')
  c.run(
    'INSERT INTO limits VALUES(?,?,?,1) ON CONFLICT(scope) DO UPDATE SET cap=excluded.cap,rev=rev+1',
    id,
    c.body.currency,
    c.body.cap,
  )
  return balance(c, id)
}
function costs(c) {
  return {
    historical: c.all('SELECT * FROM prior_amounts ORDER BY source,id LIMIT 100'),
    balances: c.all('SELECT scope FROM limits').map((x) => balance(c, x.scope)),
    lines: c.all('SELECT * FROM charges ORDER BY rowid DESC LIMIT 100'),
    disputes: c.all('SELECT id,job,reason,at,resolved FROM disputes WHERE resolved=0'),
    pending: c.all('SELECT id,state,hold,project FROM generation_jobs WHERE hold>0'),
  }
}
function quote(c) {
  shape(c.body, ['snapshotId', 'shotIds', 'connection', 'operation'])
  const { snapshotId, shotIds, connection, operation } = c.body
  const project = c.project().id,
    board = snapshot(c, project)
  valid(operation === 'image', 'operation')
  check(board.snapshotId === snapshotId, 409, 'SNAPSHOT_CHANGED')
  validateUsage(c, board)
  valid(
    Array.isArray(shotIds) &&
      shotIds.length &&
      shotIds.length <= 40 &&
      new Set(shotIds).size === shotIds.length,
    'shotIds',
  )
  const row = link(c, connection)
  check(row.enabled, 409, 'CREDENTIAL_INACTIVE')
  const items = shotIds.map((id) => {
    const x = board.shots.find((s) => s.shotId === id)
    valid(x?.payload && x.payload.adapter === row.adapter, 'shotIds')
    return {
      id,
      payload: x.payload,
      logical: hash([project, snapshotId, id, operation, connection]),
    }
  })
  const id = randomUUID()
  const plan = {
    id,
    space: c.space,
    actor: c.user,
    epoch: c.info.epoch,
    project,
    snapshotId,
    fingerprint: board.fingerprint,
    items,
    operation,
    connection,
    adapter: row.adapter,
    credential: row.rev,
    price: row.price_rev,
    unit: row.unit,
    currency: row.currency,
    cap: row.unit * items.length,
    expires: c.clock() + 600000,
  }
  const binding = hash(plan)
  c.run(
    "INSERT INTO quotes VALUES(?,?,?,?,?,'open')",
    id,
    project,
    c.user,
    binding,
    JSON.stringify(plan),
  )
  return {
    id,
    binding,
    items: items.map((x) => x.id),
    expires: plan.expires,
    cap: plan.cap,
    currency: plan.currency,
    needs: plan.cap ? ['transfer', 'spend'] : ['transfer'],
  }
}
export function quoted(c, id) {
  valid(typeof id === 'string', 'quoteId')
  const row = c.get('SELECT * FROM quotes WHERE id=?', id)
  check(row, 404, 'NOT_FOUND')
  return { ...JSON.parse(row.body), binding: row.binding, state: row.state }
}
export function current(c, q) {
  const row = link(c, q.connection)
  check(row.enabled && row.rev === q.credential && row.price_rev === q.price, 409, 'LINK_CHANGED')
  check(q.expires > c.clock() && q.epoch === c.info.epoch, 409, 'APPROVAL_EXPIRED')
  const board = snapshot(c, q.project)
  check(board.snapshotId === q.snapshotId, 409, 'SNAPSHOT_CHANGED')
  validateUsage(c, board)
}
function reviewable(c, q) {
  check(q.actor !== c.user, 403, 'SELF_APPROVAL')
  const d = allows(c.info.roles, 'transfer.approve'),
    f = allows(c.info.roles, 'spend.approve')
  check(d || f, 403, 'DENIED')
  return {
    id: q.id,
    actor: q.actor,
    binding: q.binding,
    adapter: q.adapter,
    operation: q.operation,
    state: q.state,
    expires: q.expires,
    ...(d ? { items: q.items.map((x) => x.payload) } : {}),
    ...(f ? { cap: q.cap, currency: q.currency, price: q.price } : {}),
  }
}
function decide(c, kind) {
  shape(
    c.body,
    kind === 'transfer' ? ['binding', 'accept'] : ['binding', 'accept', 'currency', 'cap'],
  )
  const q = quoted(c, c.params.q)
  check(q.state === 'open' && q.binding === c.body.binding, 409, 'INVALID_APPROVAL')
  current(c, q)
  check(
    c.user !== q.actor && !c.get('SELECT 1 FROM decisions WHERE quote=? AND actor=?', q.id, c.user),
    403,
    'SEPARATION_REQUIRED',
  )
  check(
    !c.get('SELECT 1 FROM decisions WHERE quote=? AND kind=?', q.id, kind),
    409,
    'ALREADY_DECIDED',
  )
  if (kind === 'spend')
    check(q.cap > 0 && q.cap === c.body.cap && q.currency === c.body.currency, 409, 'PRICE_CHANGED')
  valid(typeof c.body.accept === 'boolean', 'accept')
  c.run('INSERT INTO decisions VALUES(?,?,?,?,?)', q.id, kind, c.user, c.clock(), +c.body.accept)
  if (!c.body.accept) c.run("UPDATE quotes SET state='denied' WHERE id=?", q.id)
  return { id: q.id, kind, accepted: c.body.accept }
}
function submit(c) {
  shape(c.body, ['quoteId', 'binding'])
  const q = quoted(c, c.body.quoteId)
  check(
    c.user === q.actor && (!c.params.project || q.project === c.params.project),
    404,
    'NOT_FOUND',
  )
  check(q.state === 'open' && q.binding === c.body.binding, 409, 'INVALID_APPROVAL')
  current(c, q)
  const approvals = c
    .all('SELECT kind FROM decisions WHERE quote=? AND approved=1', q.id)
    .map((x) => x.kind)
  check(
    approvals.includes('transfer') && (!q.cap || approvals.includes('spend')),
    403,
    'APPROVAL_REQUIRED',
  )
  if (q.cap) {
    check(!c.get("SELECT 1 FROM prior_amounts WHERE state='unresolved'"), 409, 'UNRESOLVED_HISTORY')
    check(!c.get('SELECT 1 FROM disputes WHERE resolved=0'), 409, 'FROZEN')
    for (const id of [c.space, q.project]) {
      const row = balance(c, id)
      check(row && row.currency === q.currency && row.available >= q.cap, 409, 'BUDGET')
    }
  }
  const batchId = randomUUID()
  c.run('INSERT INTO batches VALUES(?,?,?)', batchId, q.id, c.clock())
  c.run("UPDATE quotes SET state='consumed' WHERE id=?", q.id)
  const jobs = q.items.map((item) => {
    check(
      !c.get(
        "SELECT 1 FROM generation_jobs WHERE project=? AND shot=? AND state IN ('unknown','dispatching','accepted','queued','cancel_requested','result_pending')",
        q.project,
        item.id,
      ),
      409,
      'JOB_IN_PROGRESS',
    )
    const prev = c.get(
      'SELECT * FROM generation_jobs WHERE logical=? ORDER BY attempt DESC LIMIT 1',
      item.logical,
    )
    if (prev)
      check(
        prev.id === c.params.j &&
          prev.actor === c.user &&
          prev.state === 'rejected' &&
          prev.hold === 0 &&
          q.items.length === 1,
        409,
        'ATTEMPT_EXISTS',
      )
    else check(!c.params.j, 409, 'UNRELATED_ATTEMPT')
    const id = randomUUID(),
      attempt = (prev?.attempt ?? 0) + 1
    c.run(
      "INSERT INTO generation_jobs(id,batch,project,actor,shot,logical,attempt,link,state,rev,hold) VALUES(?,?,?,?,?,?,?,?,'queued',1,?)",
      id,
      batchId,
      q.project,
      c.user,
      item.id,
      item.logical,
      attempt,
      q.connection,
      q.unit,
    )
    c.run("INSERT INTO outbox VALUES(?,0,0,'ready')", id)
    return { id, shot: item.id, attempt }
  })
  c.status = 202
  c.delta = { batchId, quoteId: q.id }
  return { batchId, jobs }
}
export function job(c, id) {
  const j = c.get('SELECT * FROM generation_jobs WHERE id=?', id)
  check(j, 404, 'NOT_FOUND')
  return j
}
function owned(c) {
  const j = job(c, c.params.j)
  check(c.user === j.actor || c.info.roles.includes('M'), 404, 'NOT_FOUND')
  return j
}
function view(j) {
  const { id, project, shot, state, rev, asset, attempt, upstream } = j
  return { id, project, shot, state, rev, asset, attempt, upstream }
}
function cancel(c) {
  const j = owned(c)
  c.match(j.rev)
  check(['queued', 'accepted', 'unknown', 'dispatching'].includes(j.state), 409, 'ALREADY_FINAL')
  const local = j.state === 'queued'
  c.run(
    'UPDATE generation_jobs SET state=?,rev=rev+1,hold=? WHERE id=?',
    local ? 'cancelled' : 'cancel_requested',
    local ? 0 : j.hold,
    j.id,
  )
  c.run("UPDATE outbox SET state='stopped',epoch=epoch+1 WHERE job=?", j.id)
  if (!local) c.status = 202
  return view(job(c, j.id))
}
function recover(c) {
  const j = owned(c)
  c.match(j.rev)
  check(
    j.actor === c.user && ['unknown', 'result_pending', 'accepted'].includes(j.state),
    409,
    'NOT_RECOVERABLE',
  )
  check(
    j.state === 'result_pending' || capabilities[link(c, j.link).adapter].query,
    409,
    'MANUAL_CHECK',
  )
  c.run(
    'UPDATE outbox SET state=?,epoch=epoch+1 WHERE job=?',
    j.state === 'result_pending' ? 'download' : 'query',
    j.id,
  )
  c.status = 202
  return view(j)
}
// Resolving a duplicate or over-limit alert never edits a charge or releases a hold.
function reconcile(c) {
  shape(c.body, ['id', 'reason', 'confirm'])
  const id = cleanText(c.body.id)
  const issue = c.get('SELECT * FROM disputes WHERE id=?', id)
  check(issue, 404, 'NOT_FOUND')
  check(!issue.resolved, 409, 'ALREADY_REVIEWED')
  check(
    ['BILL_CONFLICT', 'OVER_LIMIT', 'RECEIPT_CONFLICT'].includes(issue.reason),
    409,
    'EVIDENCE_REQUIRED',
  )
  const old = c.get('SELECT * FROM checks_finance WHERE dispute=?', id)
  if (!old) {
    valid(!c.body.confirm, 'confirm')
    c.run(
      'INSERT INTO checks_finance(dispute,reason,proposed_by,at) VALUES(?,?,?,?)',
      id,
      cleanText(c.body.reason, 400),
      c.user,
      c.clock(),
    )
    return { id, state: 'pending' }
  }
  check(old.proposed_by !== c.user, 403, 'SECOND_PERSON')
  check(c.body.confirm === true, 409, 'CONFIRMATION_REQUIRED')
  c.run(
    'UPDATE checks_finance SET confirmed_by=?,confirmed_at=? WHERE dispute=?',
    c.user,
    c.clock(),
    id,
  )
  c.run('UPDATE disputes SET resolved=1,reviewer=? WHERE id=?', c.user, id)
  return { id, state: 'reviewed' }
}
export const jobRoutes = [
  ['POST', 'costs/reconciliations', 'cost.reconcile', reconcile],
  [
    'GET',
    'costs/disputes/:id',
    'cost.read',
    (c) => {
      const issue = c.get('SELECT * FROM disputes WHERE id=?', c.params.id)
      check(issue, 404, 'NOT_FOUND')
      return { ...issue, proposal: c.get('SELECT * FROM checks_finance WHERE dispute=?', issue.id) }
    },
  ],
  ['POST', 'connections', 'credential.manage', connection],
  ['POST', 'connections/:c/credentials', 'credential.manage', rotate],
  ['DELETE', 'connections/:c/credentials/:k', 'credential.manage', disable],
  ['PUT', 'connections/:c/pricing', 'budget.manage', price],
  ['PUT', 'budgets/:scope/:id', 'budget.manage', budget],
  ['GET', 'costs', 'cost.read', costs],
  ['POST', 'projects/:project/quotes', 'job.create', quote],
  [
    'GET',
    'approval-requests',
    'space.enter',
    (c) => {
      check(c.info.roles.some((r) => r === 'F' || r === 'D'))
      return c
        .all(
          "SELECT id FROM quotes WHERE actor<>? AND state='open' ORDER BY rowid DESC LIMIT 100",
          c.user,
        )
        .map((x) => reviewable(c, quoted(c, x.id)))
    },
  ],
  ['GET', 'approval-requests/:q', 'space.enter', (c) => reviewable(c, quoted(c, c.params.q))],
  ['POST', 'approval-requests/:q/transfer', 'transfer.approve', (c) => decide(c, 'transfer')],
  ['POST', 'approval-requests/:q/spend', 'spend.approve', (c) => decide(c, 'spend')],
  ['POST', 'projects/:project/jobs', 'job.create', submit],
  ['GET', 'jobs/:j', 'job.read', (c) => view(owned(c))],
  ['POST', 'jobs/:j/cancel', 'job.cancel', cancel],
  ['POST', 'jobs/:j/recover', 'job.create', recover],
  ['POST', 'jobs/:j/attempts', 'job.create', submit],
]
