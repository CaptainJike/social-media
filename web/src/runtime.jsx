import React, { useState } from 'react'
import { Download, CheckCircle2 } from 'lucide-react'
import { scope } from './scope'
import { useApp } from './ui'

const labels = {
  captions: ['视频与字幕', '本地缩放、字幕编辑与导出 · 约 124 MB'],
  recognition: ['语音识别', '本地识别和校词 · 约 202 MB，需另备模型'],
  enhancement: ['固定机位增强', 'Torch 约 585 MB，另需字幕工具、自备权重和母图'],
  douyin: ['抖音上传助手', '用独立浏览器核对账号并填写作品，需本机 Chrome 或 Edge'],
  distill: ['蒸馏模型', 'Qwen3 4B · 联网下载约 2.52 GB，之后离线分析'],
  speech: ['Whisper small', '联网下载约 460 MB，同时准备语音识别组件'],
}
export function RuntimeTools({ parts = Object.keys(labels), compact = false }) {
  const { s, refresh, notify } = useApp()
  const [active, set] = useState('')
  const [error, fail] = useState('')
  async function install(part) {
    set(part)
    fail('')
    try {
      const r = await fetch(scope + '/api/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ part }),
      })
      const body = await r.json()
      if (!r.ok) throw Error(body.error)
      await refresh()
      notify('已准备好' + labels[part][0])
    } catch (e) {
      fail(e.message)
    } finally {
      set('')
    }
  }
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
            <button
              type="button"
              className={ready ? 'link' : 'soft'}
              disabled={!!active}
              onClick={() => install(k)}
            >
              {ready ? <CheckCircle2 size={15} /> : <Download size={15} />}
              {active === k
                ? '准备中…'
                : ready
                  ? '已安装 · 检查'
                  : k === 'speech'
                    ? '下载模型'
                    : '安装' + label}
            </button>
          </div>
        )
      })}
      <small>依赖大小按本机分步安装的磁盘占用估算。按需联网，工具与模型共用，不上传素材。</small>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
