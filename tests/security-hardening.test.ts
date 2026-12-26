import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDenNativeAgent } from '../app/Desktop/NativeAgent'
import { validateSshTarget } from '../app/Desktop/ssh-tunnel'
import { ensureWebWsServer, isCrossSiteRequest, proxyToDenAgent } from '../routes/api'

describe('Den security hardening', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'den-sec-test-'))
  const agent = createDenNativeAgent({ dataDir, socketPath: join(dataDir, 'dend.sock'), autoStartDend: false })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (req, srv) => agent.handler(req, srv),
    websocket: agent.websocket,
  })

  afterAll(() => {
    agent.dispose()
    server.stop(true)
    rmSync(dataDir, { recursive: true, force: true })
  })

  it('blocks SSH option injection and shell metacharacters while allowing valid targets', () => {
    expect(validateSshTarget('prod-box')).toBe('prod-box')
    expect(validateSshTarget('chris@100.64.0.12')).toBe('chris@100.64.0.12')
    expect(validateSshTarget('build_01.internal')).toBe('build_01.internal')

    expect(() => validateSshTarget('-oProxyCommand=id')).toThrow()
    expect(() => validateSshTarget('user@host; rm -rf /')).toThrow()
    expect(() => validateSshTarget('host\nProxyCommand=evil')).toThrow()
    expect(() => validateSshTarget('')).toThrow()
  })

  it('rejects base64 uploads exceeding the 16 MB safety bound with HTTP 413', async () => {
    const oversized = 'A'.repeat(23 * 1024 * 1024)
    const res = await fetch(`http://127.0.0.1:${server.port}/api/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', filename: 'huge.bin', base64: oversized }),
    })
    expect(res.status).toBe(413)
  })

  it('guards the Web companion WebSocket server against unauthenticated CSWSH connections', async () => {
    const { wsOrigin, wsToken } = ensureWebWsServer()
    expect(wsOrigin).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)
    expect(wsToken.length).toBe(64)

    const httpBase = wsOrigin.replace(/^ws:/, 'http:')
    const missingTok = await fetch(`${httpBase}/ws/events`)
    expect(missingTok.status).toBe(401)

    const wrongTok = await fetch(`${httpBase}/ws/events?token=${'0'.repeat(64)}`)
    expect(wrongTok.status).toBe(401)
  })

  it('blocks cross-site localhost CSRF requests while permitting same-origin and native callers', async () => {
    const evilFetch = new Request('http://127.0.0.1:3000/api/terminal/sessions/1/input', {
      method: 'POST',
      headers: { 'Origin': 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    })
    expect(isCrossSiteRequest(evilFetch)).toBe(true)
    const blockedRes = await proxyToDenAgent(evilFetch)
    expect(blockedRes.status).toBe(403)

    const nullOrigin = new Request('http://127.0.0.1:3000/api/terminal/sessions', {
      method: 'POST',
      headers: { Origin: 'null' },
    })
    expect(isCrossSiteRequest(nullOrigin)).toBe(true)

    const sameOrigin = new Request('http://127.0.0.1:3000/api/terminal/sessions', {
      method: 'POST',
      headers: { 'Origin': 'http://127.0.0.1:3000', 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(isCrossSiteRequest(sameOrigin)).toBe(false)

    const loopbackAlias = new Request('http://127.0.0.1:3000/api/terminal/sessions', {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000' },
    })
    expect(isCrossSiteRequest(loopbackAlias)).toBe(false)

    const lanClient = new Request('http://192.168.1.42:3000/api/terminal/sessions', {
      method: 'POST',
      headers: { Origin: 'http://192.168.1.42:3000' },
    })
    expect(isCrossSiteRequest(lanClient)).toBe(false)

    const nativeClient = new Request('http://127.0.0.1:47921/api/terminal/sessions', { method: 'POST' })
    expect(isCrossSiteRequest(nativeClient)).toBe(false)
  })
})
