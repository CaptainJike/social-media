// Keep the public error message and status together. Unexpected errors stay private.
export function fail(message, status = 400, code) {
  const error = Error(message)
  error.status = status
  if (code !== undefined) error.code = code
  throw error
}

export function check(ok, message, status) {
  if (!ok) fail(message, status)
}

export async function readJSON(req, limit = 32768, tooLong = '请求过长') {
  check(req.headers['content-type'] === 'application/json', '需要 JSON', 415)
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    if (body.length > limit) fail(tooLong, 413)
  }
  return JSON.parse(body)
}
