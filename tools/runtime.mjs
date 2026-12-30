import { statSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
export const root = fileURLToPath(new URL('../', import.meta.url))
export const windows = process.platform === 'win32'
export const python = join(root, '.venv', windows ? 'Scripts/python.exe' : 'bin/python')
const packages = join(root, '.venv', windows ? 'Lib/site-packages' : 'lib/python3.12/site-packages')
export const manifest = JSON.parse(readFileSync(join(root, 'models/manifest.json'), 'utf8'))
export const distillModel = join(root, 'models', manifest.distill.filename)
export const distillTool = join(
  root,
  '.tools',
  'llama-' + manifest.distill.runtime,
  'llama-completion',
)
export const speechDir = join(
  process.env.HF_HUB_CACHE ||
    join(process.env.HF_HOME || join(homedir(), '.cache', 'huggingface'), 'hub'),
  'models--' + manifest.speech.repository.replaceAll('/', '--'),
  'snapshots',
  manifest.speech.revision,
)
export const enhancementPath = join(
  process.env.SOCIAL_MEDIA_MODELS || join(root, 'models'),
  manifest.enhancement.filename,
)

export function runtimeEnv() {
  const env = {
    PATH: process.env.PATH,
    HOME: homedir(),
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUTF8: '1',
    HF_HUB_OFFLINE: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
  }
  for (const name of [
    'HF_HOME',
    'HF_HUB_CACHE',
    'SOCIAL_MEDIA_FONT',
    'SOCIAL_MEDIA_MODELS',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USERPROFILE',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}
export function capabilities(dir) {
  const has = (...names) => names.every((name) => existsSync(join(packages, name)))
  return {
    distill:
      existsSync(distillTool) &&
      statSync(distillModel, { throwIfNoEntry: false })?.size === manifest.distill.size,
    captions: has('cv2', 'numpy', 'flask', 'PIL'),
    recognition: has('faster_whisper', 'opencc', 'jieba', 'ctranslate2'),
    enhancement: has('torch'),
    douyin: existsSync(join(root, 'node_modules/playwright-core/index.mjs')),
    model: ['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'].every((f) =>
      existsSync(join(speechDir, f)),
    ),
    weights: existsSync(enhancementPath),
    plate: !!dir && existsSync(join(dir, 'brand', 'AI.png')),
  }
}
