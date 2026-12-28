import { cardFrame } from '../modules/editor/frame.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFile, mkdir, rm, rename, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const execute = promisify(execFile)
function assert(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 400 })
}
const inside = (x, min, max) => Number.isFinite(x) && x >= min && x <= max
function card(row, duration, frame) {
  const { title, value, start, end, x, y, width, png } = row
  assert(
    [title, value].every((s) => typeof s === 'string' && s.trim() && s.length <= 48),
    '请填写卡片的标签和重点',
  )
  assert(
    inside(start, 0, duration) && inside(end, start + 0.3, duration),
    '卡片时间超出视频或短于 0.3 秒',
  )
  assert(
    Number.isInteger(width) &&
      width >= 200 &&
      width <= 432 &&
      inside(x, frame.left, frame.right - width) &&
      inside(y, frame.top, frame.bottom),
    '信息卡超出安全区',
  )
  assert(
    typeof png === 'string' && png.startsWith('data:image/png;base64,') && png.length < 240000,
    '无效的卡片图片',
  )
  const image = Buffer.from(png.slice(22), 'base64')
  assert(
    image.length >= 32 &&
      image.readUInt32BE(0) === 0x89504e47 &&
      image.readUInt32BE(16) === width &&
      image.readUInt32BE(20) === 180,
    '卡片尺寸与预览不一致',
  )
  return {
    image,
    settings: { title, value, start, end, x: Math.round(x), y: Math.round(y), width },
  }
}
export async function render(lib, dir, payload, episodes = []) {
  const episode = episodes.find((e) =>
    payload.episode ? e.id === payload.episode : payload.project && e.project === payload.project,
  )
  assert(
    episode && (!payload.project || episode.project === payload.project),
    '请选择当前账号的制作项目',
  )
  const project = lib.projects.find((p) => p.id === episode.project)
  const external = project?.exports.find((v) => v.key === payload.source && !v.local)
  const source =
    external ??
    lib.captionVersions.find(
      (v) => (v.draft || v.returned) && v.key === payload.source && v.episodeId === episode.id,
    )
  assert(
    source && source.duration > 0 && source.duration <= 300,
    '请使用 5 分钟以内、能读取时长的原片。文件变更后请刷新。',
  )
  const frame = cardFrame(source)
  assert(
    frame.width >= 2 && frame.height >= 2 && frame.width <= 8192 && frame.height <= 8192,
    '不支持的原片尺寸',
  )
  assert(Array.isArray(payload.cards) && payload.cards.length <= 8, '每版最多 8 张卡片')
  const cards = payload.cards.map((x) => card(x, source.duration, frame))
  const id = randomUUID(),
    temp = join(dir, 'renders', '.' + id)
  await mkdir(temp, { recursive: true, mode: 0o700 })
  const path = (url) => lib.files.get(url.split('/').pop())
  try {
    const args = [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-i',
      path(source.url),
    ]
    const filters = [
      `[0:v]scale=${frame.width}:${frame.height}:force_original_aspect_ratio=increase,crop=${frame.width}:${frame.height},setsar=1,format=yuv420p[base0]`,
    ]
    for (const [i, { image, settings: c }] of cards.entries()) {
      const file = join(temp, 'card' + i + '.png')
      await writeFile(file, image)
      args.push('-loop', '1', '-framerate', '24', '-t', String(c.end - c.start), '-i', file)
      const fade = Math.min(0.18, (c.end - c.start) / 3)
      filters.push(
        '[' +
          (i + 1) +
          `:v]scale=${Math.max(1, Math.round(c.width * frame.scale))}:${Math.max(1, Math.round(180 * frame.scale))},format=rgba,fade=t=in:st=0:d=` +
          fade +
          ':alpha=1,fade=t=out:st=' +
          (c.end - c.start - fade) +
          ':d=' +
          fade +
          ':alpha=1,setpts=PTS-STARTPTS+' +
          c.start +
          '/TB[card' +
          i +
          ']',
      )
      filters.push(
        '[base' +
          i +
          '][card' +
          i +
          ']overlay=x=' +
          Math.round(c.x * frame.scale) +
          ':y=' +
          Math.round(c.y * frame.scale) +
          ':eof_action=pass:repeatlast=0:enable=between(t\\,' +
          c.start +
          '\\,' +
          c.end +
          ')[base' +
          (i + 1) +
          ']',
      )
    }
    args.push(
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[base' + cards.length + ']',
      '-map',
      '0:a:0?',
      '-map_metadata',
      '-1',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '17',
      '-threads',
      '4',
      '-c:a',
      'copy',
      '-movflags',
      '+faststart',
      join(temp, 'preview.mp4'),
    )
    await execute('ffmpeg', args, { timeout: 300000 })
    if (source.srt) await copyFile(path(source.srt), join(temp, 'preview.srt'))
    if (source.csv) await copyFile(path(source.csv), join(temp, 'preview.csv'))
    if (source.cover)
      await copyFile(
        path(source.cover),
        join(temp, path(source.cover).endsWith('.png') ? 'cover.png' : 'cover.jpg'),
      )
    const meta = {
      project: external ? project.id : null,
      episode: episode.id,
      burned: source.burned,
      source: source.key,
      cards: cards.map((x) => x.settings),
      created: Date.now(),
    }
    await writeFile(join(temp, 'render.json'), JSON.stringify(meta, null, 2))
    await rename(temp, join(dir, 'renders', id))
    return id
  } catch (err) {
    await rm(temp, { force: true, recursive: true })
    console.error('本地合成失败', err.stderr?.slice(0, 300) || err.code)
    throw Object.assign(Error('本地合成失败，请检查 FFmpeg、视频音轨和磁盘空间。原件未修改。'), {
      status: 422,
    })
  }
}
