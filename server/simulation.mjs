import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  lstatSync,
} from 'node:fs'
import { transaction } from '../storage/database.mjs'
import { requireThat as check, digest, cleanText } from '../storage/identity.mjs'
import { capabilities, shape, valid } from './versions.mjs'
import { job, link, quoted, current } from './jobs.mjs'

// Private, process-local test driver. No network endpoint, credentials or external URLs.
function dispute(c, j, body, reason) {
  const id = randomUUID()
  c.run(
    'INSERT INTO disputes(id,job,body,reason,at) VALUES(?,?,?,?,?)',
    id,
    j.id,
    JSON.stringify(body),
    reason,
    c.clock(),
  )
  return { conflict: id, reason }
}
function book(c, j, event) {
  const { amount, currency, bill, refundOf = null } = event
  valid(
    typeof bill === 'string' &&
      bill.length > 0 &&
      bill.length < 130 &&
      Number.isSafeInteger(amount) &&
      Math.abs(amount) <= 1e10,
    'amount',
  )
  const old = c.get('SELECT * FROM charges WHERE link=? AND bill=?', j.link, bill)
  if (old) {
    if (
      old.job === j.id &&
      old.amount === amount &&
      old.currency === currency &&
      old.refund_of === refundOf
    )
      return { duplicate: true }
    return dispute(c, j, event, 'BILL_CONFLICT')
  }
  const q = plan(c, j)
  if (currency !== q.currency) return dispute(c, j, event, 'CURRENCY')
  if (refundOf) {
    const original = c.get(
      'SELECT * FROM charges WHERE link=? AND bill=? AND job=? AND refund_of IS NULL',
      j.link,
      refundOf,
      j.id,
    )
    const returned = c.get(
      'SELECT coalesce(sum(amount),0) n FROM charges WHERE link=? AND refund_of=?',
      j.link,
      refundOf,
    ).n
    if (!original || amount >= 0 || original.amount + returned + amount < 0)
      return dispute(c, j, event, 'REFUND')
  } else if (amount < 0 || j.settled) return dispute(c, j, event, 'SETTLED')
  c.run(
    'INSERT INTO charges VALUES(?,?,?,?,?,?,?)',
    j.link,
    bill,
    j.id,
    currency,
    amount,
    refundOf,
    c.clock(),
  )
  if (!refundOf) c.run('UPDATE generation_jobs SET hold=0,settled=1 WHERE id=?', j.id)
  if (amount > q.unit || (['rejected', 'cancelled'].includes(j.state) && amount > 0))
    return dispute(c, j, event, 'OVER_LIMIT')
  return { booked: true }
}
function plan(c, j) {
  return quoted(c, c.get('SELECT quote FROM batches WHERE id=?', j.batch).quote)
}
function status(c, id, state) {
  c.run('UPDATE generation_jobs SET state=?,rev=rev+1 WHERE id=?', state, id)
  return state
}
function receive(c, connection, ref, event) {
  const j = c.get('SELECT * FROM generation_jobs WHERE link=? AND upstream=?', connection, ref)
  check(j, 404, 'UNKNOWN_ORDER')
  shape(event, ['event', 'type', 'amount', 'currency', 'bill', 'refundOf', 'noCharge'])
  const key = cleanText(event.event)
  const body = JSON.stringify(event, Object.keys(event).sort())
  const row = c.get('SELECT * FROM receipts WHERE link=? AND event=?', connection, key)
  if (row)
    return row.body === body && j.id === row.job
      ? { duplicate: true }
      : dispute(c, j, event, 'RECEIPT_CONFLICT')
  c.run('INSERT INTO receipts VALUES(?,?,?,?,?)', connection, key, j.id, body, c.clock())
  if (event.type === 'charge') return book(c, j, event)
  valid(['cancelled', 'result', 'running'].includes(event.type), 'type')
  if (['succeeded', 'result_pending', 'rejected', 'cancelled'].includes(j.state))
    return { ignored: true }
  if (event.type === 'running') return { state: j.state }
  if (event.type === 'cancelled') {
    if (event.noCharge === true) c.run('UPDATE generation_jobs SET hold=0 WHERE id=?', j.id)
    return status(c, j.id, 'cancelled')
  }
  return status(c, j.id, 'result_pending')
}
const active = (c, j) => c.auth.roles(c.space, j.actor).includes('E')
function claim(c, id) {
  const j = job(c, id),
    o = c.get('SELECT * FROM outbox WHERE job=?', id)
  check(
    j.state === 'queued' &&
      (o.state === 'ready' || (o.state === 'leased' && o.until_ms <= c.clock())),
    409,
    'BUSY',
  )
  c.run(
    "UPDATE outbox SET state='leased',epoch=epoch+1,until_ms=? WHERE job=?",
    c.clock() + 30000,
    id,
  )
  return { id, epoch: o.epoch + 1 }
}
function leased(c, lease, phase) {
  const o = c.get('SELECT * FROM outbox WHERE job=?', lease.id)
  check(
    o && o.epoch === lease.epoch && o.state === phase && o.until_ms > c.clock(),
    409,
    'LEASE_LOST',
  )
  return job(c, lease.id)
}
function accepted(c, j, ref) {
  c.run("UPDATE outbox SET state='sent' WHERE job=?", j.id)
  c.run("UPDATE generation_jobs SET upstream=?,state='accepted',rev=rev+1 WHERE id=?", ref, j.id)
  return 'accepted'
}
function start(c, lease) {
  const j = leased(c, lease, 'leased'),
    q = plan(c, j)
  try {
    const info = c.auth.visible(j.actor).find((s) => s.id === c.space)
    check(info?.roles.includes('E'))
    current({ ...c, info }, q)
    check(!q.cap || !c.get('SELECT 1 FROM disputes WHERE resolved=0'))
    check(c.get('SELECT 1 FROM mock_handles WHERE link=? AND rev=?', q.connection, q.credential))
  } catch {
    c.run("UPDATE outbox SET state='stopped' WHERE job=?", j.id)
    c.run('UPDATE generation_jobs SET hold=0 WHERE id=?', j.id)
    return status(c, j.id, 'rejected')
  }
  c.run("UPDATE outbox SET state='intent' WHERE job=?", j.id)
  return status(c, j.id, 'dispatching')
}
function recoverLease(c, id) {
  const j = job(c, id),
    o = c.get('SELECT * FROM outbox WHERE job=?', id)
  if (o.state === 'intent' && o.until_ms <= c.clock() && j.state === 'dispatching') {
    c.run("UPDATE outbox SET state='unknown',epoch=epoch+1 WHERE job=?", id)
    return status(c, id, 'unknown')
  }
  if (o.state === 'query' && j.state === 'unknown' && capabilities[link(c, j.link).adapter].query) {
    const order = c.get('SELECT upstream FROM mock_orders WHERE job=?', id)
    if (order) return accepted(c, j, order.upstream)
  }
  return j.state
}
// Simulated endpoints differ in request format and query guarantees.
const adapters = {
  alpha: (p) => ({
    model: p.model,
    prompt: p.prompt,
    format: p.ratio,
    seed: p.params.seed,
    images: p.references,
  }),
  beta: (p) => ({
    engine: p.model,
    description: p.prompt,
    aspect: p.ratio,
    reference: p.references[0],
  }),
}
function send(c, lease, mode) {
  const j = leased(c, lease, 'intent'),
    q = plan(c, j)
  check(active(c, j))
  const payload = q.items.find((x) => x.id === j.shot).payload
  const body = adapters[q.adapter](payload)
  const n = c.get(
    'SELECT count(*) n FROM mock_orders m JOIN generation_jobs j ON j.id=m.job WHERE j.link=?',
    j.link,
  ).n
  const ref = 'order-' + (n + 1)
  if (mode === 'rejected') {
    c.run("UPDATE outbox SET state='stopped' WHERE job=?", j.id)
    c.run('UPDATE generation_jobs SET hold=0 WHERE id=?', j.id)
    return status(c, j.id, 'rejected')
  }
  c.run(
    'INSERT INTO mock_orders VALUES(?,?,?,?,?)',
    j.id,
    j.id,
    ref,
    JSON.stringify(body),
    c.clock(),
  )
  if (mode === 'timeout') return status(c, j.id, 'unknown')
  return ref
}
function download(c, j, mode) {
  check(j.state === 'result_pending', 409, 'NOT_PENDING')
  const order = c.get('SELECT * FROM mock_orders WHERE job=?', j.id)
  check(order, 409, 'NOT_ACCEPTED')
  const p = plan(c, j).items.find((x) => x.id === j.shot).payload
  const size = { square: '256x256', vertical: '144x256', horizontal: '256x144' }[p.ratio]
  if (mode === 'interrupt') return null
  const png = execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=0x' + digest(order.body).slice(0, 6) + ':s=' + size,
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    { timeout: 10000 },
  )
  const bytes = mode === 'corrupt' ? png.subarray(0, 10) : png
  check(digest(bytes) === digest(png), 422, 'BAD_DOWNLOAD')
  const info = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', 'pipe:0'], {
      input: bytes,
      timeout: 10000,
    }),
  )
  const [x] = info.streams
  check(
    info.streams.length === 1 && x.codec_name === 'png' && x.width + 'x' + x.height === size,
    422,
    'BAD_DOWNLOAD',
  )
  const dir = join(c.root, 'assets')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  check(realpathSync(dir) === dir, 409, 'INVALID_PATH')
  const original = 'assets/' + j.id + '.png',
    file = join(c.root, original)
  if (existsSync(file))
    check(
      realpathSync(file) === file &&
        lstatSync(file).nlink === 1 &&
        digest(readFileSync(file)) === digest(png),
      409,
      'QUARANTINE',
    )
  else writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  if (mode === 'after_file' || !active(c, j)) return null
  const preview = 'assets/' + j.id + '.preview.jpg'
  const small = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      'pipe:0',
      '-vf',
      'scale=96:-2',
      '-frames:v',
      '1',
      '-c:v',
      'mjpeg',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    { input: bytes, timeout: 10000 },
  )
  if (!existsSync(join(c.root, preview)))
    writeFileSync(join(c.root, preview), small, { flag: 'wx', mode: 0o600 })
  else
    check(
      realpathSync(join(c.root, preview)) === join(c.root, preview) &&
        digest(readFileSync(join(c.root, preview))) === digest(small),
      409,
      'QUARANTINE',
    )
  return { original, preview, hash: digest(png) }
}
export function simulation(c) {
  function commit(kind, id, fn) {
    return transaction(c.db, () => {
      const value = fn()
      const n = c.run(
        'INSERT INTO audit_events(actor,operation,target,request,at) VALUES(?,?,?,?,?)',
        'mock-worker',
        kind,
        id,
        randomUUID(),
        c.clock(),
      ).lastInsertRowid
      c.run('INSERT INTO change_log VALUES(?,?,?)', n, kind, JSON.stringify({ id }))
      return value
    })
  }
  function dispatch(lease, mode = 'ok') {
    const { id } = lease
    const state = commit('intent', id, () => start(c, lease))
    if (state !== 'dispatching' || mode === 'before_send') return state
    const ref = commit('mock', id, () => send(c, lease, mode))
    if (['unknown', 'rejected'].includes(ref) || mode === 'after_send') return ref
    return commit('accept', id, () => accepted(c, leased(c, lease, 'intent'), ref))
  }
  return {
    claim: (id) => commit('claim', id, () => claim(c, id)),
    dispatch,
    recover: (id) => commit('recover', id, () => recoverLease(c, id)),
    orders: () => c.all('SELECT * FROM mock_orders'),
    receive: (connection, ref, event) =>
      commit('receipt', connection, () => receive(c, connection, ref, event)),
    collect(id, mode) {
      const j = job(c, id)
      if (j.state === 'succeeded') return j.asset
      const out = download(c, j, mode)
      if (!out) return null
      return commit('collect', id, () => {
        check(active(c, j) && job(c, id).state === 'result_pending')
        const asset =
          c.get('SELECT asset FROM files WHERE digest=?', out.hash)?.asset ?? randomUUID()
        if (!c.get('SELECT 1 FROM files WHERE asset=?', asset)) {
          c.run(
            'INSERT INTO assets VALUES(?,?,?,?,?,?,?)',
            asset,
            '模拟生成',
            '模拟结果',
            'image',
            out.original,
            out.hash,
            c.clock(),
          )
          c.run(
            "INSERT INTO files VALUES(?,?,?,?,'image/png',0)",
            asset,
            out.hash,
            out.original,
            out.preview,
          )
        }
        c.run('UPDATE generation_jobs SET asset=? WHERE id=?', asset, id)
        status(c, id, 'succeeded')
        return asset
      })
    },
  }
}
