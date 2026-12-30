import { fail } from '../input.mjs'
import { execFile } from 'node:child_process'
import { python, runtimeEnv } from '../../tools/runtime.mjs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
const messages = {
  MODEL: '请在集成管理安装语音识别并准备 Whisper small 模型',
  NO_AUDIO: '无法完整读取音轨，请检查文件格式、音轨或媒体是否完整',
  TOO_LONG: '音轨超过 30 分钟，请先截取所需片段',
  NO_SPEECH: '没有识别出清晰的人声，纯画面文字需另行核对',
  TIMEOUT: '本机转写超时，请尝试较短的片段',
  ASR: '本机转写不可用，请检查 FFmpeg 和工作台的 .venv 环境',
}
export async function transcribe(file, options = {}) {
  let result
  try {
    const { stdout } = await promisify(execFile)(
      python,
      ['-u', '-B', '-m', 'modules.transcription.reference_asr', file, JSON.stringify(options)],
      {
        cwd,
        timeout: 1200000,
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...runtimeEnv(),
          TOKENIZERS_PARALLELISM: 'false',
        },
      },
    )
    result = JSON.parse(stdout)
  } catch (err) {
    result = { error: err.killed ? 'TIMEOUT' : 'ASR' }
  }
  if (result.error) {
    const code = result.error
    fail(messages[code] || messages.ASR, 422, code)
  }
  return result
}
