import React, { useEffect, useRef, useState } from 'react'
import { Upload, ScanSearch, ExternalLink } from 'lucide-react'
import { scope } from './scope'
import { Modal, Field, useApp, versionLabel } from './ui'
import { RuntimeTools } from './runtime'
import './douyin.css'

const phases = {
  checking: '正在本机检查视频、封面和重复记录…',
  checked: '本地预检通过，文案已保存。未打开抖音。',
  opening: '正在打开本账号的独立浏览器…',
  search: '请在新窗口完成登录或验证，助手会在作品管理中搜索标题。',
  login: '请先在抖音窗口完成登录或验证，再回到这里继续。',
  confirm:
    '已搜索标题。请等待结果稳定，核对登录账号、同名作品、续编、在审及定时记录。确认后将向抖音传输视频和所选封面。',
  confirmed: '正在检查续编提示、文件和审核状态…',
  selected: '已开始选片，正在等待抖音编辑页…',
  copy: '正在填写并核对标题、简介和话题…',
  cover: '正在设置封面…',
  ai: '正在核对 AI 声明和预览…',
  ready: '抖音编辑页已就绪。请在原窗口核对上传进度、封面裁切、声明、可见范围和时间，再手动发布。',
  manage: '请在浏览器核对续编、在审、定时和已发布作品。核对后关闭该标签页。',
  closed: '作品管理窗口已关闭。',
  cancelling: '正在取消…',
  cancelled: '已取消，未选片。',
  interrupted: '助手已中断，请检查原窗口及作品管理。不会自动重传。',
}

export function Douyin({ v, close }) {
  const { s } = useApp()
  const [state, update] = useState()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [reset, askReset] = useState(false)
  const [edited, markEdited] = useState(false)
  const seq = useRef(0)
  const { draft, job, selection, occupied } = state || {}
  const { phase, active } = job || {}
  const revision = draft?.revision ?? 0
  const installed = s.runtime.douyin

  async function send(mode, fields = {}) {
    const n = ++seq.current
    if (mode !== 'status') {
      setBusy(true)
      fail('')
    }
    try {
      const r = await fetch(scope + '/api/douyin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...fields,
          episode: v.episode.id,
          version: v.key,
          mode,
          job: job?.id,
          revision,
        }),
      })
      const reply = await r.json()
      if (!r.ok) throw Error(reply.error)
      if (n !== seq.current) return
      update(reply)
      if (mode !== 'status') markEdited(false)
      if (mode === 'reset') askReset(false)
    } catch (e) {
      if (n === seq.current) fail(e.message)
    } finally {
      if (n === seq.current) setBusy(false)
    }
  }

  useEffect(() => {
    send('status')
    return () => {
      seq.current++
    }
  }, [])
  useEffect(() => {
    if (busy || error || (!active && !occupied)) return
    const timer = setTimeout(() => send('status'), 650)
    return () => clearTimeout(timer)
  }, [state, busy, error])

  const waiting = phase === 'login' || phase === 'confirm'
  const locked = busy || active || occupied
  const message =
    !active && phase === 'ready'
      ? ''
      : occupied
        ? '本账号的另一个版本正在使用助手，请先处理或关闭原窗口。'
        : job?.message || phases[phase]
  return (
    <Modal title="发布到抖音" close={close}>
      <div className="douyin">
        <p className="helper">
          {s.account.name} · {versionLabel(v)}
        </p>
        {!state && !error && <p role="status">读取本地记录…</p>}
        {state && (
          <>
            {draft && (selection || (active && phase !== 'checking' && phase !== 'manage')) ? (
              <div className="douyin-summary">
                <b>{draft.title}</b>
                <p>
                  {draft.description} {draft.tags}
                </p>
                <small>
                  {draft.cover ? '含封面' : '不传封面'} ·{' '}
                  {draft.ai ? '声明内容由 AI 生成' : '手动核对声明'}
                </small>
              </div>
            ) : (
              <CopyForm
                key={revision}
                v={v}
                draft={draft}
                disabled={locked}
                send={send}
                edit={() => {
                  markEdited(true)
                  fail('')
                }}
              />
            )}
            {message && !(edited && !locked) && (
              <p
                role="status"
                className={job?.message || phase === 'interrupted' ? 'warn' : 'info'}
              >
                {message}
              </p>
            )}
            {active && waiting && (
              <footer>
                <button disabled={busy} onClick={() => send('cancel')}>
                  取消选片
                </button>
                <button disabled={busy} className="primary" onClick={() => send(phase)}>
                  {phase === 'login' ? '已登录，继续查重' : '账号正确、无重复，确认上传'}
                </button>
              </footer>
            )}
            {active && !waiting && (
              <small>关闭本弹窗不会终止任务。操作完毕请关闭助手的浏览器标签页。</small>
            )}
            {selection && !active && (
              <div className="douyin-receipt">
                <b>
                  {selection.ready ? '曾进入预览' : '可能已上传'} ·{' '}
                  {new Date(selection.selected).toLocaleString('zh-CN')}
                </b>
                <p>
                  为避免重复，已锁定相同视频。选片记录无法证明上传或发布成功，请到作品管理核对。
                </p>
                {reset ? (
                  <>
                    <p className="warn">
                      仅在确认没有需要保留的续编、在审、定时或已发布作品后解除。所有相同视频将可再次选片。
                    </p>
                    <div className="actions">
                      <button disabled={locked} onClick={() => askReset(false)}>
                        保留记录
                      </button>
                      <button
                        disabled={locked}
                        onClick={() => send('reset', { verified: true, selection: selection.id })}
                      >
                        已核对，解除本条防重
                      </button>
                    </div>
                  </>
                ) : (
                  <button className="soft" disabled={locked} onClick={() => askReset(true)}>
                    需要重新上传？
                  </button>
                )}
              </div>
            )}
            {!installed && <RuntimeTools parts={['douyin']} compact />}
            {installed && !active && (
              <button className="soft" disabled={locked} onClick={() => send('manage')}>
                <ExternalLink size={16} /> 仅打开作品管理
              </button>
            )}
          </>
        )}
        {error && (
          <div role="alert" className="warn">
            {error}{' '}
            <button
              className="link"
              onClick={() => {
                fail('')
                send('status')
              }}
            >
              刷新状态
            </button>
          </div>
        )}
      </div>
    </Modal>
  )
}

function CopyForm({ v, draft, disabled, send, edit }) {
  const { s } = useApp()
  const images = s.assets.filter((a) => a.type === 'image' && /^(png|jpe?g)$/i.test(a.format))
  const [cover, choose] = useState(draft?.cover ?? (v.cover ? 'version' : ''))
  const preview = cover === 'version' ? v.cover : images.find((a) => a.id === cover)?.url
  const covers = [
    ['', '不上传封面'],
    ...(v.cover ? [['version', '使用此版封面']] : []),
    ...images.map((a) => [a.id, a.title]),
  ]
  function submit(ev) {
    ev.preventDefault()
    const data = new FormData(ev.currentTarget)
    send(ev.nativeEvent.submitter?.value === 'open' ? 'open' : 'check', {
      ...Object.fromEntries(data),
      ai: data.get('ai') === 'yes',
    })
  }
  return (
    <form onSubmit={submit} onChange={edit}>
      <fieldset disabled={disabled}>
        <Field
          label="作品标题"
          name="title"
          required
          maxLength={90}
          value={draft?.title ?? v.episode.title}
        />
        <Field
          label="作品简介"
          name="description"
          multi
          maxLength={2000}
          value={draft?.description}
          placeholder="可留空，话题单独填写"
        />
        <Field
          label="话题"
          name="tags"
          value={draft?.tags}
          maxLength={400}
          placeholder="空格或逗号分隔，例如 #摄影 #教程"
        />
        <div className="pair">
          <Field
            label="封面"
            name="cover"
            value={cover}
            options={covers}
            onChange={(e) => choose(e.target.value)}
          />
          <Field
            label="自主声明"
            name="ai"
            value={draft?.ai ? 'yes' : 'no'}
            options={[
              ['no', '手动核对'],
              ['yes', '内容由 AI 生成'],
            ]}
          />
        </div>
        {preview ? (
          <img className="douyin-cover" src={preview} alt="待上传封面" />
        ) : (
          <small>可从素材库选择 JPG 或 PNG 封面，也可在抖音编辑页设置。</small>
        )}
        <p className="helper">
          预检只在本机保存。查重会把标题发给抖音，确认后才上传文件。最后由你在抖音点击发布。
        </p>
        <footer>
          <button type="submit" value="check">
            <ScanSearch size={16} />
            保存并预检
          </button>
          <button type="submit" value="open" className="primary" disabled={!s.runtime.douyin}>
            <Upload size={16} />
            打开抖音查重
          </button>
        </footer>
      </fieldset>
    </form>
  )
}
