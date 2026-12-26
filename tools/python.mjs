import { spawnSync } from 'node:child_process'
import { python, root } from './runtime.mjs'
const result = spawnSync(python, ['-IB', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' })
if (result.error) console.error('未找到项目的 Python 环境，请先运行 npm run setup')
process.exitCode = result.status ?? 1
