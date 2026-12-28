import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { root } from '../tools/runtime.mjs'

let installing = false
// The choice is explicit. Never accept arbitrary executable names, paths or flags.
export async function install(part) {
  if (!['captions', 'recognition', 'enhancement', 'speech', 'douyin', 'distill'].includes(part))
    throw Object.assign(Error('未知本地工具'), { status: 400 })
  if (installing) throw Object.assign(Error('已有组件正在安装，请完成后刷新'), { status: 409 })
  installing = true
  try {
    await promisify(execFile)(
      process.execPath,
      part === 'distill' ? ['tools/distill-model.mjs'] : ['tools/setup.mjs', part],
      {
        cwd: root,
        timeout: 1800000,
        maxBuffer: 4 * 1024 * 1024,
      },
    )
    return { installed: true }
  } catch {
    throw Object.assign(
      Error('安装未完成。请检查网络、uv、字体和可用磁盘，运行 npm run doctor 后重试。'),
      { status: 503 },
    )
  } finally {
    installing = false
  }
}
