import { useTask } from './task'
import { formValues, Action, External, deferred, useApp, Modal, Field } from './ui'
import { request } from './scope'
import React, { useState } from 'react'
import { Rss, ExternalLink } from 'lucide-react'
const TemplatePicker = deferred(() => import('./distill'), 'TemplatePicker')
export function Editor({ topic: t = {}, close }) {
  const { run, s, busy } = useApp()
  const [draft, setDraft] = useState({ ...t, audience: t.audience ?? s.profile.audience })
  const bind = (name) => ({
    value: draft[name] ?? '',
    onValue: (value) => setDraft({ ...draft, [name]: value }),
  })
  function apply(values) {
    if (
      ['title', 'hook', 'source', 'evidence'].some((k) => draft[k]) &&
      !window.confirm('替换标题、开场、受众、出处与证据栏，并关联所选知识卡？')
    )
      return
    setDraft({ ...draft, ...values })
  }
  return (
    <Modal title={t.id ? '编辑选题' : '新建选题'} close={close}>
      <form
        onSubmit={async (ev) => {
          const createProject = ev.nativeEvent.submitter?.value === 'createProject'
          const fields = formValues(ev)
          const next = await run(
            {
              type: 'topic',
              id: t.id,
              ...fields,
              createProject,
              pendingScore: t.pendingScore,
              research: t.research,
              knowledge: draft.knowledge,
            },
            createProject ? '选题已保存，已创建制作项目' : '选题已保存',
          )
          if (next) {
            close()
            if (createProject) location.hash = 'projects/' + next.episodes[0].id
          }
        }}
      >
        {!t.id && !t.pendingScore && !t.research && <TemplatePicker apply={apply} />}
        {s.assets.length > 0 && (
          <Field
            label="引用账号素材"
            name="asset"
            options={[['', '暂不引用'], ...s.assets.map((a) => [a.id, a.title])]}
            value={t.asset}
          />
        )}
        {t.reference && <input type="hidden" name="reference" value={t.reference} />}
        <Field
          name="title"
          label="选题标题 *"
          required
          maxLength={90}
          placeholder="这期帮观众做什么决定？"
          {...bind('title')}
        />
        <div className="pair">
          <Field
            name="kind"
            label="栏目"
            options={t.id && !s.options.kinds.includes(t.kind) ? [t.kind, ...s.options.kinds] : s.options.kinds}
            value={
              t.kind ||
              (s.account.preset === 'standard' && s.options.kinds.includes('经验分享')
                ? '经验分享'
                : s.options.kinds[0])
            }
          />
          <Field
            name="budget"
            label={'预算上限（' + s.options.currency + '）'}
            type="number"
            required
            min="0"
            step="0.01"
            value={t.budget ?? s.options.budget}
          />
        </div>
        <details open={!!(t.id || t.source || t.evidence || t.hook || draft.knowledge)}>
          <summary>补充开场、受众与来源</summary>
          <Field
            name="hook"
            label="开场一句话"
            {...bind('hook')}
            placeholder="先说结果、反差或实际影响"
            maxLength={240}
          />
          <div className="pair">
            <Field name="audience" label="受影响的人" {...bind('audience')} />
            <Field name="timing" label="时效与截止日期" value={t.timing} maxLength={80} />
          </div>
          <Field
            name="source"
            label="原始出处"
            readOnly={Boolean(t.pendingScore)}
            placeholder="官方链接、第三方实测或本地资料名称"
            {...bind('source')}
            maxLength={900}
          />
          <Field
            name="evidence"
            label="可以展示的证据"
            multi
            {...bind('evidence')}
            placeholder="录屏、截图、图表或待核实的事实"
            maxLength={1500}
          />
        </details>
        <footer>
          <Action onClick={close}>取消</Action>
          <button type="submit" disabled={busy}>
            保存选题
          </button>
          <button type="submit" className="primary" value="createProject" disabled={busy}>
            保存并创建项目
          </button>
        </footer>
      </form>
    </Modal>
  )
}
export function Feed({ close }) {
  const { s, edit } = useApp()
  const [data, save] = useState(null)
  const { busy, error, run } = useTask()
  function scan() {
    return run(async (signal) => save(await request('feed', { signal, headers: { 'X-Social-Media': 'read' } })))
  }
  return (
    <Modal title="热点线索" close={close}>
      <p className="info">
        {s.options.feed
          ? '读取近 48 小时的公开 RSS，缓存 5 分钟。只向 ' +
            new URL(s.options.feed).hostname +
            ' 请求订阅文件，不发送账号素材。'
          : '已关闭订阅。可在账号设置的创作规则中填写 RSS 地址。'}
      </p>
      {error && <p className="warn">{error}</p>}
      {!data ? (
        <footer>
          <Action primary onClick={scan} disabled={busy || !s.options.feed} icon={Rss}>
            {busy ? '正在读取…' : '读取公开订阅'}
          </Action>
        </footer>
      ) : (
        <>
          <p className="helper">
            {new Date(data.at).toLocaleString('zh-CN')} 读取 · 共 {data.items.length} 条
          </p>
          {data.items.map((x) => {
            const exists = s.topics.some((t) => t.source === x.link || x.title === t.title)
            return (
              <div className="assetrow" key={x.link}>
                <div className="grow">
                  <strong>{x.title}</strong>
                  <small>
                    {new Date(x.date).toLocaleString('zh-CN')}　
                    <External href={x.link}>
                      查看线索 <ExternalLink size={13} />
                    </External>
                  </small>
                </div>
                <Action
                  soft
                  disabled={exists}
                  onClick={() => {
                    close()
                    edit({
                      title: x.title.slice(0, 90),
                      source: x.link,
                      timing: '线索日期 ' + new Date(x.date).toLocaleDateString('zh-CN'),
                      evidence: new URL(s.options.feed).hostname + ' 聚合线索，待核对原始出处和使用条件。',
                    })
                  }}
                >
                  {exists ? '已收录' : '拟选题'}
                </Action>
              </div>
            )
          })}
        </>
      )}
    </Modal>
  )
}
