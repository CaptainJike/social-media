import { fail } from '../modules/input.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { root } from '../tools/runtime.mjs'

let installing = false
// The choice is explicit. Never accept arbitrary executable names, paths or flags.
export async function install(part) {
  if (!['captions', 'recognition', 'enhancement', 'speech', 'douyin', 'distill'].includes(part))
    fail('未知本地工具')
  if (installing) fail('已有组件正在安装，请完成后刷新', 409)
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
    fail('安装未完成。请检查网络、uv、字体和可用磁盘，运行 npm run doctor 后重试。', 503)
  } finally {
    installing = false
  }
}
