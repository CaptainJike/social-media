import { execFile, execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const local = ['-protocol_whitelist', 'file', '-f']
export const movInput = [...local, 'mov', '-enable_drefs', '0', '-i']
export const webmInput = [...local, 'matroska', '-i']

function entries(fields, input, count = false) {
  return [
    '-v',
    'error',
    ...(count ? ['-count_packets'] : []),
    '-show_entries',
    'stream=' + fields,
    '-of',
    'json',
    ...input,
  ]
}

export async function streamsOf(input, fields, signal, timeout = 12000) {
  const { stdout } = await exec('ffprobe', entries(fields, input), { signal, timeout })
  return JSON.parse(stdout).streams
}

function args(file, count, webm) {
  const streams = 'codec_type,width,height,avg_frame_rate,duration,nb_frames,codec_name,pix_fmt'
  return entries(
    streams + (count ? ',nb_read_packets' : '') + ':stream_disposition=attached_pic:format=duration',
    [...(webm ? webmInput : movInput), file],
    count,
  )
}

function video(stdout, skipCover) {
  const { streams, format } = JSON.parse(stdout)
  const v = streams.find((s) => s.codec_type === 'video' && !(skipCover && s.disposition?.attached_pic))
  if (!v) throw Error('没有视频轨道')
  const [n, d] = (v.avg_frame_rate || '0/0').split('/').map(Number)
  const rate = d ? n / d : null
  const info = {
    width: v.width,
    height: v.height,
    duration: +format?.duration,
    fps: rate && +rate.toFixed(3),
    frames: Number(v.nb_frames),
    audio: streams.some((s) => s.codec_type === 'audio'),
  }
  return { info, track: v, rate }
}

// Cache only ordinary probes. The account owns the map, never a pending request or its signal.
function remember(cache, file, stat, read, scan = false) {
  if (!cache) return read()
  const key = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/')
  const last = cache.get(file)
  if (last?.key === key && (scan || last.value.track)) return last.value
  function keep(value) {
    cache.set(file, { key, value })
    return value
  }
  const value = read()
  return value instanceof Promise ? value.then(keep) : keep(value)
}

export function inspectFile(cache, file, stat) {
  function scan() {
    try {
      return video(execFileSync('ffprobe', args(file), {
        timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'],
      }))
    } catch {
      // Bad files should not block every refresh. An explicit edit still retries.
      return { info: { warning: '无法读取规格，请核对文件及 FFprobe。' } }
    }
  }
  return remember(cache, file, stat, scan, true).info
}

export async function probe(file, { cache, count, webm, skipCover, ...options } = {}) {
  options.signal?.throwIfAborted()
  if (count || webm || skipCover) cache = undefined
  return remember(cache, file, cache && statSync(file), async () => {
    const { stdout, stderr } = await exec('ffprobe', args(file, count, webm), options)
    if (count && stderr.trim()) throw Error('成片不完整')
    return video(stdout, skipCover)
  })
}
