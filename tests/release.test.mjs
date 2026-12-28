import { python } from '../tools/runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  copyFileSync,
  chmodSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { server } from '../server/main.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
function isolated(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('release guard verifies actual Git index, excludes private data and rejects credential literals', (t) => {
  const cwd = isolated(t)
  const env = {
    ...process.env,
    HOME: cwd,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    delete env[key]
  const run = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' })
  const check = () =>
    spawnSync(python, ['-IB', 'tools/package_source.py', '--index'], {
      cwd,
      env,
      encoding: 'utf8',
    })
  run('init', '-q')
  const names = readFileSync(join(root, 'tools/source-files.txt'), 'utf8').trim().split(/\r?\n/)
  for (const name of names) {
    const f = join(cwd, name)
    mkdirSync(dirname(f), { recursive: true })
    copyFileSync(join(root, name), f)
    chmodSync(f, name.endsWith('.command') || name === '.githooks/pre-commit' ? 0o755 : 0o644)
  }
  const privateFiles = [
    'data/accounts/example/studio.sqlite-wal',
    'storage/returns/.incoming-example',
    'config/local.json',
    '.tools/opentv-mcp',
    '.tools/Concat.app/Contents/MacOS/concat',
    'models/whisper/model.bin',
    'tools/.env.prod',
    'web/src/local.key',
    'docs/private.mp4',
    'backup/manifest.json',
    'vendor/media-parser/src/parsers/cctv_parser.py',
  ]
  for (const name of privateFiles) {
    const file = join(cwd, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'ignored')
  }
  run('add', '.')
  assert.deepEqual(run('ls-files', '-z').split('\0').filter(Boolean).sort(), names.sort())
  const ok = check()
  assert.equal(ok.status, 0, ok.stderr)
  const readme = join(cwd, 'README.md')
  const original = readFileSync(readme)
  for (const bad of [
    'app_' + 'secret = "' + 'fake-credential' + '"',
    '/Us' + 'ers/' + 'sample/workspace',
    'gh' + 'p_' + 'q'.repeat(36),
  ]) {
    writeFileSync(readme, bad)
    run('add', 'README.md')
    writeFileSync(readme, original)
    const blocked = check()
    assert.notEqual(blocked.status, 0)
    assert.match(blocked.stderr, /README.md/)
    assert(!blocked.stderr.includes(bad))
  }
  run('add', 'README.md')
  run('add', '-f', privateFiles[0])
  assert.notEqual(check().status, 0)
})

test('startup rejects occupied ports from another data root without opening an account', async (t) => {
  const dir = isolated(t)
  const app = server(dir)
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  t.after(() => app.close())
  const port = app.address().port
  const response = await fetch('http://127.0.0.1:' + port + '/api/health')
  const body = await response.json()
  assert.deepEqual(Object.keys(body).sort(), ['app', 'instance'])
  assert.equal(body.app, 'social-media')
  assert(!JSON.stringify(body).includes(dir))
  const { execFile } = await import('node:child_process')
  const invoke = (data) =>
    new Promise((resolve) =>
      execFile(
        process.execPath,
        ['tools/start.mjs'],
        {
          cwd: root,
          env: { ...process.env, SOCIAL_MEDIA_PORT: String(port), SOCIAL_MEDIA_DATA: data },
          timeout: 10000,
        },
        (error, stdout, stderr) => resolve({ status: error?.code || 0, stdout, stderr }),
      ),
    )
  assert.equal((await invoke(dir)).status, 0)
  const other = join(dir, 'unrelated')
  const conflict = await invoke(other)
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /占用/)
  assert(!readdirSync(dir).includes('unrelated'))
})
