// Each tab keeps its original account, including requests that finish after switching tabs.
export const scope = location.pathname.match(/^\/w\/[a-f0-9-]{36}(?=\/)/)?.[0] || ''

export function asJson(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

async function send(url, { responseType, ...options } = {}, fallback, invalid) {
  const res = await fetch(url, options)
  if (res.status === 204) return
  if (res.ok && responseType === 'blob') return res.blob()
  const data = await res.json().catch((error) => {
    if (!invalid) throw error
    return { error: invalid }
  })
  if (!res.ok) throw Object.assign(Error(data.error || fallback), { status: res.status, code: data.code })
  return data
}

// Only the account index is outside the tab's workspace.
export const accountIndex = (body) => send('/api/accounts', body && asJson('POST', body), '无法载入账号')

export function request(path, options, fallback = '工作台请求失败', invalid) {
  return send(scope + '/api/' + path, options, fallback, invalid)
}

export function api(path, body, signal, fallback) {
  return request(path, { ...(body != null && asJson('POST', body)), signal }, fallback)
}

export function fileUpload(file) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
    body: file,
  }
}
export const uploadAsset = file => request('assets', fileUpload(file))
