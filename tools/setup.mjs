import { existsSync, readFileSync, writeFileSync, statfsSync, accessSync, constants } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const mode = process.argv[2] || 'setup'
const python = '.venv/bin/python'
const manifest = JSON.parse(readFileSync('models/manifest.json', 'utf8'))
function run(name, args) {
  const result = spawnSync(name, args, { stdio: 'inherit' })
  if (result.status !== 0) throw Error(name + ' 执行失败，请检查依赖或网络')
}
function available(command) {
  return spawnSync(command, ['-version'], { stdio: 'ignore' }).status === 0
}
function fingerprint(names) {
  const hash = createHash('sha256')
  for (const name of names) hash.update(name).update('\0').update(readFileSync(name)).update('\0')
  return hash.digest('hex')
}
function stamp(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function prepare() {
  const installKey = [
    process.platform,
    process.arch,
    process.versions.modules,
    fingerprint(['package.json', 'package-lock.json', 'requirements.lock', 'tools/setup.mjs']),
  ].join('-')
  const uiFiles = readFileSync('tools/source-files.txt', 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(
      (f) =>
        f === 'index.html' ||
        f.startsWith('web/') ||
        f.startsWith('public/') ||
        f.startsWith('modules/topics/') ||
        f.startsWith('modules/editor/editor.'),
    )
  const uiKey = fingerprint(uiFiles)
  const installStamp = 'node_modules/.social-media-setup'
  const uiStamp = 'dist/.social-media-ui'
  const install =
    mode === 'setup' ||
    !existsSync(python) ||
    !existsSync('node_modules/.bin/vite') ||
    !existsSync('node_modules/react/package.json') ||
    !existsSync('node_modules/saxes/package.json') ||
    stamp(installStamp) !== installKey
  const html = stamp('dist/index.html')
  const missingAsset = [...html.matchAll(/(?:href|src)=["'](\/assets\/[^"']+)["']/g)].some(
    (m) => !existsSync('dist' + m[1]),
  )
  const rebuild = install || !html || missingAsset || stamp(uiStamp) !== uiKey
  if (!rebuild) return false
  accessSync('.', constants.W_OK)
  const disk = statfsSync('.')
  if (install && disk.bavail * disk.bsize < 2 * 1024 ** 3)
    console.warn('磁盘可用空间不足 2 GiB，依赖安装可能失败。')
  if (install) {
    if (spawnSync('uv', ['--version'], { stdio: 'ignore' }).status !== 0)
      throw Error('请先安装 uv，使用 Homebrew 可运行 brew install uv')
    console.log('首次启动或依赖有变动，正在准备 Node.js 和 Python 环境。')
    run('npm', ['ci', '--include=dev', '--include=optional', '--no-fund', '--no-audit'])
    if (!existsSync(python)) run('uv', ['venv', '--python', '3.12', '.venv'])
    if (
      spawnSync(python, ['-IB', '-c', 'import sys; assert sys.version_info[:2]==(3,12)']).status !==
      0
    )
      throw Error('项目 .venv 中的 Python 版本异常，请移走该虚拟环境后重试。')
    run('uv', ['pip', 'sync', '--python', python, 'requirements.lock'])
    run('uv', ['pip', 'check', '--python', python])
  }
  console.log('正在构建工作台页面。')
  run('npm', ['run', 'build'])
  writeFileSync(uiStamp, uiKey)
  return install ? () => writeFileSync(installStamp, installKey) : false
}

function ready() {
  const [v, minor] = process.versions.node.split('.').map(Number)
  if (v < 22 || (v === 22 && minor < 19)) throw Error('请先安装 Node.js 22.19 或以上版本')
  if (!available('ffmpeg') || !available('ffprobe'))
    throw Error('请先安装 FFmpeg（含 FFprobe）并加入 PATH')
  const finish = ['setup', 'ensure'].includes(mode) && prepare()
  if (mode === 'ensure' && !finish) return
  if (!existsSync(python) || !existsSync('dist/index.html'))
    throw Error('请在项目根目录运行 npm run setup')
  if (mode === 'speech') {
    const { repository, revision, size } = manifest.speech
    console.log('仅下载通用语音模型，' + size)
    run(python, [
      '-IB',
      '-c',
      'import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1], revision=sys.argv[2], token=False, allow_patterns=["model.bin","config.json","tokenizer.json","vocabulary.txt"])',
      repository,
      revision,
    ])
  }
  execFileSync(python, [
    '-IB',
    '-c',
    'import cv2, torch, flask, jieba, opencc, requests, bs4, lxml, faster_whisper; import sys; assert sys.version_info[:2]==(3,12)',
  ])
  if (finish) finish()
  const model = join('models', manifest.enhancement.filename)
  const verified =
    existsSync(model) &&
    createHash('sha256').update(readFileSync(model)).digest('hex') === manifest.enhancement.sha256
  const root = join(
    homedir(),
    '.cache/huggingface/hub/models--Systran--faster-whisper-small/snapshots',
    manifest.speech.revision,
  )
  console.log('基础环境通过 · Node ' + process.version + ' · Python 3.12 · FFmpeg / FFprobe')
  console.log(
    '语音识别 · ' +
      (existsSync(join(root, 'model.bin')) ? '已缓存' : '可选，运行 npm run model:speech 下载'),
  )
  console.log('品牌增强 · ' + (verified ? '权重校验通过' : '可选，未提供已校验的专用权重'))
}
try {
  ready()
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
