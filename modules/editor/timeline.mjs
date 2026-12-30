import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { realpathSync } from 'node:fs'
import { audioInput, videoSource, streamsOf, mp4Output } from './inspection.mjs'
import { sources, check } from '../../storage/storyboards.mjs'

const exec = promisify(execFile)
const rate = 30
const sizes = { vertical: [1080, 1920], horizontal: [1920, 1080], square: [1080, 1080] }
async function still(file, signal) {
  const args = [
    '-protocol_whitelist',
    'file',
    '-f',
    'image2',
    '-framerate',
    '30',
    '-pattern_type',
    'none',
    '-i',
    file,
  ]
  const [info] = await streamsOf(args, 'width,height,codec_name', signal)
  check(
    info &&
      ['mjpeg', 'png', 'webp'].includes(info.codec_name) &&
      info.width * info.height <= 25000000,
    '需要有效的 PNG、JPG 或 WebP 静态图片，最多 2500 万像素',
  )
  return { args, info }
}

// All three destinations share one time base. Only a pre-production canvas may have missing shots.
export async function timeline(lib, episode, board, kind, signal) {
  check(board.shots.length, '请先将脚本拆成分镜')
  const catalog = sources(lib, episode)
  let frames = 0
  const shots = [],
    cache = new Map()
  async function prepare(row, i) {
    const label = '第 ' + (i + 1) + ' 镜'
    const s = {
      ...row,
      start: frames / rate,
      offset: row.offsetFrames / rate,
      duration: row.frames / rate,
    }
    frames += row.frames
    s.end = frames / rate
    shots.push(s)
    if (!row.asset && kind === 'opentv') return
    const source = catalog.get(row.asset)
    const file = lib.files.get(row.asset)
    check(source && file && realpathSync(file) === file, label + '缺少素材，请重新选择')
    if (!cache.has(file))
      cache.set(
        file,
        source.video ? videoSource(lib, row.asset, signal, source) : still(file, signal),
      )
    const { args, info } = await cache
      .get(file)
      .catch((e) =>
        check(false, label + ' · ' + (e.status ? e.message : '请检查素材是否完整或已移走')),
      )
    Object.assign(s, { file, args, info, video: source.video })
    if (s.video)
      check(
        s.offsetFrames + s.frames <= Math.round(info.duration * rate),
        label + '超出视频长度（' + info.duration.toFixed(2) + ' 秒），请缩短时长或提前入点',
      )
  }
  // Bound concurrent probes and report the earliest failed shot in timeline order.
  for (let i = 0; i < board.shots.length; i += 4) {
    signal?.throwIfAborted()
    const results = await Promise.allSettled(
      board.shots.slice(i, i + 4).map((row, j) => prepare(row, i + j)),
    )
    const failure = results.find((r) => r.status === 'rejected')
    if (failure) throw failure.reason
  }
  const first = shots.find((s) => s.info)?.info
  const even = (n) => Math.floor(n / 2) * 2
  const [width, height] =
    sizes[board.ratio] || (first ? [even(first.width), even(first.height)] : sizes.vertical)
  check(
    width >= 16 && height >= 16 && width <= 3840 && height <= 3840 && width * height <= 4096 * 2160,
    '首镜尺寸超出支持范围，请指定输出画幅',
  )
  return {
    title: episode.title,
    shots,
    width,
    height,
    frames,
    rate,
    ratio: board.ratio,
    sound: shots.some((s) => s.info?.audio),
  }
}

export async function assemble(plan, target, signal) {
  const { shots, width, height, frames, rate, sound } = plan
  const args = ['-v', 'error', '-nostdin', '-n', '-filter_complex_threads', '2']
  const size = `${width}:${height}`
  const filters = []
  let chain = ''
  for (const [i, s] of shots.entries()) {
    args.push('-threads', '1')
    if (s.video) args.push('-ss', String(s.offset), '-t', String(s.duration + 0.1))
    args.push(...s.args)
    const timing = s.video ? `fps=${rate}` : 'loop=loop=-1:size=1:start=0'
    filters.push(
      `[${i}:v:0]setpts=PTS-STARTPTS,scale=${size}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
        `pad=${size}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,${timing},` +
        `tpad=stop_mode=clone:stop=2,trim=end_frame=${s.frames},settb=1/${rate},setpts=N[v${i}]`,
    )
    chain += `[v${i}]`
    if (sound) {
      filters.push(
        `${audioInput(i, s.info)},atrim=end_sample=${s.frames * 1600},asetpts=N/SR/TB[a${i}]`,
      )
      chain += `[a${i}]`
    }
  }
  filters.push(chain + 'concat=n=' + shots.length + ':v=1:a=' + (sound ? '1[v][a]' : '0[v]'))
  args.push('-filter_complex', filters.join(';'), '-map', '[v]')
  if (sound) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k')
  args.push('-r', String(rate), ...mp4Output(target))
  await exec('ffmpeg', args, { signal, timeout: 900000 })
  const streams = await streamsOf([target], 'codec_type,width,height,nb_frames,duration', signal)
  const video = streams.find((x) => x.codec_type === 'video'),
    audio = streams.find((x) => x.codec_type === 'audio')
  check(
    video?.width === width &&
      video.height === height &&
      +video.nb_frames === frames &&
      Math.abs(+video.duration - frames / rate) < 0.002 &&
      (sound ? audio && Math.abs(+audio.duration - frames / rate) < 0.04 : !audio),
    '合成结果帧数或音轨异常，请检查源素材后重试',
    422,
  )
}
export function makeDraft(plan, id, settings) {
  const duration = plan.frames / rate
  return {
    id,
    name: plan.title + ' · 分镜剪辑.mp4',
    updated: Date.now() / 1000,
    rev: 1,
    duration,
    style: {
      x: Math.round(plan.width / 2),
      y: Math.round(plan.height * 0.85),
      color: settings.color,
      size: settings.size,
    },
    original: [{ start: 0, end: duration, text: '', keys: [] }],
    cues: plan.shots.map((s) => ({ start: s.start, end: s.end, text: s.line, keys: [] })),
  }
}
