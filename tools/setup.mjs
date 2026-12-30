import { existsSync, readFileSync, writeFileSync, statfsSync, accessSync, constants } from 'node:fs'
import { promisify } from 'node:util'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { python, manifest, capabilities, enhancementPath, speechDir, windows } from './runtime.mjs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const packages = {
  captions: ['flask', 'numpy', 'opencv-python-headless', 'pillow'],
  recognition: ['jieba', 'opencc-python-reimplemented', 'faster-whisper', 'numpy'],
  enhancement: ['torch'],
}
function installParts(parts) {
  const requested = new Set(parts.flatMap((k) => packages[k]))
  // Install the selected parts against the same lock without removing existing optional tools.
  run('uv', [
    'pip',
    'install',
    '--python',
    python,
    '-c',
    'requirements.lock',
    '-r',
    'vendor/media-parser/requirements.lock',
    ...requested,
  ])
  run('uv', ['pip', 'check', '--python', python])
}
function run(name, args) {
  const result = spawnSync(name, args, { stdio: 'inherit', shell: windows && name === 'npm' })
  if (result.status !== 0) throw Error(name + ' 执行失败，请检查依赖或网络')
}
function fingerprint(names) {
  const hash = createHash('sha256')
  for (const name of names) hash.update(name).update('\0').update(readFileSync(name)).update('\0')
  return hash.digest('hex')
}
function stamp(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function prepare(mode) {
  const installKey = [
    process.platform,
    process.arch,
    process.versions.modules,
    fingerprint([
      'package.json',
      'package-lock.json',
      'requirements.lock',
      'vendor/media-parser/requirements.lock',
      'tools/setup.mjs',
      'tools/runtime.mjs',
    ]),
  ].join('-')
  const uiFiles = readFileSync('tools/source-files.txt', 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(
      (f) =>
        f === 'index.html' ||
        f === 'tools/build.mjs' ||
        f.startsWith('web/') ||
        f.startsWith('public/') ||
        f.startsWith('modules/topics/') ||
        f === 'modules/analytics/duration.mjs' ||
        f === 'modules/analytics/calibration.mjs' ||
        f.startsWith('modules/editor/editor.') ||
        f === 'modules/editor/script.mjs' ||
        f === 'modules/editor/frame.mjs',
    )
  const uiKey = fingerprint(uiFiles)
  const installStamp = 'node_modules/.social-media-setup'
  const uiStamp = 'dist/.social-media-ui'
  const install =
    mode === 'setup' ||
    !existsSync(python) ||
    !existsSync('node_modules/esbuild/bin/esbuild') ||
    !existsSync('node_modules/react/package.json') ||
    !existsSync('node_modules/@number-flow/react/package.json') ||
    !existsSync('node_modules/playwright-core/index.mjs') ||
    !existsSync('node_modules/saxes/package.json') ||
    stamp(installStamp) !== installKey
  const html = stamp('dist/index.html')
  // A missing lazy route must also trigger repair, even when index.html is intact.
  const assets = stamp('dist/.assets').trim().split('\n')
  const missingAsset =
    assets.some((file) => !file || !existsSync(join('dist/assets', file))) ||
    [...html.matchAll(/(?:href|src)=["'](\/assets\/[^"']+)["']/g)].some(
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
    const previous = capabilities()
    installParts(Object.keys(packages).filter((k) => previous[k]))
  }
  console.log('正在构建工作台页面。')
  run('npm', ['run', 'build'])
  writeFileSync(uiStamp, uiKey)
  return install ? () => writeFileSync(installStamp, installKey) : false
}

export async function ready(mode) {
  const [v, minor] = process.versions.node.split('.').map(Number)
  if (v < 22 || (v === 22 && minor < 19)) throw Error('请先安装 Node.js 22.19 或以上版本')
  try {
    const run = promisify(execFile)
    await Promise.all(['ffmpeg', 'ffprobe'].map((name) => run(name, ['-version'])))
  } catch {
    throw Error('请先安装 FFmpeg（含 FFprobe）并加入 PATH')
  }
  const finish = (['setup', 'ensure'].includes(mode) || (mode === 'douyin' && !capabilities().douyin)) && prepare(mode)
  if (mode === 'ensure' && !finish) return
  if (!existsSync(python) || !existsSync('dist/index.html'))
    throw Error('请在项目根目录运行 npm run setup')
  if (Object.hasOwn(packages, mode))
    installParts(mode === 'enhancement' ? ['captions', mode] : [mode])
  if (mode === 'full') installParts(Object.keys(packages))
  if (mode === 'speech') {
    installParts(['recognition'])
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
    'import requests,lxml.etree,sys; assert sys.version_info[:2]==(3,12)',
  ])
  const tools = capabilities()
  console.log('基础环境通过 · Node ' + process.version + ' · Python 3.12 · FFmpeg / FFprobe')
  if (mode === 'doctor')
    console.log(
      '可用磁盘 ' +
        ((statfsSync('.').bavail * statfsSync('.').bsize) / 1024 ** 3).toFixed(1) +
        ' GiB',
    )
  if (['doctor', 'full', 'douyin'].includes(mode)) {
    const driver = await import('playwright-core').catch(() => null)
    if (!driver?.chromium) throw Error('浏览器组件不完整，请运行 npm run setup')
    console.log('抖音上传助手 · 共享浏览器组件正常，另需 Chrome 或 Edge')
  }
  const checks = {
    captions: 'import cv2, flask, numpy, PIL',
    recognition: 'import jieba, opencc, faster_whisper',
    enhancement: 'import torch',
  }
  const labels = {
    captions: '视频与字幕',
    recognition: '语音识别',
    enhancement: '固定机位增强',
  }
  for (const key of Object.keys(packages)) {
    const command = key === 'recognition' ? 'speech' : key
    if (!tools[key]) {
      if (mode === key || mode === 'full' || (key === 'recognition' && mode === 'speech'))
        throw Error('组件安装不完整，请重试')
      console.log(labels[key] + ' · 可选，npm run setup:' + command)
    } else if (
      mode === 'doctor' ||
      mode === 'full' ||
      mode === key ||
      (mode === 'speech' && key === 'recognition')
    ) {
      run(python, ['-IB', '-c', checks[key]])
      console.log(labels[key] + ' · 依赖正常')
    }
  }
  if (tools.captions && ['doctor', 'captions', 'full'].includes(mode)) {
    run(python, [
      '-B',
      '-c',
      `from modules.editor.moli_hud import HUD,font_source
cue={"text":"字幕检查","start":0,"end":1,"keys":[]}
hud=HUD([cue]);hud.layout(0)
assert hud.slide(cue,0).getbbox()
print("字体渲染正常 ·",font_source()[0])`,
    ])
  }
  if (mode === 'doctor')
    console.log('语音模型位置 · ' + speechDir + '\n增强模型位置 · ' + enhancementPath)
  const verified =
    existsSync(enhancementPath) &&
    createHash('sha256').update(readFileSync(enhancementPath)).digest('hex') ===
      manifest.enhancement.sha256
  console.log(
    'Whisper small · ' + (tools.model ? '已缓存' : '可选，运行 npm run model:speech 下载'),
  )
  console.log('品牌增强 · ' + (verified ? '权重校验通过' : '可选，未提供已校验的专用权重'))
  if (finish) finish()
}
if (import.meta.main)
  ready(process.argv[2] || 'setup').catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
