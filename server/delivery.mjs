import { randomUUID } from 'node:crypto'
import { digest, requireThat as check, cleanText } from '../storage/identity.mjs'
import { shape, valid } from './versions.mjs'
import { artifact } from './artifacts.mjs'
function latest(c, id) {
  return c.get('SELECT * FROM verdicts WHERE artifact=? ORDER BY rev DESC LIMIT 1', id)
}
function clear(c, id) {
  check(!c.get('SELECT 1 FROM feedback WHERE artifact=? AND closed=0', id), 409, 'OPEN_NOTES')
}
function note(c) {
  const a = artifact(c, c.params.id)
  check(c.info.roles.some((x) => x === 'R' || x === 'E'))
  shape(c.body, ['frame', 'text'])
  valid(
    Number.isInteger(c.body.frame) && c.body.frame >= 0 && c.body.frame < a.manifest.frames,
    'frame',
  )
  const id = randomUUID()
  c.run(
    'INSERT INTO feedback VALUES(?,?,?,?,?,0,1)',
    id,
    a.id,
    c.body.frame,
    c.user,
    cleanText(c.body.text, 500),
  )
  return { id, rev: 1 }
}
function resolve(c) {
  const a = artifact(c, c.params.id)
  const n = c.get('SELECT * FROM feedback WHERE id=? AND artifact=?', c.params.note, a.id)
  check(n, 404, 'NOT_FOUND')
  c.match(n.rev)
  shape(c.body, ['closed'])
  valid(typeof c.body.closed === 'boolean', 'closed')
  c.run('UPDATE feedback SET closed=?,rev=rev+1 WHERE id=?', +c.body.closed, n.id)
  return { id: n.id, rev: n.rev + 1 }
}
function review(c) {
  const a = artifact(c, c.params.id)
  check(c.user !== a.actor, 403, 'SELF_REVIEW')
  const rev = latest(c, a.id)?.rev ?? 0
  c.match(rev)
  shape(c.body, ['digest', 'decision'])
  const { decision } = c.body
  valid(['return', 'approve'].includes(decision), 'decision')
  check(a.manifest.digest === c.body.digest, 409, 'VERSION_CHANGED')
  if (decision === 'approve') clear(c, a.id)
  c.run('INSERT INTO verdicts VALUES(?,?,?,?,?)', a.id, rev + 1, decision, c.user, c.clock())
  return { id: a.id, rev: rev + 1, decision }
}
function prepare(c) {
  const a = artifact(c, c.params.id)
  const r = latest(c, a.id)
  check(r?.decision === 'approve', 409, 'REVIEW_REQUIRED')
  clear(c, a.id)
  shape(c.body, ['target', 'copy', 'digest'])
  const { target } = c.body,
    copy = cleanText(c.body.copy, 1000)
  valid(['mock-one', 'mock-two'].includes(target), 'target')
  check(c.body.digest === a.manifest.digest, 409, 'VERSION_CHANGED')
  const id = randomUUID(),
    binding = digest(JSON.stringify([c.space, a.id, r.rev, target, copy, a.manifest.digest]))
  check(!c.get('SELECT 1 FROM deliveries WHERE binding=?', binding), 409, 'DUPLICATE_DELIVERY')
  c.run(
    "INSERT INTO deliveries VALUES(?,?,?,?,?,?,'draft',?,1)",
    id,
    a.id,
    r.rev,
    target,
    copy,
    binding,
    c.user,
  )
  return { id, rev: 1, binding, target, copy }
}
function confirm(c) {
  const d = c.get('SELECT * FROM deliveries WHERE id=?', c.params.d)
  check(d && d.actor === c.user, 404, 'NOT_FOUND')
  c.match(d.rev)
  shape(c.body, ['binding', 'intent', 'confirm', 'simulateInterruption'])
  const { binding, intent, confirm } = c.body
  check(['duplicate-check', 'upload'].includes(intent) && confirm === true, 403, 'SIMULATION_ONLY')
  check(
    d.state === 'draft' && d.binding === binding && latest(c, d.artifact)?.rev === d.review,
    409,
    'INVALID_DELIVERY',
  )
  clear(c, d.artifact)
  check(
    !c.get('SELECT 1 FROM delivery_events WHERE delivery=? AND intent=?', d.id, intent),
    409,
    'INTENT_ALREADY_USED',
  )
  if (intent === 'upload')
    check(
      !c.get(
        "SELECT 1 FROM deliveries WHERE artifact=? AND target=? AND state!='draft'",
        d.artifact,
        d.target,
      ),
      409,
      'DUPLICATE_DELIVERY',
    )
  const status = c.body.simulateInterruption === true ? 'unknown' : 'simulated'
  c.run('INSERT INTO delivery_events VALUES(?,?,?,?,?)', d.id, intent, c.user, c.clock(), status)
  c.run(
    'UPDATE deliveries SET state=?,rev=rev+1 WHERE id=?',
    intent === 'upload' || status === 'unknown' ? status : 'draft',
    d.id,
  )
  return { id: d.id, status, intent, rev: d.rev + 1, transmitted: false, published: false }
}
export const deliveryRoutes = [
  ['POST', 'artifacts/:id/notes', 'artifact.view', note],
  ['PATCH', 'artifacts/:id/notes/:note', 'review.decide', resolve],
  ['POST', 'artifacts/:id/reviews', 'review.decide', review],
  ['POST', 'artifacts/:id/deliveries', 'delivery.prepare', prepare],
  ['POST', 'deliveries/:d/confirm', 'delivery.confirm', confirm],
]
