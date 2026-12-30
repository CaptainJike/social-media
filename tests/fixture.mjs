import { tempDir, listen, postJson } from './helpers.mjs'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { server } from '../server/workspace.mjs'
import { pilot, seed } from './seed.mjs'
import { loadLibrary } from '../server/library.mjs'
import { openDatabase, transaction, persistState } from '../storage/database.mjs'
export async function fixture(t, mediaWorker, recognize) {
  const root = tempDir(t, 'social-media-test-')
  const dir = join(root, 'data')
  const home = join(root, 'OpenTV', '试镜测试')
  mkdirSync(join(home, '导出'), { recursive: true })
  writeFileSync(
    join(home, 'project.json'),
    JSON.stringify({
      name: '离线试镜',
      id: pilot,
      canvases: [{ id: 'canvas-1', file: 'canvas.json' }],
      videoOrders: [{ taskId: 'fixture-order-001' }],
    }),
  )
  writeFileSync(join(home, 'canvas.json'), '{"nodes":[],"edges":[]}')
  const prefix = join(home, '导出', '离线样片-纯色-2秒')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=384x672:d=2:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=700:duration=2',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    prefix + '.mp4',
  ])
  writeFileSync(prefix + '.srt', '1\n00:00:00,500 --> 00:00:01,700\n这是一句测试\n')
  const database = openDatabase(dir)
  transaction(database, () => persistState(database, seed(loadLibrary(root, dir))))
  database.close()
  const app = server(root, dir, async () => false, mediaWorker, recognize, {
    name: '测试空间',
    preset: 'molicat',
  })
  const { origin: url } = await listen(t, app)
  const read = async (path = '/api/state') => (await fetch(url + path)).json()
  const post = (body, path = '/api/action') =>
    postJson(url + path, body)
  return { url, read, post, root, dir, prefix }
}
