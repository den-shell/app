import { route } from '@stacksjs/router'
import { denAgent } from '../app/Desktop/NativeAgent'

/**
 * Web companion & API routes — delegates to the exact same `NativeAgent`
 * backend engine used by `Den.app`, so Web and native macOS share 100% of
 * session, multi-host, SSH tunnel, pairing, and workspace capabilities.
 */
let webWsOrigin = ''
let webWsServer: ReturnType<typeof Bun.serve> | null = null

function ensureWebWsServer(): string {
  if (webWsOrigin) return webWsOrigin
  try {
    webWsServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, srv) => denAgent.handler(req, srv),
      websocket: denAgent.websocket,
    })
    webWsOrigin = `ws://127.0.0.1:${webWsServer.port}`
  }
  catch {}
  return webWsOrigin
}

async function proxyToDenAgent(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname === '/api/desktop/status' || url.pathname === '/api/terminal/health') {
    const ws = ensureWebWsServer()
    const res = await denAgent.handler(request)
    if (res && ws) {
      const data = await res.json() as Record<string, unknown>
      return new Response(JSON.stringify({ ...data, wsOrigin: ws }), {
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
