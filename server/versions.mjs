import { randomUUID } from 'node:crypto'
import { cleanText, digest, requireThat as check } from '../storage/identity.mjs'
import { ratios } from '../modules/topics/preferences.mjs'
export const capabilities = {
  alpha: {
    model: 'still-a',
    ratios: ['horizontal', 'square', 'vertical'],
    refs: 4,
    seed: true,
    query: true,
    dedup: true,
  },
  beta: {
    model: 'still-b',
    ratios: ['vertical', 'square'],
    refs: 1,
    seed: false,
    query: false,
    dedup: false,
  },
}
const kinds = ['brand', 'template', 'actor', 'avatar', 'pet', 'scene', 'account']
const layer = ['ratio', 'watchWords', 'lineLimit', 'style']
export function valid(ok, field) {
  if (!ok)
    throw Object.assign(new Error('INVALID_FIELD'), { code: 'INVALID_FIELD', status: 422, field })
}
export function shape(obj, keys, field = 'body') {
  valid(obj && typeof obj === 'object' && !Array.isArray(obj), field)
  for (const k of Object.keys(obj)) valid(keys.includes(k), field + '.' + k.slice(0, 60))
}
const objectHash = (o) => digest(JSON.stringify(o))
const str = (x, max) => typeof x === 'string' && !x.includes('\0') && x.length <= max
const ratio = (x) => ratios.some(([key]) => key === x)
const configRow = (row) => ({ ...row, body: JSON.parse(row.body) })
function read(c, kind, id, rev) {
  valid(typeof id === 'string' && Number.isSafeInteger(rev), 'configRefs.' + kind)
  const row = c.get(
    'SELECT kind,id,rev,name,state,body FROM configs WHERE kind=? AND id=? AND rev=?',
    kind,
    id,
    rev,
  )
  check(row, 404, 'NOT_FOUND')
  return configRow(row)
}
function resolve(c, kind, ref) {
  shape(ref, ['id', 'rev'], 'configRefs.' + kind)
  const row = read(c, kind, ref.id, ref.rev)
  check(
    row.state === 'published' &&
      c.get(
        'SELECT state FROM configs WHERE kind=? AND id=? ORDER BY rev DESC LIMIT 1',
        kind,
        row.id,
      ).state !== 'archived',
    409,
    'INACTIVE_VERSION',
  )
  return row
}
export function permitted(c, id) {
  valid(typeof id === 'string', 'asset')
  const f = c.get(
    'SELECT *, (SELECT max(rev) FROM permissions_history WHERE asset=files.asset) AS rev FROM files WHERE asset=?',
    id,
  )
  check(f, 404, 'NOT_FOUND')
  check(f.allowed, 403, 'USAGE_REVOKED')
  return f
}
function rights(c) {
  const id = c.params.asset
  shape(c.body, ['allowed', 'reason'])
  valid(typeof c.body.allowed === 'boolean', 'allowed')
  check(c.get('SELECT 1 FROM files WHERE asset=?', id), 404, 'NOT_FOUND')
  const rev = c.get('SELECT count(*) AS n FROM permissions_history WHERE asset=?', id).n
  c.match(rev)
  c.run(
    'INSERT INTO permissions_history VALUES(?,?,?,?,?,?)',
    id,
    rev + 1,
    +c.body.allowed,
    cleanText(c.body.reason),
    c.user,
    c.clock(),
  )
  c.run('UPDATE files SET allowed=? WHERE asset=?', +c.body.allowed, id)
  return { id, rev: rev + 1, allowed: c.body.allowed }
}
function version(c) {
  const kind = c.params.kind
  check(kinds.includes(kind), 404, 'NOT_FOUND')
  shape(c.body, ['id', 'name', 'state', 'body'])
  const {
    id = kind === 'account' ? 'defaults' : randomUUID(),
    state = 'published',
    body: b,
  } = c.body
  valid(typeof id === 'string' && (kind !== 'account' || id === 'defaults'), 'id')
  if (kind === 'template') {
    shape(b, ['pattern'])
    valid(
      str(b.pattern, 500) &&
        b.pattern.includes('{visual}') &&
        !/[{}]/.test(b.pattern.replace(/\{(visual|line)\}/g, '')),
      'body.pattern',
    )
  } else if (['brand', 'account'].includes(kind)) {
    shape(b, layer)
    if ('ratio' in b) valid(ratio(b.ratio), 'body.ratio')
    if ('style' in b) valid(str(b.style, 160), 'body.style')
    if ('watchWords' in b)
      valid(
        Array.isArray(b.watchWords) &&
          b.watchWords.length <= 50 &&
          b.watchWords.every((x) => str(x, 32) && x.trim()),
        'body.watchWords',
      )
    if ('lineLimit' in b)
      valid(
        Number.isSafeInteger(b.lineLimit) && b.lineLimit >= 0 && b.lineLimit <= 200,
        'body.lineLimit',
      )
  } else {
    shape(b, ['reference', 'description'])
    if (b.reference != null) permitted(c, b.reference)
    valid(str(b.description, 300), 'body.description')
  }
  valid(['draft', 'published', 'archived'].includes(state), 'state')
  const rev = c.get('SELECT coalesce(max(rev),0) n FROM configs WHERE kind=? AND id=?', kind, id).n
  if (!rev && kind !== 'account') valid(!c.body.id, 'id')
  c.match(rev)
  c.run(
    'INSERT INTO configs VALUES(?,?,?,?,?,?,?,?)',
    kind,
    id,
    rev + 1,
    cleanText(c.body.name),
    state,
    JSON.stringify(b),
    c.user,
    c.clock(),
  )
  return read(c, kind, id, rev + 1)
}
export function projectDefaults(c, id) {
  shape(c.body, ['title', 'configRefs', 'ratio'])
  const { configRefs = {}, ratio: r } = c.body
  shape(configRefs, ['brand', 'template'], 'configRefs')
  for (const [kind, ref] of Object.entries(configRefs)) resolve(c, kind, ref)
  if (r !== undefined) valid(ratio(r), 'ratio')
  const row = c.get(
    "SELECT rev,state,body FROM configs WHERE kind='account' AND state!='draft' ORDER BY rev DESC LIMIT 1",
  )
  const account = row?.state === 'published' ? { rev: row.rev, body: JSON.parse(row.body) } : null
  c.run(
    'INSERT INTO project_defaults VALUES(?,?)',
    id,
    JSON.stringify({ configRefs, account, ratio: r }),
  )
}
export function snapshot(c, project, v = 'latest') {
  const row = c.get(
    'SELECT * FROM snapshots WHERE project=? ' +
      (v === 'latest' ? 'ORDER BY rev DESC LIMIT 1' : 'AND rev=?'),
    project,
    ...(v === 'latest' ? [] : [v]),
  )
  check(row, 404, 'NOT_FOUND')
  return { ...JSON.parse(row.body), rev: row.rev, snapshotId: row.id, fingerprint: row.fingerprint }
}
export function validateUsage(c, board) {
  for (const [id, ref] of Object.entries(board.files)) {
    const f = permitted(c, id)
    check(f.digest === ref.digest && f.rev === ref.rev, 409, 'USAGE_CHANGED')
  }
}
function plan(c, save = false) {
  const project = c.project().id
  const latest = c.get('SELECT * FROM snapshots WHERE project=? ORDER BY rev DESC LIMIT 1', project)
  const rev = latest?.rev || 0
  c.match(rev)
  const prev = latest ? JSON.parse(latest.body) : null
  const defaults = JSON.parse(
    c.get('SELECT body FROM project_defaults WHERE project=?', project)?.body ||
      '{"configRefs":{}}',
  )
  shape(c.body, ['configRefs', 'script', 'shots', 'ratio', 'previewDigest'])
  const {
    script,
    shots,
    configRefs = prev?.configRefs ?? defaults.configRefs,
    ratio: override = prev?.override,
  } = c.body
  valid(str(script, 6000), 'script')
  shape(configRefs, ['brand', 'template'], 'configRefs')
  const sources = {},
    effective = {},
    configs = {}
  function merge(name, b) {
    for (const [k, v] of Object.entries(b)) {
      effective[k] = v
      sources[k] = name
    }
  }
  merge('default', { ratio: 'vertical', watchWords: [], style: '', lineLimit: 0 })
  for (const [k, ref] of Object.entries(configRefs)) configs[k] = resolve(c, k, ref)
  if (configs.brand) merge('brand@' + configs.brand.rev, configs.brand.body)
  if (defaults.account) merge('account@' + defaults.account.rev, defaults.account.body)
  if (defaults.ratio) merge('project', { ratio: defaults.ratio })
  if (override != null) {
    valid(ratio(override), 'ratio')
    merge('board', { ratio: override })
  }
  const warnings = effective.watchWords.filter((w) => script.includes(w)).map((word) => ({ word }))
  const oldIds = new Set(prev?.shots.map((x) => x.shotId)),
    seen = new Set(),
    files = Object.create(null)
  function use(id) {
    const f = permitted(c, id)
    files[id] = { digest: f.digest, rev: f.rev }
  }
  valid(Array.isArray(shots) && shots.length <= 40, 'shots')
  const rows = shots.map((s, i) => {
    const p = 'shots.' + i
    shape(
      s,
      [
        'shotId',
        'copyOf',
        'line',
        'visual',
        'caption',
        'frames',
        'offsetFrames',
        'asset',
        'bindings',
        'generation',
      ],
      p,
    )
    const {
      line = '',
      visual = '',
      frames = 90,
      offsetFrames = 0,
      shotId,
      copyOf,
      asset,
      caption = { mode: 'pending' },
      bindings = {},
      generation,
    } = s
    valid(str(line, 200) && str(visual, 500), p + '.text')
    valid(
      Number.isInteger(frames) &&
        frames >= 6 &&
        frames <= 900 &&
        Number.isSafeInteger(offsetFrames) &&
        offsetFrames >= 0 &&
        offsetFrames <= 108000,
      p + '.frames',
    )
    if (shotId !== undefined) {
      valid(oldIds.has(shotId) && !seen.has(shotId) && copyOf === undefined, p + '.shotId')
      seen.add(shotId)
    }
    if (copyOf !== undefined) valid(oldIds.has(copyOf), p + '.copyOf')
    if (asset !== undefined) use(asset)
    shape(caption, ['mode', 'text', 'start', 'end'], p + '.caption')
    const mode = caption.mode
    valid(['text', 'intentional_none', 'pending'].includes(mode), p + '.caption.mode')
    if (mode === 'text') {
      valid(
        str(caption.text, 200) && caption.text.trim() && !/[\r\n]/.test(caption.text),
        p + '.caption.text',
      )
      const { start = 0, end = frames } = caption
      valid(
        Number.isInteger(start) &&
          Number.isInteger(end) &&
          start >= 0 &&
          end > start &&
          end <= frames,
        p + '.caption.end',
      )
    } else valid(Object.keys(caption).length === 1, p + '.caption')
    if (effective.lineLimit && line.length > effective.lineLimit)
      warnings.push({ shot: i, limit: effective.lineLimit })
    shape(bindings, ['actor', 'avatar', 'pet', 'scene'], p + '.bindings')
    const bound = {}
    for (const [k, ref] of Object.entries(bindings)) {
      const conf = resolve(c, k, ref)
      if (conf.body.reference) use(conf.body.reference)
      bound[k] = conf
    }
    let payload
    if (generation != null) {
      shape(generation, ['adapter', 'model', 'ratio', 'params', 'references'], p + '.generation')
      const { adapter, model, ratio: r, params = {}, references = [] } = generation
      const cap = Object.hasOwn(capabilities, adapter) && capabilities[adapter]
      valid(cap && cap.model === model && cap.ratios.includes(r), p + '.generation.model')
      shape(params, cap.seed ? ['seed'] : [], p + '.generation.params')
      if ('seed' in params)
        valid(
          Number.isInteger(params.seed) && params.seed >= 0 && params.seed < 2147483648,
          p + '.generation.params.seed',
        )
      valid(
        Array.isArray(references) &&
          references.length <= cap.refs &&
          references.every((k) => Object.hasOwn(bound, k) && bound[k].body.reference),
        p + '.generation.references',
      )
      const pattern = configs.template?.body.pattern ?? '{visual}'
      valid(visual.trim() && (!pattern.includes('{line}') || line.trim()), p + '.visual')
      payload = {
        adapter,
        model,
        ratio: r,
        params,
        prompt: pattern.replace(/\{(visual|line)\}/g, (_, k) => (k === 'visual' ? visual : line)),
        references: references.map((k) => files[bound[k].body.reference].digest),
      }
    }
    return {
      shotId,
      copyOf: shotId ? prev.shots.find((x) => x.shotId === shotId)?.copyOf : copyOf,
      line,
      visual,
      frames,
      offsetFrames,
      asset,
      caption,
      bindings,
      generation,
      bound,
      payload,
    }
  })
  const board = {
    project,
    script,
    configRefs,
    configs,
    override,
    sources,
    effective,
    warnings,
    files,
    shots: rows,
  }
  const diff = {
    added: rows.filter((x) => !x.shotId).length,
    removed: [...oldIds].filter((id) => !seen.has(id)),
    changed: Object.keys(effective).filter(
      (k) => JSON.stringify(effective[k]) !== JSON.stringify(prev?.effective[k]),
    ),
  }
  const previewDigest = objectHash([c.space, rev, board])
  if (!save) {
    c.status = 200
    return { ...board, previewDigest, diff, rev }
  }
  check(c.body.previewDigest === previewDigest, 409, 'PREVIEW_REQUIRED')
  for (const row of rows) row.shotId ??= randomUUID()
  const fingerprint = objectHash(board)
  if (fingerprint === latest?.fingerprint) return snapshot(c, project)
  const id = randomUUID()
  c.run(
    'INSERT INTO snapshots VALUES(?,?,?,?,?,?,?)',
    project,
    rev + 1,
    id,
    JSON.stringify(board),
    fingerprint,
    c.user,
    c.clock(),
  )
  for (const [i, s] of rows.entries())
    c.run('INSERT INTO shot_bindings VALUES(?,?,?,?)', id, s.shotId, i, JSON.stringify(s.bound))
  c.delta = { snapshotId: id, fingerprint }
  return { ...snapshot(c, project), diff }
}
export const boardRoutes = [
  ['PUT', 'assets/:asset/rights', 'config.write', rights],
  [
    'GET',
    'config/:kind',
    'config.read',
    (c) => {
      check(kinds.includes(c.params.kind), 404, 'NOT_FOUND')
      return c
        .all(
          'SELECT kind,id,rev,name,state,body FROM configs WHERE kind=? ORDER BY rowid DESC LIMIT 100',
          c.params.kind,
        )
        .map(configRow)
    },
  ],
  [
    'GET',
    'config/:kind/:id/versions/:v',
    'config.read',
    (c) => read(c, c.params.kind, c.params.id, Number(c.params.v)),
  ],
  ['POST', 'config/:kind/versions', 'config.write', version],
  ['GET', 'connections/capabilities', 'config.read', () => capabilities],
  ['POST', 'projects/:project/preview', 'project.write', (c) => plan(c)],
  ['PUT', 'projects/:project/board', 'project.write', (c) => plan(c, true)],
  [
    'GET',
    'projects/:project/boards/:v',
    'project.read',
    (c) => snapshot(c, c.project().id, c.params.v),
  ],
]
