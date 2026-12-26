import { SaxesParser } from 'saxes'

export const feedUrl = 'https://aiho.net/feed/news.xml'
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
let cache = null
export async function feed() {
  if (cache && Date.now() - cache.at < 300000) return cache
  try {
    const r = await fetch(feedUrl, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10000),
      headers: { accept: 'application/rss+xml,application/xml,text/xml' },
    })
    if (!r.ok) throw Error('订阅源暂时不可用')
    let size = 0
    const parts = []
    for await (const chunk of r.body) {
      size += chunk.length
      if (size > 3000000) throw Error('订阅文件过大')
      parts.push(chunk)
    }
    const xml = Buffer.concat(parts).toString('utf8')
    if (!/<(rss|feed)\b/i.test(xml)) throw Error('格式错误')
    cache = { at: Date.now(), items: parseFeed(xml) }
    return cache
  } catch {
    throw Object.assign(Error('AI 之家订阅读取失败。可检查网络后再试，或手动填写原始出处。'), {
      status: 502,
    })
  }
}
