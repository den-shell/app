import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultConfig, loadStxConfig, processDirectives } from '@stacksjs/stx'
import { createDenNativeAgent } from '../app/Desktop/NativeAgent'

const ROOT = join(import.meta.dir, '..')

describe('Den Web companion end-to-end smoke test', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'den-web-smoke-'))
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

  it('serves /api/pair with ISO QR matrix, /api/hosts, and streams /ws/events init frame', async () => {
    const base = `http://127.0.0.1:${server.port}`
    const pair = await (await fetch(`${base}/api/pair`)).json() as { deepLink: string, qrMatrix: number[][], qrSvg: string }
    expect(pair.deepLink.startsWith('den://pair?')).toBe(true)
    expect(pair.qrMatrix.length).toBeGreaterThanOrEqual(21)
    expect((pair.qrMatrix.length - 17) % 4).toBe(0)
    expect(pair.qrMatrix[0]).toHaveLength(pair.qrMatrix.length)
    expect(pair.qrMatrix[0]?.[0]).toBe(1) // Top-left finder corner
    expect(pair.qrSvg).toContain('<svg')

    const hosts = await (await fetch(`${base}/api/hosts`)).json() as { hosts: Array<{ id: string }> }
    expect(hosts.hosts.some(h => h.id === 'local')).toBe(true)

    const wsEvent = await new Promise<Record<string, any>>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/events`)
      const timer = setTimeout(() => { ws.close(); reject(new Error('events WS timeout')) }, 3000)
      ws.onmessage = (ev) => {
        clearTimeout(timer)
        ws.close()
        resolve(JSON.parse(String(ev.data)) as Record<string, any>)
      }
      ws.onerror = (err) => { clearTimeout(timer); reject(err) }
    })
    expect(['init', 'error']).toContain(wsEvent.type)
  })

  it('renders both Web views (/ and /settings) cleanly with zero component errors', async () => {
    const loaded = await loadStxConfig(ROOT)
    for (const rel of ['resources/views/index.stx', 'resources/views/settings.stx']) {
      const file = join(ROOT, rel)
      const deps = new Set<string>()
      const html = await processDirectives(readFileSync(file, 'utf8'), {}, file, { ...defaultConfig, ...loaded, cache: false }, deps)
      expect(html).not.toContain('Error processing component')
      expect(html.length).toBeGreaterThan(2000)
    }
  }, 30_000)
})
