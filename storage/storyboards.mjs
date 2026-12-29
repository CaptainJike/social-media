import { realpathSync, statSync } from 'node:fs'
import { join, extname } from 'node:path'
import { transaction } from './database.mjs'
import { ratios } from '../modules/topics/preferences.mjs'

export function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(Error(message), { status })
}
export function getEpisode(db, id) {
  const episode =
    typeof id === 'string' &&
    db.prepare('SELECT id, title, project FROM episodes WHERE id=?').get(id)
  check(episode, '请先选择当前账号的制作项目', 404)
  return episode
}

export function sources(lib, episode) {
  const catalog = new Map()
  function add(title, url, group) {
    const id = url?.split('/').pop()
    const file = lib.files.get(id)
    if (!file || catalog.has(id)) return
    const format = extname(file).toLowerCase()
    if (!['.jpg', '.jpeg', '.webp', '.png', '.mp4'].includes(format)) return
    catalog.set(id, { id, title, url, group, video: format === '.mp4' })
  }
  for (const a of lib.assets)
    if (['video', 'image'].includes(a.type) && a.usage !== 'overlay') add(a.title, a.url, '素材库')
  const bound = lib.projects.find((p) => p.id === episode.project)
  for (const p of [bound, ...(lib.boards || []).filter((p) => p.episode === episode.id)].filter(
    Boolean,
  )) {
    for (const n of p.nodes) add(n.label || n.type, n.media, 'OpenTV · ' + p.name)
    for (const x of p.exports) add(x.title, x.url, 'OpenTV · ' + p.name)
  }
  return catalog
}

export function readBoard(db, id, defaultRatio) {
  const row = db.prepare('SELECT revision,ratio,script FROM storyboards WHERE episode=?').get(id)
  const shots = db
    .prepare(
      'SELECT line,visual,asset,offsetFrames,frames FROM storyboard_shots WHERE episode=? ORDER BY position',
    )
    .all(id)
  return { revision: 0, ratio: defaultRatio, script: '', ...row, shots }
}

export function readOutputs(db, dir, episode) {
  return db
    .prepare('SELECT * FROM edit_outputs WHERE episode=? ORDER BY created DESC')
    .all(episode)
    .map((row) => {
      const local = row.kind === 'local'
      const folder = local
        ? join(dir, 'drafts', row.target)
        : join(dir, 'edits', row.id, row.target)
      const file = join(
        folder,
        local ? 'clean.mp4' : row.kind === 'concat' ? 'project.concat' : 'project.json',
      )
      let available = false
      try {
        available =
          /^[a-f0-9-]{36}$/.test(row.id) &&
          (row.kind === 'concat' ? /^Cut(?:-[\p{L}\p{N}_-]+)?$/u : /^[a-zA-Z0-9_-]+$/).test(
            row.target,
          ) &&
          realpathSync(file) === file &&
          statSync(file).isFile()
        if (local)
          available = available && !!db.prepare('SELECT id FROM drafts WHERE id=?').get(row.target)
      } catch {
        available = false
      }
      return { ...row, available, folder: !local && available ? folder : undefined }
    })
}

export function saveBoard(db, lib, action) {
  return transaction(db, () => {
    const { episode, revision, ratio, script, shots } = action
    const current = getEpisode(db, episode)
    const before = readBoard(db, episode, ratio)
    check(
      revision === before.revision,
      '其他页面已修改分镜，请先复制尚未保存的文字，再刷新页面',
      409,
    )
    check(
      ratios.some(([key]) => ratio === key),
      '无效画幅',
    )
    const text = (s, n) => typeof s === 'string' && s.length <= n && !s.includes('\0')
    check(
      text(script, 6000) && Array.isArray(shots) && shots.length <= 40,
      '脚本上限 6000 字，最多 40 镜',
    )
    const catalog = sources(lib, current)
    const clean = shots.map((s, i) => {
      const label = '第 ' + (i + 1) + ' 镜'
      const unknown = Object.keys(s || {}).find(
        (k) => !['line', 'visual', 'asset', 'offsetFrames', 'frames'].includes(k),
      )
      check(unknown === undefined, label + ' 包含未支持字段 ' + unknown, 422)
      check(
        s && text(s.line, 24) && !/[\r\n]/.test(s.line) && text(s.visual, 500),
        label + '的字幕限 24 字，画面说明限 500 字',
      )
      check(s.asset === '' || catalog.has(s.asset), label + '的素材不可用，请重新选择本账号素材')
      check(
        Number.isInteger(s.offsetFrames) &&
          s.offsetFrames >= 0 &&
          s.offsetFrames <= 9000 &&
          (!s.offsetFrames || catalog.get(s.asset)?.video),
        label + '入点不正确',
      )
      check(
        Number.isInteger(s.frames) && s.frames >= 6 && s.frames <= 9000,
        label + '时长应在 0.2 至 300 秒之间',
      )
      return {
        line: s.line,
        visual: s.visual,
        asset: s.asset,
        offsetFrames: s.offsetFrames,
        frames: s.frames,
      }
    })
    check(clean.reduce((n, s) => n + s.frames, 0) <= 9000, '当前支持总长 5 分钟以内的工程')
    if (
      revision &&
      before.script === script &&
      before.ratio === ratio &&
      JSON.stringify(before.shots) === JSON.stringify(clean)
    )
      return before
    db.prepare(
      'INSERT INTO storyboards VALUES(?,?,?,?) ON CONFLICT(episode) DO UPDATE SET revision=excluded.revision,ratio=excluded.ratio,script=excluded.script',
    ).run(episode, revision + 1, ratio, script)
    db.prepare('DELETE FROM storyboard_shots WHERE episode=?').run(episode)
    const add = db.prepare('INSERT INTO storyboard_shots VALUES(?,?,?,?,?,?,?)')
    clean.forEach((s, i) =>
      add.run(episode, i, s.line, s.visual, s.asset, s.offsetFrames, s.frames),
    )
    return readBoard(db, episode, ratio)
  })
}
