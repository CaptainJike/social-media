// Bind every tab to a stable account for its complete lifetime, including async callbacks.
export const scope = location.pathname.match(/^\/w\/[a-f0-9-]{36}(?=\/)/)?.[0] || ''

export async function api(path, body, signal, fallback = '工作台请求失败') {
  const options = { signal }
  if (body != null) {
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json' }
    options.body = JSON.stringify(body)
  }
  const r = await fetch(scope + '/api/' + path, options)
  if (r.status === 204) return
  const data = await r.json()
  if (!r.ok)
    throw Object.assign(Error(data.error || fallback), { status: r.status, code: data.code })
  return data
}
