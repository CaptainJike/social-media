import { SaxesParser } from 'saxes'

import { get } from 'node:https'
import { lookup } from 'node:dns'
import { BlockList } from 'node:net'
import { defaultFeed, validFeed } from './preferences.mjs'
export const feedUrl = defaultFeed
export function parseFeed(xml, now = Date.now()) {
  const parser = new SaxesParser()
  const items = [],
    seen = new Set()
  let item, field
  parser.on('doctype', () => {
    throw Error('不支持该订阅格式')
  })
  parser.on('opentag', ({ name, attributes }) => {
    if (name === 'item' || name === 'entry') item = {}
    if (!item) return
    if (['title', 'link', 'pubDate', 'published', 'updated', 'dc:date'].includes(name)) {
      field = name
      if (name === 'link' && attributes.href) item.link = attributes.href
    }
  })
  function append(text) {
    if (item && field) item[field] = (item[field] || '') + text
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', ({ name }) => {
    if (name === field) field = null
    if (!item || (name !== 'item' && name !== 'entry')) return
    const title = item.title?.replace(/<[^>]+>/g, '').trim()
    const link = item.link?.trim()
    const date = Date.parse(item.pubDate || item.published || item.updated || item['dc:date'])
    item = null
    if (
      !title ||
      !link ||
      !URL.canParse(link) ||
      !/^https?:\/\//i.test(link) ||
      link.length > 900 ||
      seen.has(link)
    )
      return
    if (!Number.isFinite(date) || date > now || now - date > 48 * 3600000) return
    seen.add(link)
    items.push({ title: title.slice(0, 150), link, date })
  })
  parser.write(xml).close()
  return items.sort((a, b) => b.date - a.date).slice(0, 40)
}
// Public RSS only. Validate the addresses actually handed to TLS, without redirects.
const special = new BlockList()
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [ip, bits] = cidr.split('/')
  special.addSubnet(ip, Number(bits))
}
export function publicLookup(host, options, done) {
  lookup(host, { family: 4 }, (err, ip) => {
    if (err || !ip || special.check(ip)) return done(Error('订阅源须为公开地址'))
    return done(null, ip, 4)
  })
}
function readFeed(url) {
  return new Promise((ok, fail) => {
    const req = get(
      url,
      {
        agent: false,
        family: 4,
        lookup: publicLookup,
        signal: AbortSignal.timeout(10000),
        headers: { accept: 'application/rss+xml,application/xml,text/xml' },
      },
      (r) => {
        if (r.statusCode !== 200) {
          r.destroy()
          fail(Error('订阅源暂时不可用'))
          return
        }
        ok(r)
      },
    )
    req.once('error', fail)
  })
}
const cache = new Map()
export async function feed(url = feedUrl, id = 'default') {
  if (!url || !validFeed(url))
    throw Object.assign(Error('请在创作规则设置公开订阅地址'), { status: 400 })
  const prior = cache.get(id)
  if (prior?.url === url && Date.now() - prior.result.at < 300000) return prior.result
  try {
    const r = await readFeed(url)
    let size = 0
    const parts = []
    for await (const chunk of r) {
      size += chunk.length
      if (size > 3000000) throw Error('订阅文件过大')
      parts.push(chunk)
    }
    const xml = Buffer.concat(parts).toString('utf8')
    if (!/<(rss|feed)\b/i.test(xml)) throw Error('格式错误')
    const result = { at: Date.now(), items: parseFeed(xml) }
    cache.set(id, { url, result })
    return result
  } catch {
    throw Object.assign(Error('公开订阅读取失败。请检查地址和网络，或手动填写出处。'), {
      status: 502,
    })
  }
}
