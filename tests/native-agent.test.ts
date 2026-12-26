import { afterAll, describe, expect, it } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createDenNativeAgent } from '../app/Desktop/NativeAgent'
import { resolveDendBinary } from '../app/Desktop/dend-manager'
import { applyRunsFrameDetailed, createInitialTerminalFrameState, rowPlainText } from '../resources/den/web-terminal-canvas'

const dendBin = resolveDendBinary()

describe('Den NativeAgent integration', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'den-agent-int-'))
  const sockPath = join(workDir, 'dend.sock')
  const statePath = join(workDir, 'workspace.json')
  let dendPid: number | null = null
  let server: ReturnType<typeof Bun.serve> | null = null
  let agent: ReturnType<typeof createDenNativeAgent> | null = null

  afterAll(() => {
    try { agent?.dispose() } catch {}
    try { server?.stop(true) } catch {}
    if (dendPid) {
      try { process.kill(-dendPid, 'SIGKILL') } catch {}
      try { process.kill(dendPid, 'SIGKILL') } catch {}
    }
    rmSync(workDir, { recursive: true, force: true })
  })

  it('serves hosts, layout, preferences, snippets, and pairing endpoints', async () => {
    agent = createDenNativeAgent({ dataDir: workDir, socketPath: sockPath, autoStartDend: false })
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, srv) => agent!.handler(req, srv),
      websocket: agent.websocket,
    })
    const base = `http://127.0.0.1:${server.port}`

    const pairRes = await fetch(`${base}/api/pair`)
    expect(pairRes.status).toBe(200)
    const pair = await pairRes.json() as { deepLink: string, qrSvg: string }
    expect(pair.deepLink.startsWith('den://pair?')).toBe(true)
    expect(pair.qrSvg).toContain('<svg')

    const prefPost = await fetch(`${base}/api/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, optionAsMeta: 'both' }),
    })
    expect(prefPost.status).toBe(200)
    const prefGet = await (await fetch(`${base}/api/preferences`)).json() as { preferences: { fontSize: number, optionAsMeta: string } }
    expect(prefGet.preferences.fontSize).toBe(14)
    expect(prefGet.preferences.optionAsMeta).toBe('both')

    const snipRes = await fetch(`${base}/api/snippets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snippets: ['ls -la'] }),
    })
    expect((await snipRes.json() as { snippets: string[] }).snippets).toEqual(['ls -la'])
  })

  it.skipIf(!dendBin || !existsSync(dendBin))('streams live dend runs snapshots over WebSocket and manages sessions', async () => {
    // Spawn isolated ephemeral dend in its own process group so afterAll kills the entire group
    const child = spawn(dendBin!, ['--socket', sockPath, '--state', statePath], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, DEN_NO_AUTO_RESTORE: '1' },
    })
    dendPid = child.pid ?? null

    const deadline = Date.now() + 4000
    while (Date.now() < deadline && !existsSync(sockPath)) {
      await Bun.sleep(40)
    }
    expect(existsSync(sockPath)).toBe(true)

    const base = `http://127.0.0.1:${server!.port}`
    const createRes = await fetch(`${base}/api/terminal/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'alpha', cmd: '/bin/sh -c "printf DEN_LIVE_OK; sleep 2"', cols: 80, rows: 24 }),
    })
    expect(createRes.status).toBe(201)
    const { session } = await createRes.json() as { session: { id: string, name: string } }
    expect(session.id).toBeTruthy()

    // Wait briefly for the shell printf to land, then attach via direct data-plane WebSocket (`format=runs`)
    await Bun.sleep(150)
    const snapshot = await new Promise<Record<string, any>>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server!.port}/ws/terminal/${encodeURIComponent(session.id)}?format=runs&diff=1`)
      const timer = setTimeout(() => { ws.close(); reject(new Error('WS runs snapshot timeout')) }, 4000)
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, any>
        if (msg.type === 'snapshot' || msg.type === 'runs') {
          clearTimeout(timer)
          ws.close()
          resolve(msg)
        }
      }
      ws.onerror = (err) => { clearTimeout(timer); reject(err) }
    })

    expect(Array.isArray(snapshot.lines)).toBe(true)
    expect(snapshot.session?.cols).toBe(80)
    expect(snapshot.session?.rows).toBe(24)

    // Prove end-to-end wire compatibility: feed live dend snapshot straight into Web Canvas decoder
    const frameState = createInitialTerminalFrameState()
    const applied = applyRunsFrameDetailed(frameState, snapshot)
    expect(applied.changed).toBe(true)
    expect(frameState.cols).toBe(80)
    expect(frameState.rows).toBe(24)
    const renderedText = frameState.viewportRows.map(r => rowPlainText(r)).join('\n')
    expect(renderedText).toContain('DEN_LIVE_OK')

    // Verify live rename, pin, search, scrollback, export (with sanitized header), and kill
    const renameRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'alpha-renamed' }),
    })
    expect(renameRes.status).toBe(200)

    const pinRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    })
    expect(pinRes.status).toBe(200)

    const metaRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}/meta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group: 'backend', tab_id: 'tab-1', restart_cmd: 'den' }),
    })
    expect(metaRes.status).toBe(200)

    const scrollRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}/scrollback?offset=0&limit=50`)
    expect(scrollRes.status).toBe(200)

    const searchRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}/search?q=DEN_LIVE_OK`)
    expect(searchRes.status).toBe(200)

    const exportRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}/export`)
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('content-disposition')).toContain('attachment; filename="den-')
    expect(await exportRes.text()).toContain('DEN_LIVE_OK')

    // Verify live resize & input over HTTP control plane
    const resizeRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}/resize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cols: 100, rows: 30 }),
    })
    expect(resizeRes.status).toBe(200)

    const inputRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'echo ok\n' }),
    })
    expect(inputRes.status).toBe(200)

    // Verify live `ui_prompt` -> `/ws/events` -> `POST /api/terminal/ui-reply` round-trip!
    const promptRoundTrip = await new Promise<{ promptTitle: string, replyValue: string }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server!.port}/ws/events`)
      const timer = setTimeout(() => { ws.close(); reject(new Error('ui_prompt round-trip timeout')) }, 4000)
      let reqSock: ReturnType<typeof createConnection> | null = null
      let gotPromptTitle = ''

      ws.onmessage = async (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, any>
        if (msg.type === 'init') {
          // Send `ui_prompt` directly over Unix socket like `den session ui-input`
          reqSock = createConnection(sockPath, () => {
            reqSock!.write(`${JSON.stringify({ op: 'ui_prompt', kind: 'input', title: 'Deploy Env?', placeholder: 'prod', req_id: 7 })}\n`)
          })
          let buf = ''
          reqSock.on('data', (chunk) => {
            buf += chunk.toString('utf8')
            for (const line of buf.split('\n')) {
              if (!line.trim()) continue
              try {
                const parsed = JSON.parse(line) as Record<string, any>
                if (parsed.type === 'ui_reply' || parsed.value === 'staging') {
                  clearTimeout(timer)
                  reqSock?.destroy()
                  ws.close()
                  resolve({ promptTitle: gotPromptTitle, replyValue: String(parsed.value ?? '') })
                }
              }
              catch {}
            }
          })
        }
        else if (msg.type === 'ui_prompt' && typeof msg.prompt_id === 'string') {
          gotPromptTitle = String(msg.title || '')
          await fetch(`${base}/api/terminal/ui-reply`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hostId: 'local', prompt_id: msg.prompt_id, value: 'staging' }),
          })
        }
      }
      ws.onerror = (err) => { clearTimeout(timer); reqSock?.destroy(); reject(err) }
    })

    expect(promptRoundTrip.promptTitle).toBe('Deploy Env?')
    expect(promptRoundTrip.replyValue).toBe('staging')

    const killRes = await fetch(`${base}/api/terminal/sessions/${encodeURIComponent(session.id)}?force=1`, { method: 'DELETE' })
    expect(killRes.status).toBe(200)
  })
})
