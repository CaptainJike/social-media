import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const port = Number(process.env.SOCIAL_MEDIA_PORT || 41732)
const url = 'http://127.0.0.1:' + port + '/'

function show() {
  console.log('Social Media · ' + url)
  if (process.argv.includes('--open') && spawnSync('open', [url]).status !== 0)
    console.log('浏览器未能自动打开，请访问上面的地址。')
}

async function start() {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('SOCIAL_MEDIA_PORT 必须为 1 至 65535 的整数')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 19))
    throw Error('请先安装 Node.js 22.19 或更高版本，重新打开终端后再启动。')
  const conflict =
    '端口 ' + port + ' 已被其他程序或另一套工作台占用。请先停止原进程或指定其他 SOCIAL_MEDIA_PORT。'
  let running
  try {
    const response = await fetch(url + 'api/health', {
      redirect: 'error',
      signal: AbortSignal.timeout(1800),
    })
    if (!response.ok) throw Error()
    running = await response.json()
    if (running?.app !== 'social-media') throw Error()
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED') throw Error(conflict)
  }
  if (running) {
    const { instanceId } = await import('../server/main.mjs')
    if (running.instance !== instanceId()) throw Error(conflict)
    console.log('工作台已运行。更新代码后请先关闭原进程再启动。')
    return show()
  }
  const setup = spawnSync(process.execPath, ['tools/setup.mjs', 'ensure'], { stdio: 'inherit' })
  if (setup.status !== 0) throw Error('准备环境未完成。请按上方提示修复，再重新启动。')
  const { server } = await import('../server/main.mjs')
  const app = server()
  app.listen(port, '127.0.0.1')
  try {
    await once(app, 'listening')
  } catch (error) {
    app.close()
    if (error.code === 'EADDRINUSE') throw Error(conflict)
    throw error
  }
  console.log('保留终端窗口，按 Control+C 停止本地工作台。')
  show()
}

start().catch((error) => {
  console.error('启动失败，' + error.message)
  process.exitCode = 1
})
