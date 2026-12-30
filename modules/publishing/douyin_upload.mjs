// Adapted from CaptainJike/social-media-upload-douyin @ 517a728 (MIT, see below).
import { createHash } from 'node:crypto'
import { openSync, fstatSync, readSync, closeSync, realpathSync, lstatSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { createInterface } from 'node:readline'

export const base = 'https://creator.douyin.com/creator-micro/content/'
const editor = 'post/video', statement = '内容由AI生成'
const titleInput = 'input[placeholder^="填写作品标题"]'
const bodyInput = 'div.editor-kit-container[contenteditable="true"]'
const clean = (s) => s.replaceAll('\u200b', '').trim().replace(/\s+/g, ' ')
const text = (root, label) => root.getByText(label, { exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: true })
class Stop extends Error {}
class Cancelled extends Error {}
function requireState(ok, reason) {
  if (!ok) throw new Stop(reason)
}
function unchanged(path) {
  requireState(realpathSync(path) === path, '文件位置已变化，请刷新审片室')
}

// Hash the same descriptor whose header was inspected. No whole video in memory.
const signatures = { '.mp4': '66747970', '.png': '89504e470d0a1a0a', '.jpg': 'ffd8ff', '.jpeg': 'ffd8ff' }
function digest(path, video = false) {
  unchanged(path)
  const ext = extname(path).toLowerCase()
  const fd = openSync(path, 'r')
  try {
    requireState(fstatSync(fd).isFile() && signatures[ext] && (ext === '.mp4') === video,
      video ? '找不到 MP4 成片或扩展名不符' : '找不到 PNG/JPG 封面或扩展名不符')
    const chunk = Buffer.allocUnsafe(1024 * 1024), hash = createHash('sha256')
    const n = readSync(fd, chunk, 0, 12, 0)
    requireState(chunk.subarray(video ? 4 : 0, n).toString('hex').startsWith(signatures[ext]),
      video ? '无法识别 MP4 文件头，请核对成片' : '封面文件头与扩展名不符')
    for (let size; (size = readSync(fd, chunk));) hash.update(chunk.subarray(0, size))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

async function guard(page, view = editor, dialog = false) {
  const url = new URL(page.url())
  requireState(url.origin + url.pathname.replace(/\/+$/, '') === base + view, '页面已跳转或需要登录，请在原窗口核对')
  const reason = await page.evaluate(allowDialog => {
    if (!navigator.onLine) return '网络离线'
    const skip = 'article,nav,li,tr,[role=row],[contenteditable=true],[class*=work-card]'
    const panels = 'dialog,[role=dialog],[aria-modal=true],[role=alertdialog]'
    const alerts = '[role=alert],[class*=toast i],[class*=captcha i],[class*=login i],[class*=modal i]'
    for (const el of document.querySelectorAll(panels + ',' + alerts + ',p,span,div')) {
        const panel = el.matches(panels)
        const message = el.matches(alerts)
        if ((!panel && !message && el.children.length) || el.closest(skip)) continue
        if (!el.getClientRects().length || getComputedStyle(el).visibility==='hidden' ||
            el.closest('[hidden],[aria-hidden=true]')) continue
        const text = el.innerText?.trim() || ''
        if (/^(安全验证|请?拖动滑块|请先登录|扫码登录|登录已失效|登录已过期|上传失败|视频上传失败|网络异常)/.test(text) ||
            ((panel || message) && /请重新登录|扫码登录|安全验证|完成验证|网络连接失败|上传失败/.test(text)))
            return '请在浏览器中检查登录、验证或上传错误'
        if (panel && !allowDialog) return '页面有未处理的弹窗'
    }
}, dialog)
  requireState(!reason, reason)
}

async function waitEditor(page, preview = false) {
  const state = await page.waitForFunction(([title,body,preview]) => {
    if (location.origin !== 'https://creator.douyin.com') return '页面跳转到站外'
    if (!navigator.onLine) return '网络离线'
    if (/\/login(?:\/|$)/.test(location.pathname)) return '请在原窗口登录'
    if (/(?:^|\n)(?:上传失败|视频上传失败|文件格式不支持|网络异常|安全验证|扫码登录)(?:$|\n|[，。！])/.test(document.body.innerText))
        return '出现上传或登录提示，请核对原页'
    if (location.pathname.replace(/\/$/, '') !== '/creator-micro/content/post/video') return false
    if (!document.querySelector(title) || !document.querySelector(body)) return false
    if (preview && ![...document.querySelectorAll('video')].some(v =>
        v.readyState >= 2 && isFinite(v.duration) && v.duration > 0)) return false
    return 'ready'
}, [titleInput, bodyInput, preview], { polling: 300, timeout: 600000 })
  const value = await state.jsonValue()
  requireState(value === 'ready', value)
}

async function selectVideo(page, a, gate) {
  const go = (view) => page.goto(base + view, { waitUntil: 'domcontentloaded' })
  const search = page.locator('input[placeholder="搜索作品标题、正文"]')
  report('search')
  await go('manage')
  try {
    await search.waitFor()
  } catch (e) {
    if (e.name !== 'TimeoutError') throw e
    await gate('login')
    await go('manage')
    await search.waitFor()
  }
  await guard(page, 'manage')
  await search.fill(a.title)
  await search.press('Enter')
  await gate('confirm')
  await guard(page, 'manage')
  requireState(await search.inputValue() === a.title, '搜索词与标题不一致，请核对作品管理')
  await go('upload')
  await page.waitForFunction(() =>
    /上次未发布的视频|继续编辑|恢复草稿|扫码登录|安全验证/.test(document.body.innerText) ||
    [...document.querySelectorAll('input[type=file]')].some(e => /video|mp4/i.test(e.accept)))
  const draft = page.getByText(/上次未发布的视频|继续编辑|恢复草稿/).filter({ visible: true })
  // A resume prompt can appear late. Recheck the original input across both gates.
  try {
    await draft.first().waitFor({ timeout: 1500 })
    throw new Stop('发现待续编视频，请先核对，未选择文件')
  } catch (e) {
    if (e.name !== 'TimeoutError') throw e
  }
  await guard(page, 'upload')
  const body = await page.locator('body').innerText()
  requireState(body.includes('发布视频') && /上传视频|点击上传|选择视频/.test(body), '未识别到视频上传页')
  const input = await page.evaluateHandle(() => {
    const choices = [...document.querySelectorAll('input[type=file]')].filter(e =>
      e.accept.split(',').some(t => ['video/mp4','video/*','.mp4'].includes(t.trim().toLowerCase())))
    return choices.length === 1 && choices[0]
  })
  requireState(input.asElement(), '视频选择框不唯一或不可用')
  async function check() {
    await guard(page, 'upload')
    requireState(!await draft.count() && await input.evaluate(e =>
      e.isConnected && !e.disabled && !e.multiple && !e.files.length), '上传页状态发生变化，未选择文件')
  }
  requireState(digest(a.video, true) === a.digest && (!a.cover || digest(a.cover) === a.image),
    '视频或封面在确认过程中已改变，未选片')
  await check()
  await gate('reserve') // Parent commits the unique receipt before selection.
  unchanged(a.video)
  await check()
  await input.asElement().setInputFiles(a.video)
}

async function fill(page, a) {
  await guard(page)
  const title = page.locator(titleInput), body = page.locator(bodyInput)
  const mentions = body.locator('[data-mention]')
  const name = basename(a.video)
  requireState(['', a.title, name, basename(name, extname(name))].includes(await title.inputValue()) &&
    !clean(await body.innerText()), '编辑页已有其他文案，未覆盖')
  await title.fill(a.title)
  requireState(await title.inputValue() === a.title, '标题回读不符，请检查长度')
  await body.click()
  if (a.description) await page.keyboard.insertText(a.description + (a.tags.length ? ' ' : ''))
  for (const [i, tag] of a.tags.entries()) {
    await guard(page)
    requireState(await body.evaluate(e => e.contains(document.activeElement)), '简介失去焦点，请人工核对话题')
    await page.keyboard.insertText(tag)
    await page.keyboard.press('Space')
    await mentions.nth(i).waitFor({ timeout: 5000 })
    requireState(clean(await mentions.nth(i).innerText()) === tag, '第 ' + (i + 1) + ' 个话题识别不符')
  }
  return async () => {
    await guard(page)
    const tags = (await mentions.allInnerTexts()).map(clean)
    requireState(await title.inputValue() === a.title && tags.length === a.tags.length &&
      tags.every((t, i) => t === a.tags[i]) && clean(await body.innerText()) === clean([a.description, ...a.tags].join(' ')),
      '标题、简介或话题回读不符，请人工核对')
  }
}

async function setCover(page, a) {
  const portrait = () => {
    const box = [...document.querySelectorAll('div[class*="coverControl-"]')]
        .find(e => /竖封面3:4/.test(e.innerText.replace(/\s/g, '')))
    const img = box?.querySelector('img')
    return img?.complete && img.naturalWidth ? img.currentSrc : ''
}
  const before = await page.evaluate(portrait)
  await text(page, '设置封面').click()
  await text(page, '选择封面').filter({ visible: true }).first().click()
  const input = await page.waitForFunction(() => {
    const inputs = [...document.querySelectorAll('input[type=file]')].filter(e => {
        const box = e.parentElement?.parentElement
        return box?.offsetWidth && box.innerText.includes('上传封面') &&
            !e.disabled && !e.files.length && !/video/i.test(e.accept)
    })
    return inputs.length === 1 && inputs[0]
})
  await guard(page, editor, true)
  requireState(digest(a.cover) === a.image, '封面已变化，请在原页核对')
  await input.asElement().setInputFiles(a.cover)
  const timeout = 30000
  await button(page, '设置横封面').click({ timeout })
  await guard(page, editor, true)
  const done = button(page, '完成')
  await done.click({ timeout })
  await done.waitFor({ state: 'hidden', timeout })
  await page.waitForFunction('old => {const src = (' + portrait + ')(); return src && src !== old}', before, { timeout })
}

async function declare(page) {
  const row = text(page, '自主声明').locator("xpath=ancestor::*[normalize-space(.)!='自主声明'][1]")
  const value = async () => (await row.innerText()).replace(/\s/g, '').replace(/^自主声明[：:]?/, '')
  const current = await value()
  if (current === statement) return
  requireState(current === '请选择自主声明', '已有其他声明或无法识别声明，请人工核对')
  await text(row, current).click()
  const box = text(page, '对作品内容添加声明').locator(
    "xpath=ancestor::*[not(self::body) and not(self::html) and .//button[normalize-space(.)='确定'] and contains(., '无需添加自主声明')][1]")
  await box.waitFor()
  await guard(page, editor, true)
  await text(box, statement).click()
  const option = box.locator('label,[role=radio]').filter({ hasText: statement })
  if (await option.count())
    await page.waitForFunction(el => el.matches('[aria-checked=true]') ||
      el.querySelector('input:checked,[aria-checked=true]'), await option.first().elementHandle())
  await guard(page, editor, true)
  await button(box, '确定').click()
  await box.waitFor({ state: 'hidden' })
  await guard(page)
  requireState(await value() === statement, '自主声明回读失败')
}

function report(phase, fields) {
  console.log(JSON.stringify({ phase, ...fields }))
}
async function openBrowser(root) {
  const { chromium } = await import('playwright-core')
  for (const channel of ['chrome', 'msedge', 'chromium']) {
    const profile = join(root, 'browser-' + channel)
    requireState(!lstatSync(profile, { throwIfNoEntry: false })?.isSymbolicLink(), '请检查账号浏览器目录')
    try {
      return await chromium.launchPersistentContext(profile, {
        headless: false, viewport: null, channel: channel === 'chromium' ? undefined : channel,
      })
    } catch (e) {
      if (!/not found|doesn't exist|not installed/i.test(e.message))
        throw new Stop('无法启动浏览器，请检查同一配置是否已打开或被占用')
    }
  }
  throw new Stop('找不到浏览器，请安装 Chrome 或 Edge')
}

async function prepare(page, a, gate) {
  page.setDefaultTimeout(12000)
  page.setDefaultNavigationTimeout(60000)
  await selectVideo(page, a, gate)
  await waitEditor(page)
  report('copy')
  const verify = await fill(page, a)
  await verify()
  if (a.cover) {
    report('cover')
    await setCover(page, a)
    await verify()
  }
  if (a.ai) {
    report('ai')
    await declare(page)
  }
  const tab = text(page, '预览视频')
  if (await tab.count() === 1 && await tab.isVisible()) await tab.click()
  await waitEditor(page, true)
  await verify()
  return 'ready'
}

export async function worker(open = openBrowser, inspect) {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const read = async () => (await lines.next()).value
  let context
  try {
    const a = JSON.parse(await read())
    if (a.mode !== 'manage') {
      a.digest = digest(a.video, true)
      if (a.cover) a.image = digest(a.cover)
      report('checked', { digest: a.digest })
      if (a.mode !== 'open' || await read() !== 'open') return
    }
    unchanged(a.profile)
    context = await open(a.profile)
    const page = context.pages().find(p => p.url() === 'about:blank') || await context.newPage()
    const closed = new Promise(resolve => page.once('close', () => resolve(null)))
    async function gate(phase) {
      if (page.isClosed()) throw new Cancelled()
      report(phase)
      if (await Promise.race([closed, read()]) !== phase) throw new Cancelled()
    }
    let phase = 'manage', message
    try {
      if (a.mode === 'manage') await page.goto(base + 'manage', { waitUntil: 'domcontentloaded' })
      else phase = await prepare(page, a, gate)
    } catch (e) {
      if (e instanceof Cancelled) return report('cancelled')
      phase = 'error'
      message = e instanceof Stop ? e.message : e.name === 'TimeoutError'
        ? '页面等待超时，请核对原窗口' : '操作中断，请核对原窗口'
    }
    if (inspect) await inspect(page, phase)
    report(phase, { message })
    // Leave interrupted editors open for manual recovery.
    if (!page.isClosed()) await closed
  } catch (e) {
    if (inspect) throw e
    report('error', { message: e instanceof Stop ? e.message : e.code === 'ERR_MODULE_NOT_FOUND'
      ? '请在工作台安装抖音上传助手' : '助手中断，请核对成片、封面和目录权限' })
  } finally {
    process.stdin.destroy()
    await context?.close()
  }
}
if (import.meta.main) await worker()

// SPDX-License-Identifier: MIT
// MIT License
//
// Copyright (c) 2026 CaptainJike
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
