import { useTask } from './task'
import { createPortal } from 'react-dom'
import React, { useState } from 'react'
import { ChevronsUpDown, Check, Plus, UserRound } from 'lucide-react'
import { formValues, Action, Alert, deferred, TabButton, useApp, Field, Modal } from './ui'
import { scope, api, accountIndex } from './scope'
import './accounts.css'

const Integrations = deferred(() => import('./settings'), 'Integrations')
const Preferences = deferred(() => import('./settings'), 'Preferences')

export function AccountPicker({ page }) {
  const { s, refresh, notify } = useApp()
  const { busy, error: issue, fail: setIssue, run } = useTask()
  const [items, setItems] = useState(null)
  const [tab, selectTab] = useState(0)
  const [create, show] = useState(false)
  async function open() {
    try {
      setItems((await accountIndex()).accounts)
      setIssue('')
      show(false)
      selectTab(0)
    } catch (e) {
      notify(e.message, true)
    }
  }
  function submit(e) {
    const body = formValues(e)
    const rename = body.displayName
    delete body.displayName
    if (!create) body.revision = s.profile.revision
    return run(async () => {
      if (create) {
        const value = await accountIndex(body)
        location.assign('/w/' + value.id + '/')
        return
      }
      await api('profile', body)
      if (rename !== s.account.name) {
        try {
          await api('rename', { name: rename })
        } catch (error) {
          await refresh()
          throw Error('资料已保存，账号改名失败。' + error.message)
        }
      }
      await refresh()
      setItems(null)
      notify('当前账号的创作设置已保存')
    })
  }
  return (
    <>
      <button className="account-picker" onClick={open} aria-label="切换或管理账号">
        <img alt="" width="23" height="23" src={scope + '/media/logo'} />
        <span>{s.account.name}</span>
        <ChevronsUpDown size={16} />
      </button>
      {items &&
        createPortal(
          <Modal title="切换或管理账号" close={() => setItems(null)}>
            <div className="account-options">
              {items.map((a) => (
                <a
                  key={a.id}
                  href={'/w/' + a.id + '/' + (page === 'home' ? '' : '#' + page)}
                  onClick={(ev) => {
                    const dirty = [
                      ...document.querySelectorAll(
                        'main form textarea,main form input:not([type=hidden]):not([type=file])',
                      ),
                    ].some((x) => x.value !== x.defaultValue)
                    if (dirty && !window.confirm('页面上有未保存的输入。切换会离开此页，是否继续？'))
                      ev.preventDefault()
                  }}
                  aria-current={a.id === s.account.id ? 'page' : undefined}
                >
                  <UserRound size={17} />
                  {a.name}
                  {a.id === s.account.id && <Check size={16} />}
                </a>
              ))}
              <Action
                soft
                onClick={() => {
                  setIssue('')
                  show(!create)
                }}
              >
                {create ? (
                  '返回账号设置'
                ) : (
                  <>
                    <Plus size={16} />
                    新建账号
                  </>
                )}
              </Action>
            </div>
            {!create && (
              <div className="tabs account-tabs">
                {['账号资料', '创作规则', '集成管理'].map((label, i) => (
                  <TabButton key={label} active={tab === i} onClick={() => selectTab(i)}>
                    {label}
                  </TabButton>
                ))}
              </div>
            )}
            {!create && (
              <>
                <div hidden={tab !== 1}>
                  <Preferences />
                </div>
                <div hidden={tab !== 2}>
                  <Integrations />
                </div>
              </>
            )}
            <form hidden={!create && tab !== 0} key={String(create)} onSubmit={submit}>
              {create ? (
                <>
                  <h3>新增我的运营账号</h3>
                  <Field label="账号名称" name="name" required maxLength={40} placeholder="例如　城市漫游" />
                  <p className="helper">可以给不同品牌或副业各建一个账号。素材、草稿、成片和费用分开保存。</p>
                </>
              ) : (
                <>
                  <h3>创作设置</h3>
                  <Field label="账号名称" name="displayName" value={s.account.name} required maxLength={40} />
                  <div className="pair">
                    <Field
                      label="运营平台"
                      name="platform"
                      maxLength={60}
                      value={s.profile.platform}
                      placeholder="例如　小红书"
                    />
                    <Field
                      label="目标受众"
                      name="audience"
                      maxLength={200}
                      value={s.profile.audience}
                      placeholder="想触达的人群"
                    />
                  </div>
                  <Field
                    label="账号风格与创作要求"
                    name="style"
                    multi
                    maxLength={500}
                    value={s.profile.style}
                    placeholder="画面、语气、栏目和创作边界"
                  />
                  <p className="helper">当前账号的设置会带入新选题和制作项目。其他账号的资料保持独立。</p>
                </>
              )}
              <Alert>{issue}</Alert>
              <footer>
                <Action onClick={() => setItems(null)}>取消</Action>
                <button disabled={busy} className="primary">
                  {create ? '创建并切换' : '保存账号设置'}
                </button>
              </footer>
            </form>
          </Modal>,
          document.body,
        )}
    </>
  )
}
