import { randomBytes, timingSafeEqual } from 'node:crypto'
import { route } from '@stacksjs/router'
import { denAgent } from '../app/Desktop/NativeAgent'

/**
 * Web companion & API routes — delegates to the exact same `NativeAgent`
 * backend engine used by `Den.app`, so Web and native macOS share 100% of
 * session, multi-host, SSH tunnel, pairing, and workspace capabilities.
 */
let webWsOrigin = ''
let webWsToken = ''
let webWsServer: ReturnType<typeof Bun.serve> | null = null

function tokensMatch(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a), Buffer.from(b))
  }
  catch {
    return false
  }
}

/**
 * Guard the Web companion HTTP endpoints against cross-site localhost attacks
 * (e.g. `fetch('http://127.0.0.1:.../api/...', { method: 'POST', mode: 'no-cors' })`
 * from an untrusted website). Allows same-origin browser, LAN/Tailscale same-host,
 * and native non-browser callers.
 */
export function isCrossSiteRequest(request: Request): boolean {
  const fetchSite = (request.headers.get('sec-fetch-site') || '').toLowerCase()
  if (fetchSite === 'cross-site') return true

  const origin = request.headers.get('origin')
  if (!origin) return false
  if (origin === 'null') return true

  try {
    const reqUrl = new URL(request.url)
    const origUrl = new URL(origin)
    if (origUrl.host === reqUrl.host) return false
    // Allow loopback hostname equivalence (localhost <-> 127.0.0.1) on the same port
    const isLoopback = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
    if (isLoopback(origUrl.hostname) && isLoopback(reqUrl.hostname) && origUrl.port === reqUrl.port) {
      return false
    }
    return true
  }
  catch {
    return true
  }
}

export function ensureWebWsServer(): { wsOrigin: string, wsToken: string } {
  if (webWsOrigin && webWsToken) return { wsOrigin: webWsOrigin, wsToken: webWsToken }
  webWsToken = randomBytes(32).toString('hex')
  try {
    webWsServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, srv) => {
        const url = new URL(req.url)
        const authHeader = req.headers.get('authorization') || ''
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
        const provided = url.searchParams.get('token') || bearer
        if (!tokensMatch(provided, webWsToken)) {
          return new Response(JSON.stringify({ error: 'Unauthorized WebSocket token' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          })
        }
        return denAgent.handler(req, srv)
      },
      websocket: denAgent.websocket,
    })
    webWsOrigin = `ws://127.0.0.1:${webWsServer.port}`
  }
  catch {}
  return { wsOrigin: webWsOrigin, wsToken: webWsToken }
}

export async function proxyToDenAgent(request: Request): Promise<Response> {
  if (isCrossSiteRequest(request)) {
    return new Response(JSON.stringify({ error: 'Cross-site requests to Den companion API are forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }
  const url = new URL(request.url)
  if (url.pathname === '/api/desktop/status' || url.pathname === '/api/terminal/health') {
    const ws = ensureWebWsServer()
    const res = await denAgent.handler(request)
    if (res && ws.wsOrigin) {
      const data = await res.json() as Record<string, unknown>
      return new Response(JSON.stringify({ ...data, wsOrigin: ws.wsOrigin, wsToken: ws.wsToken }), {
        status: res.status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' },
      })
    }
    return res ?? new Response('OK', { status: 200 })
  }
  const res = await denAgent.handler(request)
  return res ?? new Response('OK', { status: 200 })
}

route.get('/desktop/status', proxyToDenAgent)
route.get('/terminal/health', proxyToDenAgent)
route.get('/terminal/sessions', proxyToDenAgent)
route.post('/terminal/sessions', proxyToDenAgent)
route.post('/terminal/sessions/prune', proxyToDenAgent)
route.get('/terminal/sessions/{id}', proxyToDenAgent)
route.patch('/terminal/sessions/{id}', proxyToDenAgent)
route.delete('/terminal/sessions/{id}', proxyToDenAgent)
route.post('/terminal/sessions/{id}/meta', proxyToDenAgent)
route.post('/terminal/sessions/{id}/duplicate', proxyToDenAgent)
route.post('/terminal/sessions/{id}/pin', proxyToDenAgent)
route.post('/terminal/sessions/{id}/restart', proxyToDenAgent)
route.post('/terminal/sessions/{id}/signal', proxyToDenAgent)
route.post('/terminal/sessions/{id}/clear', proxyToDenAgent)
route.post('/terminal/sessions/{id}/resize', proxyToDenAgent)
route.post('/terminal/sessions/{id}/input', proxyToDenAgent)
route.post('/terminal/sessions/{id}/key', proxyToDenAgent)
route.get('/terminal/sessions/{id}/search', proxyToDenAgent)
route.get('/terminal/sessions/{id}/scrollback', proxyToDenAgent)
route.get('/terminal/sessions/{id}/export', proxyToDenAgent)
route.post('/terminal/theme', proxyToDenAgent)
route.post('/terminal/ui-reply', proxyToDenAgent)
route.post('/terminal/workspace/save', proxyToDenAgent)
route.post('/terminal/workspace/restore', proxyToDenAgent)
route.get('/hosts', proxyToDenAgent)
route.post('/hosts', proxyToDenAgent)
route.delete('/hosts/{id}', proxyToDenAgent)
route.get('/hosts/ssh-config', proxyToDenAgent)
route.get('/workspace/layout', proxyToDenAgent)
route.post('/workspace/layout', proxyToDenAgent)
route.get('/snippets', proxyToDenAgent)
route.post('/snippets', proxyToDenAgent)
route.get('/preferences', proxyToDenAgent)
route.post('/preferences', proxyToDenAgent)
route.post('/upload', proxyToDenAgent)
route.get('/pair', proxyToDenAgent)
