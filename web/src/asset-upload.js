import { request } from './scope'
export async function uploadAsset(file) {
  return request('assets', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
    body: file,
  })
}
