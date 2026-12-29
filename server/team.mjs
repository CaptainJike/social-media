import { operations } from './operations.mjs'
import { createServer } from 'node:http'
import * as oidc from 'openid-client'
import { identity, requireThat as check, token } from '../storage/identity.mjs'

// The secure origin terminates at a trusted loopback proxy. No automatic discovery at startup.
export async function oidcProvider(issuer, clientId) {
  const config = await oidc.discovery(new URL(issuer), clientId, undefined, oidc.None())
  check(config.serverMetadata().issuer === issuer, 401, 'ISSUER_MISMATCH')
  oidc.enableNonRepudiationChecks(config)
  return {
    issuer,
    authorize: (params) => oidc.buildAuthorizationUrl(config, params),
    async exchange(url, checks) {
      return (await oidc.authorizationCodeGrant(config, url, checks)).claims()
    },
  }
}
export async function payload(req) {
  if (['GET', 'HEAD'].includes(req.method)) return {}
  if (
    (!req.headers['content-length'] && !req.headers['transfer-encoding']) ||
    req.headers['content-length'] === '0'
  )
    return {}
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'JSON_REQUIRED')
  let raw = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    raw += chunk
    check(raw.length <= 256000, 413, 'TOO_LARGE')
  }
  const body = JSON.parse(raw)
  check(body && typeof body === 'object' && !Array.isArray(body), 400, 'INVALID_BODY')
  return body
}
export function teamServer(root, { origin, provider, bootstrap, clock = Date.now }) {
  check(
    new URL(origin).origin === origin &&
      origin.startsWith('https://') &&
      provider.issuer.startsWith('https://'),
    400,
    'HTTPS_REQUIRED',
  )
  const auth = identity(root, { issuer: provider.issuer, bootstrap, clock })
  const workspace = operations(auth, clock)
  const flows = new Map()
  const app = createServer(async (req, res) => {
    const requestId = token()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const reply = (status, data) =>
      res
        .writeHead(status, { 'Content-Type': 'application/json;charset=utf-8' })
        .end(JSON.stringify(data))
    const cookies = (req.headers.cookie || '').split(';').map((v) => v.trim())
    const cookie = (name) =>
      cookies.find((v) => v.startsWith('__Host-' + name + '='))?.split('=')[1]
    const set = (name, v) =>
      '__Host-' +
      name +
      '=' +
      v +
      '; HttpOnly; Secure; SameSite=Lax; Path=/' +
      (v ? '' : '; Max-Age=0')
    const key = cookie('session'),
      method = req.method
    let user
    try {
      check(['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress))
      check(req.headers.host === new URL(origin).host)
      if (!['GET', 'HEAD'].includes(method))
        check(req.headers.origin === origin && req.headers['x-studio-action'] === '1')
      const url = new URL(req.url, origin)
      check(url.origin === origin && url.pathname.startsWith('/api/v1/'), 404, 'NOT_FOUND')
      const route = url.pathname.slice('/api/v1/'.length)
      const parts = route.split('/')
      if (method === 'GET' && route === 'auth/start') {
        for (const [id, value] of flows) if (value.until <= clock()) flows.delete(id)
        check(flows.size < 512, 429, 'BUSY')
        const flow = token(),
          state = oidc.randomState(),
          nonce = oidc.randomNonce(),
          verifier = oidc.randomPKCECodeVerifier()
        const location = await provider.authorize({
          response_type: 'code',
          scope: 'openid',
          redirect_uri: origin + '/api/v1/auth/callback',
          state,
          nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
          code_challenge_method: 'S256',
        })
        flows.set(flow, { state, nonce, verifier, until: clock() + 300000 })
        return res
          .writeHead(302, { 'set-cookie': set('flow', flow), location: String(location) })
          .end()
      }
      if (method === 'GET' && route === 'auth/callback') {
        const link = cookie('flow'),
          flow = flows.get(link)
        flows.delete(link)
        check(
          flow && flow.until > clock() && url.searchParams.get('state') === flow.state,
          401,
          'LOGIN_FAILED',
        )
        let claims
        try {
          claims = await provider.exchange(url, {
            pkceCodeVerifier: flow.verifier,
            expectedState: flow.state,
            expectedNonce: flow.nonce,
            idTokenExpected: true,
          })
        } catch {
          check(false, 401, 'LOGIN_FAILED')
        }
        const id = auth.login(claims)
        return res
          .writeHead(303, {
            'set-cookie': [set('flow', ''), set('session', id)],
            location: '/api/v1/me',
          })
          .end()
      }
      const version = req.headers['if-match']?.replace(/^"(\d+)"$/, '$1')
      const rev = version === undefined ? null : Number(version)
      if (parts[0] === 'spaces' && parts.length >= 3) {
        user = auth.session(key)
        return await workspace.handle({ key, parts, req, res, reply, requestId, rev, payload })
      }
      const body = await payload(req)
      user = auth.session(key, parts[0] === 'orgs' && method !== 'GET')
      if (method === 'GET' && route === 'me') return reply(200, auth.who(user))
      if (method === 'DELETE' && route === 'session') {
        auth.logout(key)
        res.setHeader('set-cookie', set('session', ''))
        return reply(204)
      }
      if (method === 'GET' && route === 'spaces') return reply(200, auth.visible(user))
      if (
        /^(?:invitations\/accept|orgs\/[\w-]+\/(?:invitations|members(?:\/[\w-]+)?|owner-transfers(?:\/[\w-]+\/accept)?|spaces(?:\/[\w-]+\/grants(?:\/[\w-]+)?)?|grants\/[\w-]+\/confirm))$/.test(
          route,
        )
      ) {
        const result = auth.govern(user, method, parts, body, rev)
        return reply(
          method === 'DELETE'
            ? 204
            : method === 'POST' && !['confirm', 'accept'].includes(parts.at(-1))
              ? 201
              : 200,
          result,
        )
      }
      check(false, 404, 'NOT_FOUND')
    } catch (e) {
      const status = e.status ?? (e instanceof SyntaxError ? 400 : 500)
      try {
        auth.event(user || null, 'http.' + status, requestId, 'denied')
      } catch {}
      if (!res.headersSent)
        reply(status, {
          code: e.status ? (e.code ?? 'INVALID_REQUEST') : 'REQUEST_ERROR',
          ...(e.field ? { field: e.field } : {}),
          ...(e.current != null ? { current: e.current } : {}),
          requestId,
        })
      else res.destroy()
    }
  })
  app.once('close', () => {
    workspace.close()
    flows.clear()
    auth.close()
  })
  app.simulation = workspace.simulation
  return app
}
