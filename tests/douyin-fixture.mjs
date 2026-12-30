import { sampleMedia } from './helpers.mjs'
import { spawn } from 'node:child_process'
import { mkdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { registry } from '../storage/accounts.mjs'
import { root, runtimeEnv } from '../tools/runtime.mjs'

export const version = 'a'.repeat(36)
export const episode = 'test-episode'
export function offline(scenario = 'ok') {
  return () =>
    spawn(process.execPath, ['tests/douyin-fixture.mjs', scenario], {
      cwd: root,
      env: runtimeEnv(),
      stdio: ['pipe', 'pipe', 'inherit'],
    })
}
export function seed(data) {
  const accounts = registry(data)
  const create = (name) =>
    accounts.create(name, (dir, db) => {
      db.prepare('INSERT INTO episodes(id,position,title,stage,created) VALUES (?,0,?,?,?)').run(
        episode,
        '同名测试成片'.repeat(8),
        '待编排',
        new Date().toISOString(),
      )
      const base = join(dir, 'renders', version)
      mkdirSync(base, { recursive: true })
      sampleMedia(join(base, 'preview.mp4'), 'color=c=navy:s=320x180:d=1:r=12')
      sampleMedia(join(base, 'cover.png'), 'color=c=blue:s=180x320', null, null)
      const second = join(dir, 'renders', 'b'.repeat(36))
      mkdirSync(second)
      copyFileSync(join(base, 'preview.mp4'), join(second, 'preview.mp4'))
      for (const render of [base, second])
        writeFileSync(
          join(render, 'render.json'),
          JSON.stringify({ type: 'captions', episode, name: '同名测试成片', created: Date.now() }),
        )
    }).id
  try {
    return [create('工作台测试甲'), create('工作台测试乙')]
  } finally {
    accounts.close()
  }
}

// Offline fixture adapted from CaptainJike/social-media-upload-douyin (MIT).
// Copyright (c) 2026 CaptainJike. See modules/publishing/douyin_upload.mjs.
if (import.meta.main) {
  const { worker, base } = await import('../modules/publishing/douyin_upload.mjs')
  const { chromium } = await import('playwright-core')
  const { equal, deepEqual } = await import('node:assert/strict')
  const scenario = process.argv[2]
  const manage = '<h1>内容管理</h1><article>扫码登录</article><input placeholder="搜索作品标题、正文">'
  let upload = `<h1>发布视频</h1>上传视频<input type=file accept="image/*">
<input id=video type=file accept=".mov, video/mp4" onchange="pick(this)"><template>
<input placeholder="填写作品标题"><div class="editor-kit-container" contenteditable="true">&#8203;</div>
<button onclick="choose.hidden=false">设置封面</button>
<button id=choose hidden onclick="coverBox.showModal()">选择封面</button>
<div hidden><span>上传封面<input type=file accept="image/*"></span></div>
<dialog id=coverBox>
  <span>设置横封面</span>
  <div><span>上传封面<input id=cover type=file accept="image/*"
    onchange="sessionStorage.cover=this.files[0].name; horizontal.disabled=false"></span></div>
  <button id=horizontal disabled onclick="finish.disabled=false">设置横封面</button>
  <button id=finish disabled onclick="coverBox.close(); picture.src='data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='">完成</button>
</dialog>
<div class="coverControl-test">竖封面3:4<img id=picture></div>
<div><span>自主声明</span><button id=declaration onclick="ai.showModal()">请选择自主声明</button></div>
<dialog id=ai>
  <b>对作品内容添加声明</b>
  <label><input id=option type=radio onchange="confirmAI.disabled=false">内容由AI生成</label>
  <span>无需添加自主声明</span>
  <button id=confirmAI disabled onclick="ai.close(); declaration.textContent='内容由AI生成'">确定</button>
</dialog>
<button>预览视频</button><video></video>
<button onclick="sessionStorage.published='yes'">暂存</button>
<button onclick="sessionStorage.published='yes'">发布</button>
<button onclick="sessionStorage.published='yes'">暂存</button>
<button onclick="sessionStorage.published='yes'">定时发布</button></template>
<script>
function pick(input) {
  sessionStorage.video = input.files[0].name;
  sessionStorage.count = Number(sessionStorage.count || 0) + 1;
  history.pushState({}, '', 'post/video');
  document.body.innerHTML = document.querySelector('template').innerHTML;
  const player = document.querySelector('video');
  Object.defineProperties(player, {readyState:{value:3}, duration:{value:7}});
  const el = document.querySelector('[contenteditable]');
  el.addEventListener('keydown', e => {
    if (e.key!==' ') return;
    e.preventDefault();
    const node=getSelection().anchorNode, hash=node.data.lastIndexOf('#');
    if (hash<0) return;
    const chip = document.createElement('span');
    chip.contentEditable='false';
    chip.dataset.mention='1';
    chip.textContent=node.data.slice(hash);
    node.data=node.data.slice(0,hash);
    const tail=document.createTextNode(String.fromCharCode(160));
    node.after(chip,tail);
    getSelection().collapse(tail,1);
  });
}
</script>`
  if (scenario === 'draft') upload += '<p>继续编辑</p>'
  if (scenario === 'failure')
    upload = upload.replace('history.pushState', "document.body.innerText='上传失败';return;history.pushState")
  async function mock(root) {
    const context = await chromium.launchPersistentContext(join(root, 'browser-test'), {
      channel: 'chrome', headless: true, serviceWorkers: 'block',
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    await context.route('**/*', route => {
      const url = route.request().url()
      const body = url === base + 'manage' ? manage : url === base + 'upload' ? upload : null
      return body ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html>' + body }) : route.abort()
    })
    return context
  }
  await worker(mock, async (page, phase) => {
    const data = await page.evaluate(() => ({ ...sessionStorage }))
    equal(data.published, undefined)
    equal(data.count, phase === 'ready' || scenario === 'failure' ? '1' : undefined)
    if (phase === 'ready' && scenario === 'agent') {
      equal(data.cover, undefined)
      deepEqual(await page.locator('[data-mention]').allInnerTexts(), [])
    } else if (phase === 'ready') {
      equal(data.cover, 'cover.png')
      equal(await page.locator('#declaration').innerText(), '内容由AI生成')
      deepEqual(await page.locator('[data-mention]').allInnerTexts(), ['#摄影', '#测试'])
    }
    await page.close()
  })
}
