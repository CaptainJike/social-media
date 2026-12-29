import { jobRoutes } from './jobs.mjs'
import { deliveryRoutes } from './delivery.mjs'
import { simulation } from './simulation.mjs'
import { boardRoutes, projectDefaults } from './versions.mjs'
import { artifactRoutes } from './artifacts.mjs'
import { randomUUID } from 'node:crypto'
import { transaction } from '../storage/database.mjs'
import { scopeStore } from '../storage/platform.mjs'
import { digest, cleanText, requireThat as check } from '../storage/identity.mjs'
import { allows, authorize, permissions } from './policy.mjs'
import { prepareAsset, register, stream } from './team-media.mjs'

const routes = [
  ...jobRoutes,
  ...deliveryRoutes,
  [
    'GET',
    'history/drafts/:draft',
    'project.read',
    (c) => {
      const d = c.get('SELECT id,name,duration,rev FROM drafts WHERE id=?', c.params.draft)
      check(d, 404, 'NOT_FOUND')
      return {
        ...d,
        readOnly: true,
        cues: c.all(
          'SELECT start,end,text FROM cues WHERE draft=? AND original=0 ORDER BY position',
          d.id,
        ),
      }
    },
  ],
  [
    'GET',
    'history/drafts/:draft/content',
    'asset.download',
    (c) => {
      const id = c.params.draft
      check(c.get('SELECT 1 FROM drafts WHERE id=?', id), 404, 'NOT_FOUND')
      return stream(c, 'drafts/' + id + '/clean.mp4', 'video/mp4')
    },
  ],
  ...boardRoutes,
  ...artifactRoutes,
  [
    'GET',
    'context',
    'space.enter',
    (c) => ({
      ...c.info,
      actions: Object.keys(permissions).filter((a) => allows(c.info.roles, a)),
    }),
  ],
  [
    'GET',
    'projects',
    'project.read',
    (c) => c.all('SELECT id,title,stage FROM episodes ORDER BY position LIMIT 100'),
  ],
  ['GET', 'projects/:project', 'project.read', (c) => c.project()],
  [
    'POST',
    'projects',
    'project.write',
    (c) => {
      const id = randomUUID()
      c.run(
        "INSERT INTO episodes(id,position,title,stage,created) VALUES(?,(SELECT count(*) FROM episodes),?,'待编排',?)",
        id,
        cleanText(c.body.title, 240),
        new Date(c.clock()).toISOString(),
      )
      c.run('INSERT INTO owners VALUES(?,?)', id, c.user)
      projectDefaults(c, id)
      return { id, rev: 0 }
    },
  ],
  [
    'GET',
    'assets',
    'asset.preview',
    (c) =>
      c.all(
        'SELECT id,title,type,1 AS rev FROM assets JOIN files ON files.asset=assets.id ORDER BY created DESC LIMIT 100',
      ),
  ],
  ['POST', 'assets', 'asset.write', register],
  ...['content', 'preview'].map((kind) => [
    'GET',
    'assets/:asset/versions/1/' + kind,
    kind === 'preview' ? 'asset.preview' : 'asset.download',
    (c) => {
      const item = c.get('SELECT * FROM files WHERE asset=?', c.params.asset)
      check(item, 404, 'NOT_FOUND')
      return kind === 'preview'
        ? stream(c, item.preview, 'image/jpeg')
        : stream(c, item.original, item.media_type, item.digest)
    },
  ]),
  [
    'GET',
    'audit-events',
    'audit.read',
    (c) => c.all('SELECT * FROM audit_events ORDER BY seq DESC LIMIT 100'),
  ],
]
function routeFor(method, parts) {
  for (const [verb, pattern, action, fn] of routes) {
    const items = pattern.split('/')
    if (verb !== method || items.length !== parts.length) continue
    const params = Object.create(null)
    if (
      items.every((p, i) =>
        p[0] === ':'
          ? /^[\w-]{1,128}$/.test(parts[i]) && (params[p.slice(1)] = parts[i])
          : p === parts[i],
      )
    )
      return { action, fn, params }
  }
  check(false, 404, 'NOT_FOUND')
}
export function operations(auth, clock) {
  const opened = new Map()
  async function handle({ key, parts, req, res, reply, requestId, rev, payload }) {
    const [_, space, ...tail] = parts
    const method = req.method === 'HEAD' ? 'GET' : req.method
    const { action, fn, params } = routeFor(method, tail)
    const { user, info } = authorize(auth, key, space, action)
    const recheck = () => authorize(auth, key, space, action, info.epoch)
    const root = auth.accounts.root(space)
    if (!opened.has(space)) opened.set(space, scopeStore(root, space))
    const ctx = {
      ...opened.get(space),
      params,
      action,
      user,
      info,
      clock,
      recheck,
      req,
      res,
      rev,
      requestId,
      project() {
        const row = this.get('SELECT id,title,stage FROM episodes WHERE id=?', params.project)
        check(row, 404, 'NOT_FOUND')
        return row
      },
      match(n) {
        if (rev !== n)
          throw Object.assign(new Error('STALE_VERSION'), {
            code: 'STALE_VERSION',
            status: rev == null ? 428 : 412,
            current: n,
          })
      },
    }
    const { db, get, run } = ctx
    const target = tail.join('/')
    try {
      const upload = action === 'asset.write'
      ctx.body = upload ? await prepareAsset(ctx, req) : await payload(req)
      recheck()
      const write = method !== 'GET'
      let status = method === 'POST' ? 201 : 200
      if (fn.prepare) {
        const key = req.headers['idempotency-key']
        check(
          typeof key === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(key),
          400,
          'REQUEST_KEY_REQUIRED',
        )
        if (
          !get(
            'SELECT 1 FROM requests WHERE actor=? AND operation=? AND target=? AND request_key=?',
            user,
            action,
            target,
            key,
          )
        ) {
          await fn.prepare(ctx)
          recheck()
        }
      }
      const result = write
        ? transaction(db, () => {
            const k = req.headers['idempotency-key']
            check(
              typeof k === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(k),
              400,
              'REQUEST_KEY_REQUIRED',
            )
            const bodyHash = digest(
              JSON.stringify([
                rev,
                upload ? [ctx.body.fingerprint, ctx.body.title, ctx.body.type] : ctx.body,
              ]),
            )
            const keys = [user, action, target, k]
            const found = get(
              'SELECT body_digest,result FROM requests WHERE actor=? AND operation=? AND target=? AND request_key=?',
              ...keys,
            )
            if (found) {
              check(found.body_digest === bodyHash, 409, 'KEY_CONFLICT')
              status = 200
              return JSON.parse(found.result)
            }
            const value = fn(ctx)
            check(!(value instanceof Promise), 500, 'ASYNC_WRITE')
            status = ctx.status ?? status
            const json = JSON.stringify(value)
            const seq = run(
              'INSERT INTO audit_events(actor,operation,target,request,at) VALUES(?,?,?,?,?)',
              user,
              action,
              target,
              requestId,
              clock(),
            ).lastInsertRowid
            run(
              'INSERT INTO change_log VALUES(?,?,?)',
              seq,
              action,
              JSON.stringify({
                target,
                actor: user,
                version: value.rev ?? null,
                id: value.id ?? null,
                ref: ctx.delta ?? null,
              }),
            )
            run('INSERT INTO requests VALUES(?,?,?,?,?,?)', ...keys, bodyHash, json)
            return value
          })
        : await fn(ctx)
      ctx.afterCommit?.()
      if (!res.headersSent) {
        if (result?.rev != null) res.setHeader('ETag', '"' + result.rev + '"')
        reply(status, result)
      }
    } finally {
      ctx.cleanup?.()
    }
  }
  return {
    handle,
    simulation(space) {
      const root = auth.accounts.root(space)
      if (!opened.has(space)) opened.set(space, scopeStore(root, space))
      return simulation({ ...opened.get(space), auth, clock })
    },
    close() {
      for (const { db } of opened.values()) db.close()
    },
  }
}
