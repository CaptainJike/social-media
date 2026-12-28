import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { manifest, root, distillTool, distillModel } from './runtime.mjs'

const { runtime, runtimeSha256, sha256, size } = manifest.distill
async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function download(url, file, expected, bytes) {
  if (existsSync(file)) {
    if ((await digest(file)) === expected) return
    throw Error('已有文件校验不符，请先移走再重试 ' + file)
  }
  const part = file + '.part'
  if (!bytes || !existsSync(part) || statSync(part).size < bytes)
    execFileSync(
      '/usr/bin/curl',
      ['-q', '-fL', '--proto', '=https', '--retry', '3', '-C', '-', '-o', part, url],
      { stdio: 'inherit' },
    )
  if ((await digest(part)) !== expected) {
    renameSync(part, part + '.invalid-' + Date.now())
    throw Error('下载校验失败，已隔离下载文件，请重新运行')
  }
  renameSync(part, file)
}

try {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw Error('目前仅支持 Apple Silicon Mac')
  console.log('校验并准备 llama.cpp 与 Qwen3 本地模型，首次下载约 2.52 GB。')
  const tools = join(root, '.tools')
  mkdirSync(tools, { recursive: true })
  const archive = join(tools, 'llama-' + runtime + '.tar.gz')
  if (!existsSync(distillTool) || existsSync(archive)) {
    await download(
      'https://github.com/ggml-org/llama.cpp/releases/download/' +
        runtime +
        '/llama-' +
        runtime +
        '-bin-macos-arm64.tar.gz',
      archive,
      runtimeSha256,
    )
    execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', tools])
    unlinkSync(archive)
  }
  execFileSync(distillTool, ['--version'], { stdio: 'ignore' })
  await download(
    'https://registry.ollama.ai/v2/library/qwen3/blobs/sha256:' + sha256,
    distillModel,
    sha256,
    size,
  )
  console.log('深度分析已就绪，可返回知识库。')
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
