import type { Server, ServerWebSocket, WebSocketHandler } from 'bun'
import type {
  DenHostConfig,
  DenTerminalBridge,
  TerminalAttachment,
  TerminalEvent,
  TerminalSnapshotFormat,
} from '@stacksjs/realtime'
import { createDenHostPool, resolveDefaultDenSocketPath } from '@stacksjs/realtime'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { basename, join } from 'node:path'
import { ensureLocalDendRunning, resolveDefaultShell, resolveDendBinary } from './dend-manager'
import { defaultDenDataDir, DenHostStore } from './host-store'
import { discoverSshConfigHosts, SshTunnelManager, validateSshTarget } from './ssh-tunnel'

export interface DenNativeAgentOptions {
  dataDir?: string
  socketPath?: string
  dendBinary?: string | null
  autoStartDend?: boolean
}

type WsKind = 'terminal' | 'events'

interface DenWsData {
  kind: WsKind
  hostId: string
  sessionId?: string
  format: TerminalSnapshotFormat
  diff: boolean
  sinceSeq?: number
  attachment?: TerminalAttachment
  detachEvents?: () => void
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  })
}

async function readBody(request: Request): Promise<Record<string, any>> {
  try {
    const raw = await request.json()
    return raw && typeof raw === 'object' ? raw as Record<string, any> : {}
  }
  catch {
    return {}
  }
}

function shellEscape(p: string): string {
  return `'${p.replace(/'/g, `'\\''`)}'`
}

function detectLanIp(): string {
  const ifaces = networkInterfaces()
  for (const entries of Object.values(ifaces)) {
    for (const addr of entries ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) return addr.address
    }
  }
  return '127.0.0.1'
}

function detectTailscaleIp(): string | null {
  const ifaces = networkInterfaces()
  for (const entries of Object.values(ifaces)) {
    for (const addr of entries ?? []) {
      if (addr.family === 'IPv4' && !addr.internal && addr.address.startsWith('100.'))
        return addr.address
    }
  }
  return null
}

/** Deterministic 21x21 visual pairing matrix + SVG used identically across macOS, iOS, and Web. */
function buildPairingMatrix(payload: string): number[][] {
  const size = 21
  let h = 2166136261
  for (let i = 0; i < payload.length; i++) {
    h ^= payload.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const isFinder = (r: number, c: number) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7)
  const finderFill = (r: number, c: number) => {
    const lr = r >= size - 7 ? r - (size - 7) : r
    const lc = c >= size - 7 ? c - (size - 7) : c
    return lr === 0 || lr === 6 || lc === 0 || lc === 6 || (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4)
  }
  const matrix: number[][] = []
  for (let r = 0; r < size; r++) {
    const row: number[] = []
    for (let c = 0; c < size; c++) {
      let on = false
      if (isFinder(r, c)) {
        on = finderFill(r, c)
      }
      else {
        h ^= (r * 31 + c * 17)
        h = Math.imul(h, 16777619)
        on = ((h >>> 0) & 3) !== 0
      }
      row.push(on ? 1 : 0)
    }
    matrix.push(row)
  }
  return matrix
}

function buildPairingBadgeSvg(matrix: number[][]): string {
  const size = matrix.length
  const rects: string[] = []
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r]?.[c]) rects.push(`<rect x="${c + 2}" y="${r + 2}" width="1" height="1" rx="0.18"/>`)
    }
  }
  const dim = size + 4
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="180" height="180" fill="#1a120d"><rect width="${dim}" height="${dim}" rx="2" fill="#fbf9f6"/>${rects.join('')}</svg>`
}

export function createDenNativeAgent(options: DenNativeAgentOptions = {}) {
  const dataDir = options.dataDir ?? defaultDenDataDir()
  const socketPath = options.socketPath ?? resolveDefaultDenSocketPath()
  const store = new DenHostStore(dataDir)
  const pool = createDenHostPool()
  const tunnels = new SshTunnelManager()
  const hostTokens = new Map<string, string>()

  pool.addHost({
    id: 'local',
    label: hostname().replace(/\.local$/, '') || 'Local Mac',
    kind: 'local',
    socketPath,
  })

  // Register any previously saved non-SSH hosts immediately; SSH hosts tunnel on demand.
  for (const saved of store.listHosts()) {
    if (saved.kind !== 'ssh' && saved.host) {
      pool.addHost({
        id: saved.id,
        label: saved.label,
        kind: saved.kind,
        host: saved.host,
        port: saved.port ?? 7878,
      })
    }
  }

  let localEnsurePromise: Promise<void> | null = null
  async function ensureLocalReady(): Promise<void> {
    if (options.autoStartDend === false) return
    if (!store.getPreferences().autoStartDend) return
    if (localEnsurePromise) return localEnsurePromise
    localEnsurePromise = ensureLocalDendRunning({
      socketPath,
      binaryPath: options.dendBinary,
      restoreWorkspace: store.getPreferences().restoreOnLaunch,
    }).then(() => {}).finally(() => {
      localEnsurePromise = null
    })
    return localEnsurePromise
  }

  async function resolveBridge(hostId = 'local'): Promise<DenTerminalBridge> {
    if (hostId === 'local') {
      await ensureLocalReady()
      return pool.getBridge('local')!
    }
    const existing = pool.getBridge(hostId)
    if (existing) return existing

    const saved = store.listHosts().find(h => h.id === hostId)
    if (!saved) throw new Error(`Unknown host: ${hostId}`)
    const token = hostTokens.get(hostId)
    if (saved.kind === 'ssh' && saved.sshTarget) {
      const tunnel = await tunnels.ensureTunnel(hostId, saved.sshTarget, saved.remotePort ?? 7878)
      return pool.addHost({
        id: saved.id,
        label: saved.label,
        kind: 'ssh',
        host: '127.0.0.1',
        port: tunnel.localPort,
        token,
      })
    }
    return pool.addHost({
      id: saved.id,
      label: saved.label,
      kind: saved.kind,
      host: saved.host,
      port: saved.port ?? 7878,
      socketPath: saved.socketPath,
      token,
    })
  }

  // Kick off local `dend` discovery/startup asynchronously on boot.
  if (options.autoStartDend !== false) {
    void ensureLocalReady()
  }

  const eventClients = new Set<ServerWebSocket<DenWsData>>()

  function broadcastControlEvent(payload: Record<string, unknown>): void {
    const encoded = JSON.stringify(payload)
    for (const ws of eventClients) {
      try { ws.send(encoded) } catch {}
    }
  }

  async function attachTerminalSocket(
    ws: ServerWebSocket<DenWsData>,
    hostId: string,
    sessionId: string,
    opts: { format?: TerminalSnapshotFormat, diff?: boolean, cols?: number, rows?: number, resize?: boolean, sinceSeq?: number },
  ): Promise<void> {
    ws.data.attachment?.detach()
    ws.data.attachment = undefined
    const bridge = await resolveBridge(hostId)
    ws.data.hostId = hostId
    ws.data.sessionId = sessionId
    ws.data.attachment = await bridge.attach(sessionId, {
      format: opts.format ?? ws.data.format,
      diff: opts.diff ?? ws.data.diff,
      cols: opts.cols,
      rows: opts.rows,
      resize: opts.resize,
      sinceSeq: opts.sinceSeq,
      onEvent: (event: TerminalEvent) => {
        try { ws.send(JSON.stringify({ ...event, hostId })) } catch {}
      },
      onClose: () => {
        try { ws.send(JSON.stringify({ type: 'detached', id: sessionId, hostId })) } catch {}
      },
      onError: (err) => {
        try { ws.send(JSON.stringify({ type: 'error', message: err.message, hostId })) } catch {}
      },
    })
  }

  const websocket: WebSocketHandler<DenWsData> = {
    idleTimeout: 120,
    sendPings: true,
    perMessageDeflate: true,
    maxPayloadLength: 2 * 1024 * 1024,
    async open(ws) {
      if (ws.data.kind === 'events') {
        eventClients.add(ws)
        try {
          const bridge = await resolveBridge('local')
          const sub = await bridge.subscribeEvents({
            onEvent: (event) => {
              try { ws.send(JSON.stringify({ ...event, hostId: 'local' })) } catch {}
            },
          })
          ws.data.detachEvents = () => sub.close()
          const [sessions, hosts] = await Promise.all([pool.listAllSessions(), pool.getStatuses()])
          ws.send(JSON.stringify({ type: 'init', sessions, hosts }))
        }
        catch (err) {
          ws.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : String(err) }))
        }
        return
      }

      if (ws.data.sessionId) {
        try {
          await attachTerminalSocket(ws, ws.data.hostId, ws.data.sessionId, {
            format: ws.data.format,
            diff: ws.data.diff,
            sinceSeq: ws.data.sinceSeq,
          })
        }
        catch (err) {
          ws.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : String(err) }))
        }
      }
    },
    async message(ws, raw) {
      if (ws.data.kind === 'events') return
      if (typeof raw !== 'string') {
        ws.data.attachment?.sendInput(new Uint8Array(raw))
        return
      }
      let msg: Record<string, any>
      try { msg = JSON.parse(raw) as Record<string, any> }
      catch {
        ws.data.attachment?.sendInput(raw)
        return
      }

      const op = String(msg.op ?? msg.type ?? '')
      const targetHost = typeof msg.hostId === 'string' && msg.hostId ? msg.hostId : ws.data.hostId
      const targetId = typeof msg.id === 'string' && msg.id ? msg.id : (ws.data.sessionId ?? '')

      try {
        if (op === 'attach' && targetId) {
          await attachTerminalSocket(ws, targetHost, targetId, {
            format: (msg.format as TerminalSnapshotFormat) || 'runs',
            diff: msg.diff !== false,
            cols: typeof msg.cols === 'number' ? msg.cols : undefined,
            rows: typeof msg.rows === 'number' ? msg.rows : undefined,
            resize: msg.resize === true,
            sinceSeq: typeof msg.since_seq === 'number' ? msg.since_seq : undefined,
          })
        }
        else if (op === 'input') {
          const text = typeof msg.text === 'string' ? msg.text : (typeof msg.data === 'string' ? msg.data : '')
          if (text) ws.data.attachment?.sendInput(text, { paste: msg.paste === true })
        }
        else if (op === 'key' && typeof msg.key === 'string') {
          ws.data.attachment?.sendKey(msg.key, {
            ctrl: msg.ctrl === true,
            alt: msg.alt === true,
            shift: msg.shift === true,
            super: msg.super === true,
          })
        }
        else if (op === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
          ws.data.attachment?.resize(msg.cols, msg.rows)
        }
        else if (op === 'focus' && typeof msg.focused === 'boolean') {
          ws.data.attachment?.sendFocus(msg.focused)
        }
        else if (op === 'mouse' && typeof msg.action === 'string') {
          const act = msg.action === 'release' || msg.action === 'wheel_up' || msg.action === 'wheel_down'
            ? msg.action
            : 'press'
          ws.data.attachment?.sendMouse({
            action: act,
            button: typeof msg.button === 'number' ? msg.button : 0,
            col: typeof msg.col === 'number' ? msg.col : 1,
            row: typeof msg.row === 'number' ? msg.row : 1,
          })
        }
        else if (op === 'scrollback' && targetId) {
          const bridge = await resolveBridge(targetHost)
          const sb = await bridge.getScrollback(targetId, {
            offset: typeof msg.offset === 'number' ? msg.offset : 0,
            limit: typeof msg.limit === 'number' ? msg.limit : 120,
          })
          ws.send(JSON.stringify({ type: 'scrollback', ...sb, hostId: targetHost }))
        }
        else if (op === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }))
        }
      }
      catch (err) {
        ws.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : String(err) }))
      }
    },
    close(ws) {
      eventClients.delete(ws)
      ws.data.detachEvents?.()
      ws.data.attachment?.detach()
      ws.data.attachment = undefined
    },
  }

  async function handleRequest(request: Request, server?: Server<DenWsData>): Promise<Response | undefined> {
    const url = new URL(request.url)
    const pathname = url.pathname
    const hostId = url.searchParams.get('hostId') || 'local'

    // WebSocket upgrade endpoints (data plane & control plane)
    if (pathname === '/ws/terminal' || pathname.startsWith('/ws/terminal/') || pathname === '/ws/events') {
      if (!server) return json({ error: 'WebSocket server unavailable' }, 503)
      const isEvents = pathname === '/ws/events'
      const pathSid = pathname.startsWith('/ws/terminal/') ? decodeURIComponent(pathname.slice('/ws/terminal/'.length)) : undefined
      const rawFmt = url.searchParams.get('format') || 'runs'
      const format: TerminalSnapshotFormat = rawFmt === 'vt' || rawFmt === 'html' || rawFmt === 'plain' ? rawFmt : 'runs'
      const upgraded = server.upgrade(request, {
        data: {
          kind: isEvents ? 'events' : 'terminal',
          hostId,
          sessionId: pathSid || url.searchParams.get('id') || undefined,
          format,
          diff: url.searchParams.get('diff') !== '0',
          sinceSeq: Number(url.searchParams.get('since') || 0) || undefined,
        },
      })
      return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 400 })
    }

    try {
      // Health & daemon diagnostics
      if (pathname === '/api/desktop/status' || pathname === '/api/terminal/health') {
        await ensureLocalReady()
        const hosts = await pool.getStatuses()
        const localStatus = hosts.find(h => h.id === 'local')
        return json({
          app: 'Den',
          ok: Boolean(localStatus?.connected),
          socketPath,
          dendBinary: resolveDendBinary(),
          defaultShell: resolveDefaultShell(),
          health: localStatus?.health ?? null,
          hosts,
        })
      }

      // Hosts management & ~/.ssh/config discovery
      if (pathname === '/api/hosts' && request.method === 'GET') {
        const statuses = await pool.getStatuses()
        return json({
          hosts: statuses,
          saved: store.listHosts(),
          sshConfig: discoverSshConfigHosts(),
        })
      }
      if (pathname === '/api/hosts' && request.method === 'POST') {
        const body = await readBody(request)
        const kind = (body.kind as DenHostConfig['kind']) || 'tcp'
        const sshTarget = body.sshTarget ? validateSshTarget(String(body.sshTarget)) : undefined
        const id = String(body.id || body.label || body.host || sshTarget || `host-${Date.now()}`)
        const saved = store.upsertHost({
          id,
          label: String(body.label || id),
          kind,
          host: body.host ? String(body.host).trim() : undefined,
          port: typeof body.port === 'number' ? body.port : (body.port ? Number(body.port) : 7878),
          sshTarget,
          remotePort: typeof body.remotePort === 'number' ? body.remotePort : 7878,
          autoConnect: body.autoConnect !== false,
        })
        if (typeof body.token === 'string' && body.token.trim()) {
          hostTokens.set(saved.id, body.token.trim())
        }
        try { await resolveBridge(saved.id) } catch {}
        const statuses = await pool.getStatuses()
        broadcastControlEvent({ type: 'hosts', hosts: statuses })
        return json({ host: saved, hosts: statuses }, 201)
      }
      const hostDel = /^\/api\/hosts\/([^/]+)$/.exec(pathname)
      if (hostDel && request.method === 'DELETE') {
        const id = decodeURIComponent(hostDel[1]!)
        tunnels.stopTunnel(id)
        pool.removeHost(id)
        hostTokens.delete(id)
        store.removeHost(id)
        const statuses = await pool.getStatuses()
        broadcastControlEvent({ type: 'hosts', hosts: statuses })
        return json({ removed: id, hosts: statuses })
      }
      if (pathname === '/api/hosts/ssh-config' && request.method === 'GET') {
        return json({ hosts: discoverSshConfigHosts() })
      }

      // Unified sessions across all hosts
      if (pathname === '/api/terminal/sessions' && request.method === 'GET') {
        await ensureLocalReady()
        const sessions = await pool.listAllSessions()
        return json({ sessions })
      }
      if (pathname === '/api/terminal/sessions' && request.method === 'POST') {
        const body = await readBody(request)
        const targetHost = typeof body.hostId === 'string' && body.hostId ? body.hostId : hostId
        const bridge = await resolveBridge(targetHost)
        const session = await bridge.createSession({
          name: typeof body.name === 'string' ? body.name : undefined,
          cmd: typeof body.cmd === 'string' ? body.cmd : undefined,
          cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
          shell: typeof body.shell === 'string' ? body.shell : undefined,
          group: typeof body.group === 'string' ? body.group : undefined,
          tab_id: typeof body.tab_id === 'string' ? body.tab_id : undefined,
          restart_cmd: typeof body.restart_cmd === 'string' ? body.restart_cmd : undefined,
          cols: typeof body.cols === 'number' ? body.cols : 120,
          rows: typeof body.rows === 'number' ? body.rows : 36,
          env: body.env && typeof body.env === 'object' ? body.env as Record<string, string> : undefined,
        })
        return json({ session: { ...session, hostId: targetHost } }, 201)
      }
      if (pathname === '/api/terminal/sessions/prune' && request.method === 'POST') {
        const bridge = await resolveBridge(hostId)
        return json(await bridge.pruneSessions())
      }

      // Per-session operations
      const sessMatch = /^\/api\/terminal\/sessions\/([^/]+)(?:\/([^/]+))?$/.exec(pathname)
      if (sessMatch) {
        const sid = decodeURIComponent(sessMatch[1]!)
        const sub = sessMatch[2] || ''
        const bridge = await resolveBridge(hostId)

        if (!sub && request.method === 'GET') {
          return json({ session: { ...(await bridge.getSession(sid)), hostId } })
        }
        if (!sub && request.method === 'PATCH') {
          const body = await readBody(request)
          const session = await bridge.renameSession(sid, String(body.name || sid))
          return json({ session: { ...session, hostId } })
        }
        if (!sub && request.method === 'DELETE') {
          const force = url.searchParams.get('force') === '1'
          await bridge.killSession(sid, { force })
          return json({ killed: sid, hostId })
        }
        if (sub === 'meta' && request.method === 'POST') {
          const body = await readBody(request)
          const session = await bridge.setSessionMeta(sid, {
            group: typeof body.group === 'string' ? body.group : undefined,
            tab_id: typeof body.tab_id === 'string' ? body.tab_id : undefined,
            restart_cmd: typeof body.restart_cmd === 'string' ? body.restart_cmd : undefined,
          })
          return json({ session: { ...session, hostId } })
        }
        if (sub === 'duplicate' && request.method === 'POST') {
          const body = await readBody(request)
          const session = await bridge.duplicateSession(sid, typeof body.name === 'string' ? body.name : undefined)
          return json({ session: { ...session, hostId } }, 201)
        }
        if (sub === 'pin' && request.method === 'POST') {
          const body = await readBody(request)
          const session = await bridge.pinSession(sid, typeof body.pinned === 'boolean' ? body.pinned : undefined)
          return json({ session: { ...session, hostId } })
        }
        if (sub === 'restart' && request.method === 'POST') {
          const session = await bridge.restartSession(sid)
          return json({ session: { ...session, hostId } })
        }
        if (sub === 'signal' && request.method === 'POST') {
          const body = await readBody(request)
          const sig = String(body.signal || 'INT') as 'INT' | 'TERM' | 'HUP' | 'TSTP' | 'CONT'
          await bridge.signalSession(sid, sig)
          return json({ ok: true })
        }
        if (sub === 'clear' && request.method === 'POST') {
          const body = await readBody(request)
          await bridge.clearSession(sid, { reset: body.reset === true })
          return json({ ok: true })
        }
        if (sub === 'resize' && request.method === 'POST') {
          const body = await readBody(request)
          await bridge.resize(sid, Number(body.cols || 120), Number(body.rows || 36))
          return json({ ok: true })
        }
        if (sub === 'input' && request.method === 'POST') {
          const body = await readBody(request)
          await bridge.sendInput(sid, String(body.text ?? body.data ?? ''), { paste: body.paste === true })
          return json({ ok: true })
        }
        if (sub === 'key' && request.method === 'POST') {
          const body = await readBody(request)
          await bridge.sendKey(sid, String(body.key || 'enter'), {
            ctrl: body.ctrl === true,
            alt: body.alt === true,
            shift: body.shift === true,
            super: body.super === true,
          })
          return json({ ok: true })
        }
        if (sub === 'search' && request.method === 'GET') {
          const q = url.searchParams.get('q') || ''
          const limit = Number(url.searchParams.get('limit') || 50)
          return json(await bridge.searchSessionFull(sid, q, limit, true))
        }
        if (sub === 'scrollback' && request.method === 'GET') {
          const offset = Number(url.searchParams.get('offset') || 0)
          const limit = Number(url.searchParams.get('limit') || 120)
          return json(await bridge.getScrollback(sid, { offset, limit }))
        }
        if (sub === 'export' && request.method === 'GET') {
          const snap = await bridge.snapshot(sid, { format: 'plain', unwrap: true })
          return new Response(snap.content, {
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Disposition': `attachment; filename="den-${sid}.txt"`,
            },
          })
        }
      }

      // Theme sync (CSI ?997 light/dark) & UI prompt replies
      if (pathname === '/api/terminal/theme' && request.method === 'POST') {
        const body = await readBody(request)
        const scheme = body.scheme === 'light' ? 'light' : 'dark'
        for (const h of pool.listHostConfigs()) {
          const b = pool.getBridge(h.id)
          if (b) await b.setTheme(scheme).catch(() => {})
        }
        return json({ ok: true, scheme })
      }
      if (pathname === '/api/terminal/ui-reply' && request.method === 'POST') {
        const body = await readBody(request)
        const targetHost = typeof body.hostId === 'string' && body.hostId ? body.hostId : hostId
        const bridge = await resolveBridge(targetHost)
        await bridge.replyUiPrompt(String(body.prompt_id || ''), {
          cancelled: body.cancelled === true,
          value: typeof body.value === 'string' ? body.value : undefined,
          item_id: typeof body.item_id === 'string' ? body.item_id : undefined,
        })
        return json({ ok: true })
      }

      // Workspace save/restore & UI split-tree layout persistence
      if (pathname === '/api/terminal/workspace/save' && request.method === 'POST') {
        const bridge = await resolveBridge(hostId)
        return json(await bridge.saveWorkspace())
      }
      if (pathname === '/api/terminal/workspace/restore' && request.method === 'POST') {
        const bridge = await resolveBridge(hostId)
        return json(await bridge.restoreWorkspace())
      }
      if (pathname === '/api/workspace/layout' && request.method === 'GET') {
        return json({ layout: store.getLayout() })
      }
      if (pathname === '/api/workspace/layout' && request.method === 'POST') {
        const body = await readBody(request)
        store.saveLayout(body.layout && typeof body.layout === 'object' ? body.layout as Record<string, unknown> : null)
        return json({ ok: true })
      }
      if (pathname === '/api/snippets' && request.method === 'GET') {
        return json({ snippets: store.getSnippets() })
      }
      if (pathname === '/api/snippets' && request.method === 'POST') {
        const body = await readBody(request)
        const list = Array.isArray(body.snippets) ? body.snippets.map(String) : []
        return json({ snippets: store.saveSnippets(list) })
      }
      if (pathname === '/api/preferences' && request.method === 'GET') {
        return json({ preferences: store.getPreferences() })
      }
      if (pathname === '/api/preferences' && request.method === 'POST') {
        const body = await readBody(request)
        return json({ preferences: store.updatePreferences(body) })
      }

      // Drag-and-drop file upload / path formatting (local direct escape or remote SCP upload)
      if (pathname === '/api/upload' && request.method === 'POST') {
        const body = await readBody(request)
        const targetHost = typeof body.hostId === 'string' && body.hostId ? body.hostId : hostId
        const paths = Array.isArray(body.paths) ? body.paths.map(String).filter(Boolean) : []
        if (targetHost === 'local' && paths.length > 0) {
          return json({ paths, shellText: `${paths.map(shellEscape).join(' ')} ` })
        }
        // Remote SSH host: stage files with `scp` into /tmp/den-uploads/
        const savedHost = store.listHosts().find(h => h.id === targetHost)
        if (savedHost?.kind === 'ssh' && savedHost.sshTarget && paths.length > 0) {
          const safeTarget = validateSshTarget(savedHost.sshTarget)
          const uploaded: string[] = []
          for (const localPath of paths) {
            if (!existsSync(localPath)) continue
            const remotePath = `/tmp/den-upload-${Date.now()}-${basename(localPath).replace(/[^a-zA-Z0-9._-]/g, '_')}`
            const proc = Bun.spawn(['scp', '-o', 'BatchMode=yes', '--', localPath, `${safeTarget}:${remotePath}`], {
              stdin: 'ignore',
              stdout: 'ignore',
              stderr: 'pipe',
            })
            if (await proc.exited === 0) uploaded.push(remotePath)
          }
          return json({ paths: uploaded, shellText: uploaded.length ? `${uploaded.map(shellEscape).join(' ')} ` : '' })
        }
        // Web browser File base64 upload fallback (bounded at 16 MB raw / ~22 MB base64)
        if (typeof body.filename === 'string' && typeof body.base64 === 'string') {
          if (body.base64.length > 22 * 1024 * 1024) {
            return json({ error: 'Upload exceeds 16 MB limit' }, 413)
          }
          const uploadDir = join(dataDir, 'uploads')
          mkdirSync(uploadDir, { recursive: true, mode: 0o700 })
          const safeName = basename(body.filename).replace(/[^a-zA-Z0-9._-]/g, '_') || 'upload.bin'
          const dest = join(uploadDir, `${Date.now()}-${safeName}`)
          writeFileSync(dest, Buffer.from(body.base64, 'base64'), { mode: 0o600 })
          return json({ paths: [dest], shellText: `${shellEscape(dest)} ` })
        }
        return json({ paths: [], shellText: '' })
      }

      // Mobile / LAN / Tailscale pairing payload + QR SVG
      if (pathname === '/api/pair' && request.method === 'GET') {
        const lanIp = detectLanIp()
        const tailscaleIp = detectTailscaleIp()
        const port = url.port || '47921'
        const webUrl = `http://${lanIp}:${port}`
        const tailscaleUrl = tailscaleIp ? `http://${tailscaleIp}:${port}` : null
        const deepLink = `den://pair?host=${encodeURIComponent(tailscaleIp || lanIp)}&port=7878&name=${encodeURIComponent(hostname().replace(/\.local$/, ''))}`
        const qrMatrix = buildPairingMatrix(deepLink)
        return json({
          host: hostname().replace(/\.local$/, ''),
          lanIp,
          webUrl,
          tailscaleUrl,
          deepLink,
          mdnsService: '_den._tcp',
          qrMatrix,
          qrSvg: buildPairingBadgeSvg(qrMatrix),
        })
      }

      return json({ error: 'Not Found', path: pathname }, 404)
    }
    catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 500)
    }
  }

  const handler = Object.assign(handleRequest, { websocket })

  return {
    handler,
    websocket,
    pool,
    store,
    tunnels,
    dispose() {
      for (const ws of eventClients) {
        try { ws.close() } catch {}
      }
      eventClients.clear()
      tunnels.dispose()
      pool.dispose()
    },
  }
}

const singleton = createDenNativeAgent({ autoStartDend: true })
export default singleton.handler
export const websocket = singleton.websocket
export const denAgent = singleton
