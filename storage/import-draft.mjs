import { deepStrictEqual } from 'node:assert'
export function importDraft(db, doc) {
  const { id, name, rev, updated, duration, style } = doc
  const manual =
    doc.original.length === 1 &&
    doc.original[0].text === '' &&
    doc.original[0].start === 0 &&
    doc.original[0].end === duration
  if (!/^[a-f0-9]{24}$/.test(id) || (!manual && doc.cues.length !== doc.original.length))
    throw Error('草稿结构无法识别')
  db.prepare('INSERT INTO drafts VALUES(?,?,?,?,?,?)').run(
    id,
    name,
    rev,
    updated,
    duration,
    JSON.stringify(style),
  )
  const insert = db.prepare('INSERT INTO cues VALUES (?,?,?,?,?,?,?)')
  for (const [n, cues] of [doc.cues, doc.original].entries()) {
    cues.forEach((c, i) => insert.run(id, i, n, c.start, c.end, c.text, JSON.stringify(c.keys)))
  }
  const row = { ...db.prepare('SELECT * FROM drafts WHERE id=?').get(id) }
  row.style = JSON.parse(row.style)
  for (const [i, key] of ['cues', 'original'].entries()) {
    row[key] = db
      .prepare(
        'SELECT start,end,text,keywords FROM cues WHERE draft=? AND original=? ORDER BY position',
      )
      .all(id, i)
      .map(({ keywords, ...cue }) => ({ ...cue, keys: JSON.parse(keywords) }))
  }
  deepStrictEqual(row, doc, '数据库草稿与来源不一致，已停止')
}
