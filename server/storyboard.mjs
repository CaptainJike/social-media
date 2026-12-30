import { check, fail } from '../modules/input.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readBoard, getEpisode, readOutputs, sources } from '../storage/storyboards.mjs'
import { importDraft } from '../storage/import-draft.mjs'
import { transaction } from '../storage/database.mjs'
import { timeline, assemble, makeDraft } from '../modules/editor/timeline.mjs'
import { tools, withEditor } from '../integrations/editor-mcp.mjs'
import { createTimeline } from '../integrations/concat/timeline.mjs'
import { createCanvas } from '../integrations/opentv/storyboard.mjs'

export function boardView(db, lib, dir, id, options) {
  const episode = getEpisode(db, id)
  return {
    ...readBoard(db, id, options.ratio),
    original: db.get('SELECT original FROM topic_scripts JOIN episodes ON topic_scripts.topic=episodes.topic WHERE episodes.id=?', id)?.original,
    sources: [...sources(lib, episode).values()],
    outputs: readOutputs(db, dir, id),
  }
}
export function localEditors() {
  const editors = tools()
  return { opentv: !!editors.opentv, concat: !!editors.concat }
}

export async function revealEdit(db, dir, { episode, id }) {
  getEpisode(db, episode)
  const output = readOutputs(db, dir, episode).find(
    (row) => row.id === id && row.available && row.folder,
  )
  check(output, '本项目下没有可打开的工程', 404)
  check(process.platform === 'darwin', '请使用复制工程目录', 400)
  try {
    await promisify(execFile)(
      '/usr/bin/open',
      ['-R', join(output.folder, output.kind === 'concat' ? 'project.concat' : 'project.json')],
      { timeout: 5000 },
    )
    return { ok: true }
  } catch {
    check(false, '无法显示文件，请使用复制工程目录', 422)
  }
}

export async function buildEdit(db, lib, dir, action, settings, signal) {
  const { episode, revision, kind } = action
  check(['local', 'concat', 'opentv'].includes(kind), '请选择剪辑方式')
  const e = getEpisode(db, episode)
  const board = readBoard(db, episode, settings.ratio)
  const verify = () => {
    check(!signal.aborted, '已取消')
    check(
      revision > 0 &&
        revision === readBoard(db, episode).revision &&
        e.project === getEpisode(db, episode).project,
      '分镜或项目已变化，请刷新后再生成',
      409,
    )
  }
  verify()
  const existing = readOutputs(db, dir, episode).find(
    (row) => row.available && row.kind === kind && row.revision === revision,
  )
  if (existing) return { ...existing, reused: true }
  check(
    board.script === board.shots.map((s) => s.line).join('\n'),
    '脚本有变动，请先更新分镜再剪辑',
  )
  const plan = await timeline(lib, e, board, kind, signal)
  verify()
  const local = kind === 'local'
  const parent = join(dir, local ? 'drafts' : 'edits')
  const id = randomUUID(),
    key = id.replaceAll('-', '').slice(0, 24)
  const home = join(parent, local ? key : id)
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  check(realpathSync(parent) === parent, '不能使用外部链接目录')
  mkdirSync(home, { mode: 0o700 })
  let target = key,
    version = ''
  try {
    if (local) {
      await assemble(plan, join(home, 'clean.mp4'), signal)
    } else {
      const roots = [...new Set(plan.shots.filter((s) => s.file).map((s) => dirname(s.file)))]
      target = await withEditor(kind, home, roots, signal, async (call, v) => {
        version = String(v)
        return (kind === 'opentv' ? createCanvas : createTimeline)(plan, home, call)
      })
    }
    return transaction(db, () => {
      verify()
      if (local) importDraft(db, makeDraft(plan, key, settings))
      db.run('INSERT INTO edit_outputs VALUES(?,?,?,?,?,?,?)', id,
        episode,
        revision,
        kind,
        target,
        version,
        Date.now(),
      )
      const result = readOutputs(db, dir, episode).find((r) => r.id === id)
      check(result.available, '工程未完整保存', 422)
      return result
    })
  } catch (error) {
    rmSync(home, { recursive: true, force: true })
    if (error.status) throw error
    fail(
      local
        ? '剪辑失败，请检查素材、磁盘空间和 FFmpeg 后重试'
        : '外部工程生成失败，请检查程序版本与素材格式',
      422,
    )
  }
}
