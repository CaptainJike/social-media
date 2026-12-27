// Local stdio only. Commands come from the host at launch, never from a project or HTTP input.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const localTools = fileURLToPath(new URL('../.tools/', import.meta.url))

function executable(file, script = false) {
  try {
    if (!file || !isAbsolute(file)) return
    const path = realpathSync(file)
    accessSync(path, script ? constants.R_OK : constants.X_OK)
    if (statSync(path).isFile()) return path
  } catch {
    return
  }
}
export function tools(env = process.env) {
  const open = executable(env.SOCIAL_MEDIA_OPENTV_MCP || join(localTools, 'opentv-mcp'), true)
  return {
    concat: env.SOCIAL_MEDIA_CONCAT_BIN
      ? executable(env.SOCIAL_MEDIA_CONCAT_BIN)
      : executable('/Applications/Concat.app/Contents/MacOS/concat') ||
        executable(join(localTools, 'Concat.app/Contents/MacOS/concat')),
    opentv: open && /\.(ts|mjs)$/.test(open) ? open : undefined,
  }
}
export async function withEditor(kind, home, roots, signal, work) {
  const entry = tools()[kind]
  const name = kind === 'opentv' ? 'OpenTV' : 'Concat'
  const fail = (message) => Object.assign(Error(name + ' · ' + message), { status: 422 })
  if (!entry) throw fail('未配置本机程序，仍可使用本地剪辑')
  const open = kind === 'opentv'
  const child = spawn(
    open ? process.execPath : entry,
    open ? ['--experimental-strip-types', entry] : ['--mcp', 'headless'],
    {
      cwd: home,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        HOME: home,
        PATH: process.env.PATH,
        LANG: 'en_US.UTF-8',
        TMPDIR: home,
        OPENTV_CONFIG_PATH: join(home, 'config.json'),
        OPENTV_PROJECTS_DIR: home,
        OPENTV_IMPORT_ALLOWED_DIRS: roots.join(':'),
        OPENTV_TELEMETRY: '0',
        DO_NOT_TRACK: '1',
        CONCAT_MCP_ROOTS: [home, ...roots].join(':'),
      },
    },
  )
  const reader = createInterface({ input: child.stdout })
  let seq = 0,
    pending,
    closed = false
  function stop() {
    closed = true
    pending?.reject(fail(signal.aborted ? '已取消' : '接口未响应，请检查程序版本和运行依赖'))
    child.stdin.end()
    if (child.exitCode === null && !child.killed) child.kill()
  }
  child.once('error', stop)
  child.once('close', stop)
  child.stdin.once('error', stop)
  signal.addEventListener('abort', stop, { once: true })
  reader.on('line', (line) => {
    try {
      const r = JSON.parse(line)
      if (!pending || r.id !== pending.id) return
      if (r.error || r.result?.isError)
        pending.reject(fail(pending.label + ' 失败，请检查素材与接口版本'))
      else pending.resolve(r.result)
    } catch {
      stop()
    }
  })
  async function request(method, params) {
    if (closed || signal.aborted) throw fail('连接已关闭')
    const id = ++seq
    const timeout = setTimeout(stop, 45000)
    try {
      return await new Promise((resolve, reject) => {
        pending = { id, resolve, reject, label: params.name || method }
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id, params }) + '\n')
      })
    } finally {
      pending = null
      clearTimeout(timeout)
    }
  }
  try {
    const { serverInfo } = await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'social-media', version: '1' },
    })
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}\n')
    const names = new Set((await request('tools/list', {})).tools.map((t) => t.name))
    const call = async (tool, args = {}) => {
      if (!names.has(tool)) throw fail('缺少 ' + tool + '，请升级')
      const result = await request('tools/call', { name: tool, arguments: args })
      if (result.structuredContent) return result.structuredContent
      return JSON.parse(result.content.find((x) => x.type === 'text').text)
    }
    return await work(call, serverInfo.version, names)
  } finally {
    signal.removeEventListener('abort', stop)
    reader.close()
    stop()
  }
}
