import { spliceArgs } from '../modules/editor/inspection.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { pipeline } from 'node:stream/promises'

const exec = promisify(execFile)
const input = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', '-i']
function check(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 400 })
}
async function inspect(file, signal) {
  const { stdout } = await exec(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,duration,pix_fmt',
      '-of',
      'json',
      ...input,
      file,
    ],
    { signal, timeout: 10000 },
  )
  const v = JSON.parse(stdout).streams[0]
  check(v && v.width * v.height <= 4096 * 2160 && +v.duration > 0, '无法读取视频规格')
  return v
}

// Accept only IDs in the current library. A preview or download never mutates the source.
export async function assetVideo(
  lib,
  res,
  { asset, target, next },
  preview = false,
  splice = false,
) {
  const returned = preview === 'return'
  const row = returned
    ? [...lib.captionVersions, ...lib.projects.flatMap((p) => p.exports)].find(
        (v) => v.returned && v.url === '/media/' + asset,
      )
    : lib.assets.find((a) => a.id === asset && a.type === 'video')
  const mov = row && lib.files.get(asset)
  if (returned)
    check(
      mov && row.duration > 0 && row.width * row.height <= 8192 * 4320,
      '无法读取当前账号的回传版本',
    )
  else if (!splice) check(mov && extname(mov) === '.mov', '当前账号没有这份 MOV 素材')
  const ctrl = new AbortController()
  const signal = ctrl.signal
  const abort = () => ctrl.abort()
  res.once('close', abort)
  const folder = await mkdtemp(join(tmpdir(), 'studio-overlay-'))
  const output = join(folder, 'result.mp4')
  try {
    const overlay = splice || returned ? null : await inspect(mov, signal)
    const args = ['-v', 'error', '-nostdin', '-n']
    if (splice) {
      args.push(...(await spliceArgs(lib, { asset, next }, signal)))
    } else if (returned) {
      const source =
        row.format === 'webm'
          ? ['-protocol_whitelist', 'file', '-f', 'matroska', '-i']
          : [...input.slice(0, -1), '-enable_drefs', '0', '-i']
      args.push(
        ...source,
        mov,
        '-vf',
        "scale='min(1280,iw)':-2:force_divisible_by=2,format=yuv420p",
        '-c:a',
        'aac',
      )
    } else if (preview) {
      args.push(...input, mov, '-t', '12', '-vf', 'scale=480:-2,format=yuv420p', '-c:a', 'aac')
    } else {
      check(
        row.usage === 'overlay' && /^(yuva|rgba|argb|bgra|gbrap)/.test(overlay.pix_fmt),
        '请选择带透明通道的片尾素材',
      )
      const inputs = [
        ...lib.captionVersions,
        ...lib.projects.flatMap((p) => p.exports),
        ...lib.assets.filter((a) => a.type === 'video' && a.usage !== 'overlay'),
      ]
      const source = inputs.find((v) => v.url === '/media/' + target)
      const file = source && lib.files.get(target)
      check(file && extname(file).toLowerCase() === '.mp4', '请选择本账号的 MP4')
      const v = await inspect(file, signal)
      const start = Number(v.duration) - Number(overlay.duration)
      check(start >= 0 && +v.duration <= 300, '成片须长于动画且不超过 5 分钟')
      check(v.width * overlay.height === v.height * overlay.width, '成片和动画的宽高比需要一致')
      args.push(
        ...input,
        file,
        ...input,
        mov,
        '-filter_complex',
        '[1:v]scale=' +
          v.width +
          ':' +
          v.height +
          ',format=yuva420p,setpts=PTS-STARTPTS+' +
          start.toFixed(6) +
          '/TB[tail];' +
          '[0:v]setpts=PTS-STARTPTS[base];[base][tail]overlay=eof_action=pass:repeatlast=0:format=yuv420[video]',
        '-map',
        '[video]',
        '-map',
        '0:a:0?',
        '-c:a',
        'copy',
      )
    }
    await exec(
      'ffmpeg',
      [
        ...args,
        '-c:v',
        'libx264',
        '-threads',
        '4',
        '-preset',
        'fast',
        '-crf',
        preview ? '20' : '15',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        output,
      ],
      { timeout: 300000, signal },
    )
    const info = await stat(output)
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': info.size })
    await pipeline(createReadStream(output), res)
  } catch (e) {
    if (res.destroyed || signal.aborted) return
    if (e.status) throw e
    throw Object.assign(Error('本地合成失败，请检查音视频格式、可用空间和 FFmpeg'), { status: 422 })
  } finally {
    res.off('close', abort)
    await rm(folder, { recursive: true, force: true })
  }
}
