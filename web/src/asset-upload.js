import { scope } from './scope'
export async function uploadAsset(file) {
  const response = await fetch(scope + '/api/assets', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
    body: file,
  })
  const value = await response.json()
  if (!response.ok) throw Error(value.error)
  return value
}
