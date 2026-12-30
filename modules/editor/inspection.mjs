import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { extname } from 'node:path'
import { once } from 'node:events'

const exec = promisify(execFile)
const size = 180 * 320
const fps = 2
const round = (value) => Math.round(value * 1000) / 1000

export const movInput = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', '-i']

export async function streamsOf(args, fields, signal, timeout = 12000) {
  const { stdout } = await exec(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=' + fields, '-of', 'json', ...args],
    { signal, timeout },
  )
  return JSON.parse(stdout).streams
}

export function mp4Output(target, quality = '15', preset = 'fast') {
  return [
    '-c:v',
    'libx264',
    '-threads',
    '4',
    '-preset',
    preset,
    '-crf',
    quality,
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    target,
  ]
}

function requireInput(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 400 })
}
export async function videoSource(lib, id, signal, selected) {
  requireInput(typeof id === 'string' && id.length < 128, '请从当前账号选择视频')
  const file = lib.files.get(id)
  const matches = (v) => v?.url === '/media/' + id
  requireInput(
    file &&
      extname(file).toLowerCase() === '.mp4' &&
      (selected
        ? matches(selected)
        : lib.assets.some((a) => a.type === 'video' && a.usage !== 'overlay' && matches(a)) ||
          lib.projects.some((p) => p.exports.some(matches)) ||
          lib.captionVersions.some(matches)),
    '请选择本账号已有的 MP4',
  )
  const args = [...movInput, file]
  const streams = await streamsOf(args, 'codec_type,width,height,duration,avg_frame_rate', signal)
  const v = streams.find((x) => x.codec_type === 'video')
  requireInput(
    v && v.duration > 0 && v.duration <= 300 && v.width * v.height <= 4096 * 2160,
    '请选择时长不超过 5 分钟、分辨率不超过 4K 的有效视频',
  )
  const [a, b] = v.avg_frame_rate.split('/').map(Number)
  return {
    args,
    info: {
      width: v.width,
      height: v.height,
      duration: +v.duration,
      rate: b ? round(a / b) : null,
      audio: streams.some((x) => x.codec_type === 'audio'),
    },
  }
}

function diff(a, b) {
  let change = 0
  for (let i = 0; i < a.length; i++) change += Math.abs(a[i] - b[i])
  return change / a.length
}

// Stream fixed-size gray samples. A partial pipe read is not a frame boundary.
export async function motion(chunks) {
  let tail = Buffer.alloc(0),
    previous,
    count = 0,
    still = 0,
    first = null,
    cuts = []
  const spans = []
  function close(end) {
    if (first !== null) spans.push({ start: first / fps, end: end / fps })
    first = null
  }
  for await (const bytes of chunks) {
    const data = tail.length ? Buffer.concat([tail, bytes]) : bytes
    let offset = 0
    while (offset + size <= data.length) {
      const frame = data.subarray(offset, offset + size)
      if (previous) {
        const delta = diff(previous, frame)
        if (delta < 1.2) {
          still++
          first ??= count - 1
        } else close(count - 1)
        if (delta > 18) cuts.push(count / fps)
      }
      previous = frame
      count++
      offset += size
    }
    tail = data.subarray(offset)
  }
  if (tail.length || !count) throw Error('incomplete samples')
  close(count - 1)
  const ranked = spans.sort((a, b) => b.end - b.start - (a.end - a.start))
  return {
    fps,
    samples: count,
    stillPercent: count > 1 ? round((still * 100) / (count - 1)) : null,
    longest: count > 1 ? (ranked.length ? ranked[0].end - ranked[0].start : 0) : null,
    spans: ranked.filter((x) => x.end - x.start >= 1).slice(0, 6),
    cuts,
  }
}
function silence(text, duration) {
  const start = [...text.matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1])
  const end = [...text.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1])
  return {
    head: start[0] === 0 ? round(Math.min(duration, end[0] ?? duration)) : 0,
    tail: end.at(-1) >= duration - 0.06 ? round(Math.max(0, duration - start.at(-1))) : 0,
  }
}
async function inspect({ args, info }, signal) {
  const child = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-xerror',
      ...args,
      '-map',
      '0:v:0',
      '-t',
      '300',
      '-vf',
      'fps=2,scale=180:320,format=gray',
      '-f',
      'rawvideo',
      'pipe:1',
      ...(info.audio
        ? [
            '-map',
            '0:a:0',
            '-t',
            '300',
            '-af',
            'silencedetect=noise=-32dB:d=0.15',
            '-f',
            'null',
            '-',
          ]
        : []),
    ],
    { signal, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let log = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (s) => {
    if (log.length < 1000000) log += s
  })
  try {
    const [[code], metrics] = await Promise.all([once(child, 'close'), motion(child.stdout)])
    if (code !== 0) throw Error('decoder')
    return { ...info, ...metrics, silence: info.audio ? silence(log, info.duration) : null }
  } finally {
    if (child.exitCode === null && !child.killed) child.kill()
  }
}
async function edge(video, last, signal) {
  const { stdout } = await exec(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      ...(last ? ['-sseof', '-1'] : []),
      ...video.args,
      '-map',
      '0:v:0',
      '-vf',
      'scale=180:320,format=rgb24' + (last ? ',reverse' : ''),
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { encoding: 'buffer', timeout: 18000, signal },
  )
  if (stdout.length !== size * 3) throw Error('frame unavailable')
  return stdout
}
export function audioInput(i, info) {
  return info.audio
    ? `[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo,apad`
    : 'anullsrc=r=48000:cl=stereo'
}

function pair(lib, { asset, next }, signal) {
  requireInput(asset !== next, '请选择另一条视频')
  return Promise.all([asset, next].map((id) => videoSource(lib, id, signal)))
}

export async function analyze(lib, action, signal) {
  if (!action.next) return inspect(await videoSource(lib, action.asset, signal), signal)
  const [current, next] = await pair(lib, action, signal)
  const [last, first] = await Promise.all([edge(current, true, signal), edge(next, false, signal)])
  return {
    difference: round(diff(last, first)),
    from: current.info,
    to: next.info,
    compatible: current.info.width * next.info.height === current.info.height * next.info.width,
  }
}

export async function spliceArgs(lib, action, signal) {
  const [first, second] = await pair(lib, action, signal)
  const a = first.info,
    b = second.info
  requireInput(
    a.width * b.height === a.height * b.width && a.width % 2 === 0 && a.height % 2 === 0,
    '拼接需要相同宽高比，首段的宽高须为偶数',
  )
  requireInput(a.duration + b.duration <= 300, '拼接总时长不能超过 5 分钟')
  const rate = a.rate > 0 && a.rate <= 60 ? a.rate : 30
  const sound = a.audio || b.audio
  const filter = []
  for (const [i, v] of [a, b].entries()) {
    filter.push(
      `[${i}:v:0]setpts=PTS-STARTPTS,scale=${a.width}:${a.height},setsar=1,fps=${rate},format=yuv420p[v${i}]`,
    )
    if (sound)
      filter.push(`${audioInput(i, v)},atrim=duration=${v.duration},asetpts=PTS-STARTPTS[a${i}]`)
  }
  filter.push(sound ? '[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]' : '[v0][v1]concat=n=2:v=1:a=0[v]')
  return [
    ...first.args,
    ...second.args,
    '-filter_complex',
    filter.join(';'),
    '-map',
    '[v]',
    ...(sound ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k'] : []),
  ]
}
