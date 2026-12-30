import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp, Check, ChevronDown, Download, Film, History, Paperclip, PencilLine, Plus, RotateCcw,
  Settings2, Sparkles, Square, UserRound, X,
} from 'lucide-react'
import { api, scope, uploadAsset } from './scope'
import { useLoad, useTask } from './task'
import {
  Action, Alert, deferred, Field, Fold, Hint, IconButton, Link, Modal, NewTopicButton,
  Pair, Select, useApp, versions,
} from './ui'
import { findId, projectVersions } from './versions.mjs'
import { ratios } from '../../modules/topics/preferences.mjs'
import { RuntimeTools } from './runtime'
import { ModelSettings } from './model-settings'
import { readPlanSteps } from '../../modules/topics/infinite-canvas.mjs'
import { loopLimits, modelLabel } from '../../modules/topics/models.mjs'
import './agent.css?lazy'

const Douyin = deferred(() => import('./douyin'), 'Douyin')
const Publication = deferred(() => import('./publish'), 'Edit')
const phases = { writing: '正在写稿', cutting: '正在剪辑素材', exporting: '正在合成字幕' }
const planner = (s) => s.plannerModel?.follow ? s.agentModel : s.plannerModel
const hasModel = (s, model = s.agentModel) => model?.provider && model.provider !== 'local'
  ? !model.requiresKey || model.hasKey : s.runtime.distill
const canPlan = (s) => !!s.plannerModel && hasModel(s, planner(s))
const preferred = (s) => canPlan(s) ? 'auto' : hasModel(s) ? 'write' : 'script'
const seconds = (frames) => +(frames / 30).toFixed(2)
const covers = (asset) => asset.url && asset.usage !== 'overlay' &&
  (asset.type === 'image' || (asset.type === 'video' && (!asset.format || asset.format.toLowerCase() === 'mp4')))
const brief = (s, id) => s.agentRuns.find((r) => r.episode === id)?.title || findId(s.episodes, id)?.title || '未命名作品'

function HistoryList({ close }) {
  const { s } = useApp()
  const runs = s.agentRuns.map((item) => item.episode)
  const ids = [...new Set([...runs, ...s.episodes.map((e) => e.id)])]
  return (
    <Modal title="最近作品" close={close}>
      <Link soft href="#agent/new" onClick={close}><Plus />新对话</Link>
      {!ids.length && <Hint>第一份脚本和对话会保存在这个账号里。</Hint>}
      {ids.map((id) => (
        <div className="linked-row" key={id}>
          <Link text href={'#agent/' + id} onClick={close}>{brief(s, id)}</Link>
        </div>
      ))}
    </Modal>
  )
}

function Library({ assets, selected, change, close }) {
  const [ids, set] = useState(selected)
  return (
    <Modal title="按顺序选择本账号素材" close={close}>
      {assets.length ? assets.map((a) => (
        <label className="agent-file" key={a.id}>
          <input type="checkbox" checked={ids.includes(a.id)}
            onChange={(e) => set(e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id))} />
          <span>{a.title}</span>
          {ids.includes(a.id) && <b>第 {ids.indexOf(a.id) + 1} 段</b>}
        </label>
      )) : <Hint>还没有可用图片或 MP4，请直接把素材拖到输入框。</Hint>}
      <footer>
        <Action onClick={close}>返回</Action>
        <Action primary onClick={() => { change(ids); close() }}>选好 {ids.length} 份</Action>
      </footer>
    </Modal>
  )
}

function Transcript({ board, video, focus, select, change, locked }) {
  const [editing, edit] = useState(null)
  let end = 0
  return (
    <div className="agent-transcript">
      {board.shots.map((shot, index) => {
        const start = end
        end += shot.frames
        const active = focus === index
        return (
          <div className="agent-cue" key={index} data-active={active}>
            <Action link aria-label={'定位第 ' + (index + 1) + ' 镜'} onClick={() => {
              if (video.current) {
                video.current.currentTime = seconds(start)
                video.current.pause()
              }
              select(index)
            }}>{seconds(start)}–{seconds(end)} 秒</Action>
            <div>
              <Action link aria-pressed={active} onClick={() => select(active ? null : index)}>
                {shot.line || '空镜头'}
              </Action>
              {(active || !shot.asset) && shot.visual && shot.visual !== shot.line && <Hint>画面 · {shot.visual}</Hint>}
            </div>
            <IconButton label={'手改第 ' + (index + 1) + ' 句'} disabled={locked}
              onClick={() => edit({ index, value: shot.line })}><PencilLine /></IconButton>
          </div>
        )
      })}
      {editing && (
        <Modal title={'修改第 ' + (editing.index + 1) + ' 句'} close={() => edit(null)}>
          <Field label="上屏字幕" value={editing.value} maxLength={24}
            onValue={(value) => edit({ ...editing, value })} />
          <Hint>保留原声和其他镜头。有素材时会重新导出，修改后需重新定稿。</Hint>
          <footer>
            <Action onClick={() => edit(null)}>取消</Action>
            <Action primary disabled={locked || !editing.value.trim()} onClick={() => {
              change({ mode: 'line', prompt: editing.value, focus: editing.index })
              edit(null)
            }}>保存这句</Action>
          </footer>
        </Modal>
      )}
    </div>
  )
}

function Delivery({ v, copy, revision, locked, open, save, redo }) {
  const { s, run, busy } = useApp()
  const post = s.publications.find((p) => p.version === v.key)
  const approved = v.result === '通过'
  const close = () => save(null)
  return (
    <div className="agent-delivery">
      <div className="agent-actions">
        <a className="textlink" href={v.url} download={copy.title + '.mp4'}><Download /> MP4</a>
        {v.srt && <a className="textlink" href={v.srt} download={copy.title + '.srt'}>SRT</a>}
        <Link text href={'#review/' + v.key}>审片笔记</Link>
        {approved ? (
          <>
            <Action soft onClick={() => save('receipt')} disabled={locked}>
              {post ? '修改发布记录' : '登记发布去向'}
            </Action>
            {post?.phase === '已发布'
              ? <Link primary href="#publish">查看发布与复盘</Link>
              : <Action primary disabled={locked} onClick={() => save('douyin')}>发布到抖音</Action>}
          </>
        ) : <>
          <Action icon={RotateCcw} disabled={locked} onClick={redo}>重做</Action>
          <Action primary icon={Check} disabled={busy || locked} onClick={() => run({
            type: 'review', episode: v.episode.id, version: v.key, boardRevision: revision, result: '通过',
          }, '已定稿，本次没有上传或发布')}>确认定稿</Action>
        </>}
      </div>
      {approved && (
        <>
          <p>{post ? post.platform + ' · ' + post.phase : '已定稿，尚未登记。上传需单独授权，最终由你在平台提交。'}</p>
          <p className="agent-copy">{copy.title}{copy.description && ' · ' + copy.description}</p>
          {open === 'douyin' && <Douyin v={v} suggestion={copy} close={close} />}
          {open === 'receipt' && <Publication v={v} post={post} close={close}
            copy={[copy.title, copy.description].filter(Boolean).join('\n')} />}
        </>
      )}
    </div>
  )
}

const statusLabels = { completed: '完成', waiting: '等你确认', generating: '进行中', pending: '待执行', failed: '失败', cancelled: '已停止' }
function Plan({ flow }) {
  const steps = readPlanSteps(flow)
  if (!steps.length) return null
  const done = steps.filter((s) => s.status === 'completed').length
  const now = flow.steps.find((s) => ['waiting', 'generating', 'failed', 'cancelled'].includes(s.status))
  return (
    <Fold title={'创作计划 · ' + done + '/' + steps.length + (flow.current ? ' · ' + flow.current :
      now ? ' · ' + now.title + ' ' + statusLabels[now.status] : '')}>
      {flow.goal && <p>{flow.goal}</p>}
      <ol>{steps.map(({ title }, i) => {
        const { status, receipt, tool } = flow.steps[i]
        const detailed = flow.trace?.length && ['inspect', 'write', 'revise', 'arrange'].includes(tool)
        return <li key={tool}>{title} · {statusLabels[status]}{!detailed && receipt && ' · ' + receipt}</li>
      })}</ol>
      {!!flow.trace?.length && <>
        <strong>执行记录{flow.round ? ' · ' + flow.round + ' 轮决策' : ''}</strong>
        <ol>{flow.trace.map((event, index) =>
          <li key={index}>{event.title} · {!event.ok && '未通过 · '}{event.summary}</li>)}</ol>
      </>}
    </Fold>
  )
}

function Compose({ gate, topic, board, last, focus, setFocus, selected, change, locked, send, show, message, setMessage, original }) {
  const { s, refresh } = useApp()
  const input = useRef()
  const files = useRef()
  const [mode, setMode] = useState(original ? 'script' : preferred(s))
  const [options, expand] = useState(false)
  const [ratio, frame] = useState(null)
  const [only, pause] = useState(false)
  const [seconds, duration] = useState('')
  const task = useTask()
  const empty = !last && !board?.shots.length
  const hasBoard = !!board?.shots.length
  const disabled = locked || task.busy
  const modes = [
    ...(canPlan(s) ? [['auto', 'Agent 自主规划']] : []),
    ...(hasModel(s) ? [['write', '直接写稿'], ['talk', '只聊选题']] : []),
    ['script', '按原稿剪辑'],
    ...(hasBoard ? [['cut', '按分镜剪辑'], ['title', '改发布标题']] : []),
  ]
  useEffect(() => {
    if (focus != null) {
      setMode(hasModel(s) ? 'write' : 'script')
      input.current?.focus({ preventScroll: true })
    }
  }, [focus])
  useEffect(() => {
    setMode(original ? 'script' : preferred(s))
  }, [preferred(s), original])
  useEffect(() => {
    if (last?.id) {
      expand(false)
      duration('')
      frame(null)
      pause(false)
      setMode(preferred(s))
    }
  }, [last?.id])
  async function add(items) {
    if (disabled || !items.length) return
    await task.run(async (signal) => {
      const values = [...selected]
      try {
        for (const file of items) {
          if (signal.aborted) return
          if (!/\.(mp4|png|jpe?g|webp)$/i.test(file.name)) throw Error('剪辑请添加 MP4、PNG、JPG 或 WebP。')
          const saved = await uploadAsset(file)
          if (!values.includes(saved.id)) values.push(saved.id)
        }
      } finally {
        if (!signal.aborted) {
          change(values)
          await refresh()
        }
      }
    })
  }
  const submit = () => {
    if (disabled) return
    const text = message.trim()
    const cut = mode === 'cut' || (hasBoard && selected.length && !text)
    if (cut && !selected.length && board.shots.some((shot) => !shot.asset)) return show('library')
    const kind = cut ? 'cut' : mode === 'script' && focus != null ? 'line' : mode
    const prompt = cut ? '按分镜剪辑' : text || (['write', 'auto'].includes(kind) && selected.length ? '按所选素材顺序写稿并剪辑。' : '')
    if (!prompt) {
      task.fail(kind === 'script' ? '请先输入脚本，每行一句。' : '请告诉我这次想做什么。')
      return input.current?.focus()
    }
    task.fail('')
    send({
      mode: kind, prompt, assets: selected,
      ratio: ratio || board?.ratio || s.options.ratio,
      scriptOnly: !cut && only, seconds: seconds ? Number(seconds) : null,
      focus: ['write', 'line'].includes(kind) ? focus : null,
    })
  }
  return (
    <div className="agent-compose" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault()
      add([...e.dataTransfer.files])
    }}>
      {focus != null && <Action soft onClick={() => setFocus(null)}>只改第 {focus + 1} 镜<X /></Action>}
      {selected.length > 0 && <div className="agent-chips">
        {selected.map((id, i) =>
          <Action soft key={id} onClick={() => change(selected.filter((key) => key !== id))} disabled={disabled}>
            {i + 1} · {findId(s.assets, id)?.title || '素材'}<X />
          </Action>)}
      </div>}
      <div className="agent-box">
        <input type="file" hidden multiple ref={files} accept=".mp4,.png,.jpg,.jpeg,.webp" onChange={(e) => {
          add([...e.target.files])
          e.target.value = ''
        }} />
        <IconButton label="添加本机素材" disabled={disabled} onClick={() => files.current.click()}><Paperclip /></IconButton>
        <textarea rows={empty ? 3 : 1} ref={input} value={message} aria-label="创作指令或脚本" disabled={disabled || mode === 'cut'}
          placeholder={mode === 'script' ? (focus != null ? '输入这一句的新字幕…' : '粘贴脚本全文，每句对应一镜…') : mode === 'cut' ? '按现有分镜和所选素材剪辑' :
            mode === 'title' ? '输入新的发布标题…' : mode === 'talk' ? '和我聊聊你的账号、观众或选题…' :
              focus != null ? '希望这一句怎么改？' : empty ? '说说你想做的视频，或者把素材拖到这里…' : '继续和 Agent 说…'}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (mode !== 'script' || e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              submit()
            }
          }} />
        <IconButton label="创作设置" aria-expanded={options} onClick={() => expand(!options)}><Settings2 /></IconButton>
        <IconButton className="primary" label="发送" disabled={disabled} onClick={submit}><ArrowUp /></IconButton>
      </div>
      <div className="agent-quick">
        <Select aria-label="创作方式" value={mode} options={modes} disabled={disabled}
          onValue={(v) => { setMode(v); if (v !== 'write') setFocus(null) }} />
        <Action link disabled={disabled} onClick={() => show('library')}>从素材库选</Action>
        {gate !== 'draft' && hasBoard && !message && (selected.length || !last?.version) ? <Action link disabled={disabled} onClick={() => {
          if (!selected.length && board.shots.some((shot) => !shot.asset)) return show('library')
          send({ mode: 'cut', prompt: '按分镜剪辑', assets: selected, ratio: ratio || board.ratio, seconds: seconds ? +seconds : null })
        }}>
          按分镜剪辑
        </Action> : null}
        <small>{task.busy ? '正在导入…' : mode === 'auto' ? '审稿后剪辑' : mode === 'talk' ? '只讨论，不改稿' : only && mode !== 'cut' ? '写完先停' :
          mode === 'write' && s.agentModel?.provider !== 'local' ? '发送前确认' : '本机处理'}</small>
        {s.agentModel && <ModelSettings agent ai={s.agentModel} change={() => refresh()} disabled={disabled} />}
      </div>
      {options && <div className="agent-options">
        <Pair>
          <Field label="输出画幅" options={ratios} value={ratio || board?.ratio || s.options.ratio} onValue={frame} />
          <Field label="目标秒数" placeholder="自动分配" type="number" min="0.2" step="0.1" max="300" value={seconds} onValue={duration} />
        </Pair>
        {mode !== 'auto' && <label><input type="checkbox" checked={only} onChange={(e) => pause(e.target.checked)} /> 先给我看稿，暂不剪辑</label>}
        <Hint>按附件顺序分配镜头。本地模型读取文字和文件名，API 读取文字、素材数量和时长。保留素材原声，不生成配音。视频太短时按实际时长剪辑。</Hint>
      </div>}
      <Alert>{task.error}</Alert>
      {!hasModel(s) && (s.agentModel?.requiresKey
        ? <Hint>服务重启后需在模型设置里补填密钥。当前可直接按原稿剪辑。</Hint>
        : <Fold title="启用本地 Agent 写稿"><RuntimeTools part="distill" /></Fold>)}
      {!s.runtime.captions && <RuntimeTools part="captions" />}
      {empty && !topic && (
        <div className="agent-starters">
          {(canPlan(s) || hasModel(s)) && <Action soft onClick={() => {
            setMode(canPlan(s) ? 'auto' : 'talk')
            setMessage('结合我的账号方向，给我三个今天能拍的选题，告诉我最推荐哪一个。')
            input.current.focus()
          }}>帮我找选题</Action>}
          <Action soft onClick={() => { setMode('script'); input.current.focus() }}>我有完整脚本</Action>
          <Action link onClick={() => show('topics')}>已有选题<ChevronDown /></Action>
        </div>
      )}
    </div>
  )
}

export function Agent({ episode, topic, theme, manage }) {
  const { s, refresh, busy } = useApp()
  const [data, receive] = useState(null)
  const [generation, reload] = useState(0)
  const [focus, setFocus] = useState(null)
  const [original, setOriginal] = useState('')
  const [dialog, show] = useState(null)
  const base = findId(s.topics, topic)
  const [selected, change] = useState(() => {
    const asset = findId(s.assets, base?.asset)
    return asset && covers(asset) ? [asset.id] : []
  })
  const draftKey = 'studio:agent:' + scope + ':' + (episode || topic || 'new')
  const [message, setMessage] = useState(() => {
    try { return sessionStorage.getItem(draftKey) || '' } catch { return '' }
  })
  useEffect(() => {
    try {
      if (message) sessionStorage.setItem(draftKey, message)
      else sessionStorage.removeItem(draftKey)
    } catch {}
  }, [message, draftKey])
  const [progress, setProgress] = useState(null)
  const [pending, setPending] = useState(false)
  const [connectionError, trouble] = useState('')
  const task = useTask()
  const video = useRef()
  const editor = useRef()
  const board = data?.board
  const turns = data?.turns || []
  const last = turns.at(-1)
  const active = !!phases[last?.phase]
  const locked = busy || task.busy || active || pending
  const history = s.agentRuns
  const latestCopy = [...turns].reverse().find((t) => t.title) || { title: brief(s, episode) }
  const outputs = board?.outputs.filter((item) => item.revision === board.revision && item.kind === 'local') || []
  const versionsHere = projectVersions(versions(s)).get(episode) || []
  const current = versionsHere.find((v) => outputs.some((out) => out.target === v.draft))
  const copy = current && current.result === '通过' && data?.packet?.version === current.key ? data.packet : latestCopy
  const flow = progress?.flow || data?.flow
  const gate = flow?.gate
  const caption = current?.draft && outputs.find((out) => out.target === current.draft)
  const intro = !episode && !topic
  const lines = board?.shots || []
  const length = seconds(lines.reduce((n, item) => n + item.frames, 0))
  const candidates = s.topics.filter((t) => t.status === '候选')

  useLoad([episode, generation, current?.result], episode && ((signal) => api('agent/' + episode, null, signal)), (next) => {
    trouble('')
    receive(next)
    setPending(false)
    setProgress(null)
    if (next.mode === 'talk' && next.selected.length) change(next.selected)
    if (!phases[next.turns.at(-1)?.phase]) refresh()
  }, trouble)
  useLoad([topic, generation], topic && ((signal) => api('agent/topic/' + topic, null, signal)), (t) => {
    trouble('')
    if (t.original) {
      setOriginal(t.original)
      setMessage((v) => v || t.original)
    }
    else setMessage((v) => v || (hasModel(s) ? '围绕「' + base?.title + '」写一条短视频。' : base?.hook || ''))
  }, trouble)
  useLoad([last?.id, last?.phase, generation], active && ((signal) => api('agent/status/' + last.id, null, signal)),
    (value) => {
      if (value.phase !== last.phase) reload((n) => n + 1)
      else {
        setProgress(value)
        return 650
      }
    }, trouble, undefined, 350)

  const openThread = (item) => {
    if (!item) return
    try { sessionStorage.removeItem(draftKey) } catch {}
    setMessage('')
    setFocus(null)
    change([])
    if (episode !== item.episode) {
      location.hash = 'agent/' + item.episode
      refresh()
    } else {
      setPending(true)
      reload((n) => n + 1)
    }
  }
  async function send(input) {
    if (locked) return
    let next = input
    const title = input.prompt?.match(/^(?:把)?(?:发布)?标题(?:改成|换成|改为)\s*(.+)$/)
    const line = input.prompt?.match(/^(?:把)?(开头|第一句|首句|第\s*(\d+)\s*[句镜])(?:改成|改为|换成)\s*(.+)$/)
    if (input.mode === 'write' && /(?:推荐|想|找|列|给|出).{0,10}选题|先讨论|先聊/.test(input.prompt) && !/写稿|写脚本|剪成/.test(input.prompt))
      next = { ...input, mode: 'talk', focus: null }
    else if (input.mode === 'write' && episode && title) next = { mode: 'title', prompt: title[1], assets: input.assets }
    else if (input.mode === 'write' && lines.length && line)
      next = { mode: 'line', focus: line[2] ? +line[2] - 1 : 0, prompt: line[3], assets: input.assets }
    else if (input.mode === 'write' && /^(?:帮我|请|直接|马上|现在|确认|可以)*(?:发布|上传|发送|定稿|发到抖音)[吧了。！!]*$/.test(input.prompt))
      return task.fail('请先播放样片，再使用确认定稿和发布按钮。对话不会替你上传或提交。')
    else if (input.mode === 'write' && /^(?:开始|直接|帮我)?(?:按分镜)?(?:剪辑|出片|生成样片)[吧。！!]*$/.test(input.prompt) && lines.length)
      next = { ...input, mode: 'cut', focus: null, scriptOnly: false }
    if (next.mode === 'write' && /先(?:只)?(?:看稿|写稿|写脚本)|不要剪|先别剪|暂不剪/.test(input.prompt)) next = { ...next, scriptOnly: true }
    if (gate === 'draft' && next.mode === 'cut') next = { decision: 'draft', parent: last.id, assets: next.assets }
    const auto = (next.retry ? data?.mode : next.mode) === 'auto'
    const writes = next.retry ? data?.retryWrites : auto || ['write', 'talk'].includes(next.mode) ||
      ['idea', 'cloud'].includes(next.decision)
    if (writes && s.agentModel) {
      const choice = auto ? planner(s) : s.agentModel
      if (!hasModel(s, choice)) return task.fail('请先在模型设置中准备好' + (auto ? '规划' : '写稿') + '模型。')
      const multiple = (auto || (next.retry && data?.retryLoop) || ['idea', 'cloud'].includes(next.decision)) &&
        canPlan(s) && hasModel(s)
      const channels = multiple ? [
        [planner(s), '规划与复核', loopLimits.planner], [s.agentModel, '写稿与修订', loopLimits.writer],
      ] : [[choice, auto ? '规划' : '创作', 1]]
      const calls = channels.filter(([c]) => c.provider !== 'local')
        .map(([c, purpose, max]) => purpose + '最多 ' + max + ' 次 · ' + modelLabel(c) + '\n' + c.endpoint)
      if (calls.length && !window.confirm('授权本段创作调用以下 API，可能按用量计费。\n' + calls.join('\n') +
        '\n将发送指令、选题、账号风格与受众、台词、最近最多四轮对话、素材数量、时长和目标秒数。' +
        (multiple ? '多轮执行还会发送本段生成的标题、台词和工具结果摘要。遇到审批或中断即结束授权。' : '') +
        '不附加文件名或媒体。\n\n确认本次调用范围？')) return
      next = { ...next, modelRevision: choice.revision, plannerRevision: s.plannerModel?.revision,
        writerRevision: s.agentModel.revision, rounds: multiple ? loopLimits : undefined, allowCloud: !!calls.length }
    }
    await task.run(async (signal) => {
      const item = await api('agent', {
        id: crypto.randomUUID(), episode, topic, revision: board?.revision ?? 0, workspaceRevision: s.revision, ...next,
      }, signal)
      if (!signal.aborted) openThread(item)
    })
  }
  function decide(decision, choice) {
    if (decision === 'draft' && !selected.length && lines.some((s) => !s.asset)) return show('library')
    send({ decision, parent: last.id, choice, assets: decision === 'draft' ? selected : [] })
  }
  const close = () => show(null)
  const title = copy.title && episode ? copy.title : base?.title || '创作 Agent'
  const wantReview = current && !active
  const tool = flow?.steps.find((s) => s.status === 'generating')
  const status = flow?.current || tool?.title || (last?.phase === 'writing' && data?.model ? modelLabel(data.model) + ' · 正在创作' : phases[last?.phase])
  const lastMessage = active ? status + (progress?.percent ? ' · ' + Math.round(progress.percent) + '%' : '…')
    : last?.phase === 'ready' && current?.result === '通过' ? '这一版已定稿。发布记录和复盘进度会保存在这条作品下。'
      : last?.reply
  const invalid = topic && base?.status !== '候选'
  return (
    <div className="agent-studio">
      <header className="agent-topbar">
        <a className="agent-brand" href="#home" aria-label="返回手动工作台">
          <img src="/brand.svg" alt="" width="30" height="30" /><strong>Social Media</strong>
        </a>
        <div className="agent-heading">
          <h1>{title}</h1>
          {!!length && <span><Film size={15} /> {length} 秒</span>}
        </div>
        <div className="agent-tools">
          {!intro && <a href="#agent" className="icon" aria-label="新对话" title="新对话"><Plus size={18} /></a>}
          <IconButton label="最近作品" onClick={() => show('history')}><History /></IconButton>
          {theme}
          <Action link aria-label="切换或管理账号" onClick={manage} title={s.account.name}>
            <UserRound /><span>{s.account.name}</span>
          </Action>
        </div>
      </header>
      <main className={'agent-paper' + (intro ? ' agent-intro' : '')}>
        {intro && (
          <div className="agent-welcome">
            <Sparkles aria-hidden="true" />
            <h2>{history.length ? '今天想拍什么？' : '制作第一条视频'}</h2>
            <p>{canPlan(s) ? '说说想拍什么。我会列出计划、写好分镜，等你审稿后再剪。' :
              hasModel(s) ? '告诉我选题，我来写脚本。附上图片或视频，就能一起剪出样片。' :
              '粘贴脚本，加上图片或视频就能剪出样片。设置写作模型后也可以直接聊选题。'}</p>
          </div>
        )}
        {invalid && <p role="alert">这条选题已立项或已移动。<Link text href="#topics">回选题池</Link></p>}
        {connectionError && <div role="alert">{connectionError} <Action onClick={() => reload((n) => n + 1)}>重新载入</Action></div>}
        {!data && episode && !connectionError && <p role="status">正在打开作品…</p>}
        {turns.length > 1 && <Fold title={'前面的对话 · ' + (turns.length - 1)}>
          {turns.slice(0, -1).map((t) => <div key={t.id} className="agent-past">
            <p className="agent-query">{t.prompt}</p>
            <p>{t.reply}</p>
          </div>)}
        </Fold>}
        {last && (
          <>
            {last.prompt.length > 220
              ? <Fold title={'查看完整输入 · ' + last.prompt.length + ' 字'}><p className="agent-query">{last.prompt}</p></Fold>
              : <p className="agent-query">{last.prompt}</p>}
            <div className="agent-reply" role="status">
              <Sparkles aria-hidden="true" />
              <p>{lastMessage}</p>
              {active && last.phase !== 'exporting' && <Action link disabled={task.busy} icon={Square}
                onClick={() => task.run(() => api('agent', { mode: 'cancel', id: last.id }))}>停止</Action>}
              {data.retryable && <Action soft icon={RotateCcw} onClick={() => send({ retry: last.id })} disabled={locked}>继续任务</Action>}
            </div>
          </>
        )}
        {(active || gate === 'draft') && (flow?.durationNote || flow?.adjustment || flow?.warning) &&
          <Hint>{[flow.durationNote, flow.adjustment, flow.warning].filter(Boolean).join(' ')}</Hint>}
        {flow && <Plan flow={flow} />}
        {episode && data && !last && !board.revision && <p className="agent-reply">已经带入选题，直接告诉我想怎么拍。</p>}
        {wantReview && (
          <video ref={video} key={current.key} className="agent-movie" controls playsInline preload="metadata"
            src={current.url} aria-label="本地成片" onError={() => task.fail('无法播放这个版本，请重新载入或检查文件。')} />
        )}
        {board && !!lines.length &&
          <Transcript board={board} video={video} focus={focus} select={setFocus} change={send} locked={locked} />}
        {board && !lines.length && (board.script || board.original) &&
          <p className="agent-original">{board.script || board.original}</p>}
        {wantReview && <Delivery v={current} copy={copy} revision={board.revision} locked={locked} open={dialog} save={show}
          redo={() => {
            setFocus(null)
            setMessage(hasModel(s) ? '重做一版，保持原有镜头顺序，' : board.script)
            editor.current?.querySelector('textarea')?.focus()
          }} />}
        {['idea', 'draft', 'cloud'].includes(gate) && !active &&
          <div className="agent-starters">
            {gate === 'idea' && data.ideas.map((idea, i) => <Action soft key={i} title={idea} disabled={locked}
              onClick={() => decide('idea', i)}>选第 {i + 1} 条</Action>)}
            {gate === 'draft' && <Action primary disabled={locked} onClick={() => decide('draft')}>
              {!selected.length && lines.some((s) => !s.asset) ? '先补素材' : '通过脚本，继续剪辑'}
            </Action>}
            {gate === 'cloud' && <Action primary disabled={locked} onClick={() => decide('cloud')}>确认模型，继续写稿</Action>}
            <Action link disabled={locked} onClick={() => decide('reject')}>退回修改</Action>
          </div>}
        {!gate && !!data?.ideas.length && !active && !lines.length && <div className="agent-starters">
          {data.ideas.map((idea, i) => <Action soft key={i} title={idea} onClick={() => {
            setMessage('选第 ' + (i + 1) + ' 个方向，写一条 15 秒的脚本。')
            editor.current?.querySelector('textarea')?.focus()
          }}>选第 {i + 1} 条</Action>)}
          <Hint>也可以直接告诉我你想选哪条、拍多长。</Hint>
        </div>}
        {episode && data && !active && !wantReview && (
          <div className="agent-links">
            {board.original && !lines.length && <Action link onClick={() => {
              setOriginal(board.original)
              setMessage(board.original)
            }}>使用原稿</Action>}
            <Link text href={'#projects/' + episode + '/board'}>精编分镜</Link>
          </div>
        )}
        <div ref={editor} className="agent-inbox">
          <Alert>{task.error}</Alert>
          {!invalid && (!episode || data) && <Compose {...{
            gate, topic, board, last, focus, setFocus, selected, change, locked, send, show, message, setMessage, original,
          }} />}
        </div>
        {wantReview && <div className="agent-links">
          <Link text href={'#projects/' + episode + '/board'}>精编分镜</Link>
          {caption && <Link text href={'#captions/' + episode + '/' + caption.target}>精校字幕</Link>}
        </div>}
        {intro && (
          <>
            {history.slice(0, 3).map((r) => <div className="agent-resume" key={r.episode}>
              <a href={'#agent/' + r.episode}>{brief(s, r.episode)}</a>
              <span>{phases[r.phase] || (r.phase === 'ready' ? '查看样片' : '继续对话')}</span>
            </div>)}
            <div className="agent-links"><NewTopicButton primary={false} agent /><Link text href="#home">手动工作台</Link></div>
          </>
        )}
      </main>
      {dialog === 'topics' && <Modal title="从选题开始" close={close}>
        {candidates.map((item) => <div className="linked-row" key={item.id}>
          <Link text href={'#agent/topic/' + item.id}>{item.title}</Link>
        </div>)}
        {!candidates.length && <Hint>还没有候选选题。在对话框输入一句话，就能开始创作。</Hint>}
      </Modal>}
      {dialog === 'history' && <HistoryList close={close} />}
      {dialog === 'library' && <Library assets={s.assets.filter(covers)} selected={selected} change={change} close={close} />}
    </div>
  )
}
