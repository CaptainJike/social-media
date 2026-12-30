import { useTask } from './task'

import { Download, CheckCircle2 } from 'lucide-react'
import { api } from './scope'
import { Action, Alert, useApp } from './ui'

const labels = {
  captions: ['视频与字幕', '本地缩放、字幕编辑与导出 · 约 124 MB'],
  recognition: ['语音识别', '本地识别和校词 · 约 202 MB，需另备模型'],
  enhancement: ['固定机位增强', 'Torch 约 585 MB，另需字幕工具、自备权重和母图'],
  douyin: ['抖音上传助手', '用独立浏览器核对账号并填写作品，需本机 Chrome 或 Edge'],
  distill: ['蒸馏模型', 'Qwen3 4B · 联网下载约 2.52 GB，之后离线分析'],
  speech: ['Whisper small', '联网下载约 460 MB，同时准备语音识别组件'],
}
export function RuntimeTools({ part, compact = !!part }) {
  const { s, refresh, notify } = useApp()
  const { busy: active, error, task } = useTask()
  function install(part) {
    return task(part, async () => {
      await api('install', { part })
      await refresh()
      notify('已准备好' + labels[part][0])
    })
  }
  const selected = part === 'speech' && s.runtime.model && compact ? 'recognition' : part
  const parts = part ? [selected] : Object.keys(labels)
  const missing = parts.filter((k) => !s.runtime[k === 'speech' ? 'model' : k])
  if (compact && !missing.length) return null
  return (
    <div className="local-tools">
      {(compact ? missing : parts).map((k) => {
        const [label, hint] = labels[k],
          ready = !missing.includes(k)
        return (
          <div key={k} className="linked-row">
            <div>
              <b>{label}</b>
              <small>{hint}</small>
            </div>
            <Action className={ready ? 'link' : 'soft'} disabled={!!active} onClick={() => install(k)}>
              {ready ? <CheckCircle2 size={15} /> : <Download size={15} />}
              {active === k
                ? '准备中…'
                : ready
                  ? '已安装 · 检查'
                  : k === 'speech'
                    ? '下载模型'
                    : '安装' + label}
            </Action>
          </div>
        )
      })}
      <small>依赖大小按本机分步安装的磁盘占用估算。按需联网，工具与模型共用，不上传素材。</small>
      <Alert>{error}</Alert>
    </div>
  )
}
