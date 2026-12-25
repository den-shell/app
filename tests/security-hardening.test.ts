import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDenNativeAgent } from '../app/Desktop/NativeAgent'
import { validateSshTarget } from '../app/Desktop/ssh-tunnel'
import { ensureWebWsServer } from '../routes/api'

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
})
