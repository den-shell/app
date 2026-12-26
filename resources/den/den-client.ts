import type { WorkspaceLayout, WorkspaceTab } from './split-tree'
import {
  fetchWsToken,
  getAppOrigin,
  sendNativeNotification,
  setDockBadge,
  setTrayStatus,
  toWsOrigin,
} from './platform-bridge'

export type ActivityBucketKey = 'waiting' | 'failed' | 'working' | 'done' | 'idle'

export interface DenSessionInfo {
  id: string
  hostId: string
  name: string
  title?: string
  cwd?: string
  cols: number
  rows: number
  alive: boolean
  exit_code?: number | null
  pinned?: boolean
  group?: string
  tab_id?: string
  restart_cmd?: string
  status?: string
  progress?: number | null
  progress_state?: number
  progress_value?: number
  preview?: string
  updated_at?: number
  created_at?: number
  clients?: number
}

export interface DenHostStatus {
  id: string
  label: string
  kind: 'local' | 'tcp' | 'tailscale' | 'ssh' | 'bonjour'
  connected: boolean
  host?: string
  port?: number
  sessionCount?: number
  error?: string
  health?: {
    version?: string
    sessions?: number
    uptime_s?: number
  } | null
}

export interface DenSavedHost {
  id: string
  label: string
  kind: 'local' | 'tcp' | 'tailscale' | 'ssh' | 'bonjour'
  host?: string
  port?: number
  sshTarget?: string
  remotePort?: number
  autoConnect?: boolean
}

export interface DenSshConfigHost {
  alias: string
  hostName?: string
  user?: string
  port?: number
}

export interface DenPendingPrompt {
  prompt_id: string
  hostId: string
  session_id?: string
  kind: 'input' | 'pick'
  title: string
  placeholder?: string
  default_value?: string
  items?: Array<{ id: string, label: string, detail?: string }>
}

export interface DenPairInfo {
  host: string
  lanIp: string
  webUrl: string
  tailscaleUrl: string | null
  deepLink: string
  mdnsService: string
  qrMatrix?: number[][]
  qrSvg: string
}

export interface DenPreferences {
  fontFamily: string
  fontSize: number
  optionAsMeta: 'left' | 'both' | 'none'
  cursorStyle: 'block' | 'bar' | 'underline'
  confirmMultilinePaste: boolean
  autoStartDend: boolean
  restoreOnLaunch: boolean
  notificationsEnabled: boolean
  activityModeDefault: boolean
}

export interface DenSearchMatch {
  line: number
  col: number
  text: string
}

export interface DenSharedActions {
  newSession: (hostOverride?: string) => void | Promise<void>
  selectSession: (session: DenSessionInfo) => void
  selectHost: (id: string) => void
  setActivityMode: (v: boolean) => void
  openPalette: () => void
  closePalette: () => void
  openHosts: () => void
  closeHosts: () => void
  openPair: () => void | Promise<void>
  closePair: () => void
  openSettings: (pane?: string) => void
  openShortcuts: () => void
  closeShortcuts: () => void
  splitPane: (paneId: string | undefined, orientation: 'horizontal' | 'vertical') => void | Promise<void>
  closePane: (paneId?: string) => void
  focusPane: (paneId?: string) => void
  toggleZoom: (paneId?: string) => void
  equalizeSplits: () => void
  nudgeSplitRatio: (delta: number) => void
  duplicateSession: (session: DenSessionInfo) => Promise<void>
  pinSession: (session: DenSessionInfo) => Promise<void>
  restartSession: (session: DenSessionInfo) => Promise<void>
  killSession: (session: DenSessionInfo) => Promise<void>
  signalSession: (hostId: string, sessionId: string, sig: 'INT' | 'TERM') => Promise<void>
  exportTranscript: (hostId: string, sessionId: string) => void
  closeFind: () => void
  searchPaneMatches: (hostId: string, sessionId: string, q: string) => Promise<DenSearchMatch[]>
  pasteToPane: (hostId: string, sessionId: string, text: string) => void
  dropFilesOnPane: (hostId: string, sessionId: string, paths: string[]) => Promise<void>
  addHost: (payload: Partial<DenSavedHost> & { token?: string }) => Promise<void>
  removeHost: (id: string) => Promise<void>
  connectBonjour: (bh: { name: string, host: string, port: number }) => Promise<void>
  replyPrompt: (reply: { cancelled?: boolean, value?: string, item_id?: string }) => Promise<void>
  sendMobileKey: (key: string, mods?: { ctrl?: boolean, alt?: boolean, shift?: boolean, super?: boolean }) => void
  sendMobileText: (text: string) => void
}

export const DEN_SHORTCUT_GROUPS: ReadonlyArray<{ title: string, items: ReadonlyArray<{ keys: string, label: string }> }> = [
  {
    title: 'Sessions & Tabs',
    items: [
      { keys: '⌘T', label: 'New Den session tab' },
      { keys: '⌘W', label: 'Close active pane or tab' },
      { keys: '⌘1 – ⌘9', label: 'Jump to tab 1–9 (hold ⌘ to preview)' },
      { keys: '⌘⇧[ / ⌘⇧]', label: 'Move active tab left / right' },
      { keys: 'Double-click tab', label: 'Rename active tab & session' },
      { keys: '⌘N', label: 'Open synced new window' },
    ],
  },
  {
    title: 'Split Panes & Broadcast',
    items: [
      { keys: '⌘D / ⇧⌘D', label: 'Split pane right / down' },
      { keys: '⌘⇧↩', label: 'Toggle zoom active pane' },
      { keys: '⌘[ / ⌘]', label: 'Focus previous / next pane' },
      { keys: '⌥⌘← / ⌥⌘→', label: 'Narrow / widen split pane (or drag divider)' },
      { keys: '⌥⌘I', label: 'Toggle Broadcast Input to all panes in tab' },
    ],
  },
  {
    title: 'Search, Activity & Workspace',
    items: [
      { keys: '⌘K', label: 'Command Palette (commands, sessions, snippets)' },
      { keys: '⌘.', label: 'Toggle Activity Mode (OSC 7501 / 9;4)' },
      { keys: '⌘F', label: 'Find in terminal scrollback (Prev / Next)' },
      { keys: '⇧⌘K', label: 'Clear terminal scrollback' },
      { keys: '⌘S / ⇧⌘R', label: 'Save / Restore dend workspace snapshot' },
      { keys: '⌘, / ⌘/', label: 'Settings & 41 Themes / Shortcut Cheatsheet' },
    ],
  },
]

export interface DenCommandItem {
  id: string
  title: string
  subtitle?: string
  shortcut?: string
  category: 'Session' | 'Layout' | 'Host' | 'View' | 'Workspace' | 'Snippet'
  run: () => void | Promise<void>
}

export interface DenActivityGroup {
  key: ActivityBucketKey
  label: string
  accent: string
  sessions: DenSessionInfo[]
}

export const ACTIVITY_BUCKET_META: ReadonlyArray<{ key: ActivityBucketKey, label: string, accent: string }> = [
  { key: 'waiting', label: 'Waiting on you', accent: '#f59e0b' },
  { key: 'failed', label: 'Failed', accent: '#ef4444' },
  { key: 'working', label: 'Working', accent: '#3b82f6' },
  { key: 'done', label: 'Done', accent: '#10b981' },
  { key: 'idle', label: 'Idle', accent: '#71717a' },
]

/** Classify a Den session into Rex-style Activity Mode priority buckets using OSC 7501 & OSC 9;4 signals. */
export function classifyActivity(session: DenSessionInfo): ActivityBucketKey {
  const status = (session.status || '').toLowerCase()
  if (status === 'waiting' || status === 'input' || status === 'attention' || status === 'needs_input' || session.progress_state === 4) {
    return 'waiting'
  }
  if (status === 'failed' || status === 'error' || session.progress_state === 2 || (!session.alive && typeof session.exit_code === 'number' && session.exit_code !== 0)) {
    return 'failed'
  }
  if (status === 'working' || status === 'running' || status === 'busy' || session.progress_state === 1 || session.progress_state === 3 || (typeof session.progress === 'number' && session.progress > 0 && session.progress < 100)) {
    return 'working'
  }
  if (status === 'done' || status === 'complete' || status === 'completed' || status === 'success' || session.progress === 100 || (!session.alive && session.exit_code === 0)) {
    return 'done'
  }
  return 'idle'
}

export function activityColorFor(session: DenSessionInfo): string {
  const bucket = classifyActivity(session)
  return ACTIVITY_BUCKET_META.find(m => m.key === bucket)?.accent ?? '#71717a'
}

export function activityLabelFor(session: DenSessionInfo): string {
  const bucket = classifyActivity(session)
  if (bucket === 'working' && typeof session.progress === 'number' && session.progress >= 0) {
    return `Working · ${Math.round(session.progress)}%`
  }
  if (bucket === 'failed' && typeof session.exit_code === 'number' && session.exit_code !== 0) {
    return `Exit ${session.exit_code}`
  }
  return ACTIVITY_BUCKET_META.find(m => m.key === bucket)?.label ?? 'Idle'
}

export function groupSessionsByActivity(sessions: DenSessionInfo[]): DenActivityGroup[] {
  const map = new Map<ActivityBucketKey, DenSessionInfo[]>()
  for (const meta of ACTIVITY_BUCKET_META) map.set(meta.key, [])
  for (const s of sessions) {
    map.get(classifyActivity(s))!.push(s)
  }
  return ACTIVITY_BUCKET_META
    .map(meta => ({
      ...meta,
      sessions: (map.get(meta.key) ?? []).sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    }))
    .filter(g => g.sessions.length > 0)
}

export function countAttentionSessions(sessions: DenSessionInfo[]): number {
  let count = 0
  for (const s of sessions) {
    const b = classifyActivity(s)
    if (b === 'waiting' || b === 'failed') count += 1
  }
  return count
}

/** Sync Dock badge & menu bar tray status from live session activity. */
export function syncDesktopIndicators(sessions: DenSessionInfo[], previous?: Map<string, ActivityBucketKey>, notify = true): Map<string, ActivityBucketKey> {
  const next = new Map<string, ActivityBucketKey>()
  let waiting = 0
  let failed = 0
  let working = 0

  for (const s of sessions) {
    const key = `${s.hostId}:${s.id}`
    const bucket = classifyActivity(s)
    next.set(key, bucket)
    if (bucket === 'waiting') waiting += 1
    else if (bucket === 'failed') failed += 1
    else if (bucket === 'working') working += 1

    if (notify && previous) {
      const prev = previous.get(key)
      if (prev && prev !== bucket) {
        if (bucket === 'waiting') {
          sendNativeNotification(`Den · ${s.name || s.id}`, 'Session is waiting for your input.')
        }
        else if (bucket === 'failed') {
          sendNativeNotification(`Den · ${s.name || s.id}`, `Command failed${typeof s.exit_code === 'number' ? ` (exit ${s.exit_code})` : ''}.`)
        }
        else if (bucket === 'done' && prev === 'working') {
          sendNativeNotification(`Den · ${s.name || s.id}`, 'Background task completed.')
        }
      }
    }
  }

  const badge = waiting + failed
  setDockBadge(badge)
  setTrayStatus({
    title: badge > 0 ? `${badge}` : (working > 0 ? `${working}` : ''),
    symbol: badge > 0 ? 'exclamationmark.bubble.fill' : 'terminal.fill',
    tooltip: `Den — ${sessions.length} session${sessions.length === 1 ? '' : 's'}${waiting ? `, ${waiting} waiting` : ''}${working ? `, ${working} working` : ''}`,
  })
  return next
}

/** Fuzzy subsequence matcher for the ⌘K Command Palette & ui-pick prompts. */
export function fuzzyScore(haystack: string, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const h = haystack.toLowerCase()
  if (h === q) return 1000
  if (h.startsWith(q)) return 600 - (h.length - q.length)
  const idx = h.indexOf(q)
  if (idx >= 0) return 400 - idx * 2
  let qi = 0
  let score = 0
  let streak = 0
  for (let i = 0; i < h.length && qi < q.length; i++) {
    if (h[i] === q[qi]) {
      qi += 1
      streak += 1
      score += 10 + streak * 4
    }
    else {
      streak = 0
    }
  }
  return qi === q.length ? score : -1
}

export function filterCommands(commands: DenCommandItem[], query: string): DenCommandItem[] {
  if (!query.trim()) return commands
  return commands
    .map(item => ({
      item,
      score: Math.max(
        fuzzyScore(item.title, query),
        fuzzyScore(item.subtitle ?? '', query) - 10,
        fuzzyScore(item.category, query) - 20,
      ),
    }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(x => x.item)
}

export function shortCwd(cwd?: string): string {
  if (!cwd) return '~'
  return cwd.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~')
}

let resolvedWsOrigin = ''
let resolvedWsToken = ''

export function setResolvedWsOrigin(origin: string): void {
  if (origin && /^wss?:\/\//i.test(origin)) resolvedWsOrigin = origin.replace(/\/+$/, '')
}

export function setResolvedWsToken(token: string): void {
  if (token) resolvedWsToken = token
}

export function terminalWsEndpoint(hostId: string, sessionId: string, wsToken?: string): string {
  const base = resolvedWsOrigin || toWsOrigin(getAppOrigin())
  const tok = wsToken || resolvedWsToken
  const params = new URLSearchParams({
    hostId: hostId || 'local',
    format: 'runs',
    diff: '1',
  })
  if (tok) params.set('token', tok)
  return `${base}/ws/terminal/${encodeURIComponent(sessionId)}?${params.toString()}`
}

export function eventsWsEndpoint(wsToken?: string): string {
  const base = resolvedWsOrigin || toWsOrigin(getAppOrigin())
  const tok = wsToken || resolvedWsToken
  return tok ? `${base}/ws/events?token=${encodeURIComponent(tok)}` : `${base}/ws/events`
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(text || `HTTP ${res.status}`)
  }
  return await res.json() as T
}

export const denApi = {
  status: () => apiJson<{ ok: boolean, socketPath: string, dendBinary: string | null, defaultShell: string, hosts: DenHostStatus[], wsOrigin?: string, wsToken?: string }>('/api/desktop/status'),
  listHosts: () => apiJson<{ hosts: DenHostStatus[], saved: DenSavedHost[], sshConfig: DenSshConfigHost[] }>('/api/hosts'),
  upsertHost: (payload: Partial<DenSavedHost> & { token?: string }) =>
    apiJson<{ host: DenSavedHost, hosts: DenHostStatus[] }>('/api/hosts', { method: 'POST', body: JSON.stringify(payload) }),
  removeHost: (id: string) =>
    apiJson<{ removed: string, hosts: DenHostStatus[] }>(`/api/hosts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listSessions: () => apiJson<{ sessions: DenSessionInfo[] }>('/api/terminal/sessions'),
  createSession: (opts: { hostId?: string, name?: string, cmd?: string, cwd?: string, group?: string, tab_id?: string, cols?: number, rows?: number } = {}) =>
    apiJson<{ session: DenSessionInfo }>('/api/terminal/sessions', { method: 'POST', body: JSON.stringify(opts) }),
  renameSession: (hostId: string, id: string, name: string) =>
    apiJson<{ session: DenSessionInfo }>(`/api/terminal/sessions/${encodeURIComponent(id)}?hostId=${encodeURIComponent(hostId)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  killSession: (hostId: string, id: string, force = false) =>
    apiJson<{ killed: string }>(`/api/terminal/sessions/${encodeURIComponent(id)}?hostId=${encodeURIComponent(hostId)}${force ? '&force=1' : ''}`, { method: 'DELETE' }),
  duplicateSession: (hostId: string, id: string, name?: string) =>
    apiJson<{ session: DenSessionInfo }>(`/api/terminal/sessions/${encodeURIComponent(id)}/duplicate?hostId=${encodeURIComponent(hostId)}`, { method: 'POST', body: JSON.stringify({ name }) }),
  pinSession: (hostId: string, id: string, pinned?: boolean) =>
    apiJson<{ session: DenSessionInfo }>(`/api/terminal/sessions/${encodeURIComponent(id)}/pin?hostId=${encodeURIComponent(hostId)}`, { method: 'POST', body: JSON.stringify({ pinned }) }),
  restartSession: (hostId: string, id: string) =>
    apiJson<{ session: DenSessionInfo }>(`/api/terminal/sessions/${encodeURIComponent(id)}/restart?hostId=${encodeURIComponent(hostId)}`, { method: 'POST', body: '{}' }),
  clearSession: (hostId: string, id: string, reset = false) =>
    apiJson<{ ok: boolean }>(`/api/terminal/sessions/${encodeURIComponent(id)}/clear?hostId=${encodeURIComponent(hostId)}`, { method: 'POST', body: JSON.stringify({ reset }) }),
  signalSession: (hostId: string, id: string, signal: 'INT' | 'TERM' | 'HUP' | 'TSTP' | 'CONT') =>
    apiJson<{ ok: boolean }>(`/api/terminal/sessions/${encodeURIComponent(id)}/signal?hostId=${encodeURIComponent(hostId)}`, { method: 'POST', body: JSON.stringify({ signal }) }),
  sendInput: (hostId: string, id: string, text: string, paste = false) =>
    apiJson<{ ok: boolean }>(`/api/terminal/sessions/${encodeURIComponent(id)}/input?hostId=${encodeURIComponent(hostId)}`, { method: 'POST', body: JSON.stringify({ text, paste }) }),
  sendKey: (hostId: string, id: string, key: string, mods?: { ctrl?: boolean, alt?: boolean, shift?: boolean, super?: boolean }) =>
    apiJson<{ ok: boolean }>(`/api/terminal/sessions/${encodeURIComponent(id)}/key?hostId=${encodeURIComponent(hostId)}`, { method: 'POST', body: JSON.stringify({ key, ...mods }) }),
  searchSession: (hostId: string, id: string, q: string) =>
    apiJson<{ matches: Array<{ line: number, col: number, text: string }> }>(`/api/terminal/sessions/${encodeURIComponent(id)}/search?hostId=${encodeURIComponent(hostId)}&q=${encodeURIComponent(q)}`),
  setThemeScheme: (scheme: 'light' | 'dark') =>
    apiJson<{ ok: boolean }>('/api/terminal/theme', { method: 'POST', body: JSON.stringify({ scheme }) }),
  replyUiPrompt: (payload: { hostId?: string, prompt_id: string, cancelled?: boolean, value?: string, item_id?: string }) =>
    apiJson<{ ok: boolean }>('/api/terminal/ui-reply', { method: 'POST', body: JSON.stringify(payload) }),
  saveWorkspace: () => apiJson<Record<string, unknown>>('/api/terminal/workspace/save', { method: 'POST', body: '{}' }),
  restoreWorkspace: () => apiJson<Record<string, unknown>>('/api/terminal/workspace/restore', { method: 'POST', body: '{}' }),
  getLayout: () => apiJson<{ layout: WorkspaceLayout | null }>('/api/workspace/layout'),
  saveLayout: (layout: WorkspaceLayout) => apiJson<{ ok: boolean }>('/api/workspace/layout', { method: 'POST', body: JSON.stringify({ layout }) }),
  getSnippets: () => apiJson<{ snippets: string[] }>('/api/snippets'),
  saveSnippets: (snippets: string[]) => apiJson<{ snippets: string[] }>('/api/snippets', { method: 'POST', body: JSON.stringify({ snippets }) }),
  getPreferences: () => apiJson<{ preferences: DenPreferences }>('/api/preferences'),
  updatePreferences: (patch: Partial<DenPreferences>) =>
    apiJson<{ preferences: DenPreferences }>('/api/preferences', { method: 'POST', body: JSON.stringify(patch) }),
  uploadFiles: (payload: { hostId?: string, paths?: string[], filename?: string, base64?: string }) =>
    apiJson<{ paths: string[], shellText: string }>('/api/upload', { method: 'POST', body: JSON.stringify(payload) }),
  getPairInfo: () => apiJson<DenPairInfo>('/api/pair'),
}

/** Connect to /ws/events with automatic backoff reconnect. */
export function connectDenEvents(handlers: {
  onInit?: (sessions: DenSessionInfo[], hosts: DenHostStatus[]) => void
  onEvent?: (event: Record<string, any>) => void
  onPrompt?: (prompt: DenPendingPrompt) => void
  onStatus?: (connected: boolean) => void
}): () => void {
  let closed = false
  let ws: WebSocket | null = null
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  async function open() {
    if (closed || typeof WebSocket === 'undefined') return
    const token = (await fetchWsToken()) || resolvedWsToken
    if (closed) return
    try {
      ws = new WebSocket(eventsWsEndpoint(token))
      ws.onopen = () => {
        attempt = 0
        handlers.onStatus?.(true)
      }
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, any>
          if (msg.type === 'init') {
            handlers.onInit?.(msg.sessions ?? [], msg.hosts ?? [])
            return
          }
          if (msg.type === 'ui_prompt' && typeof msg.prompt_id === 'string') {
            handlers.onPrompt?.({
              prompt_id: msg.prompt_id,
              hostId: String(msg.hostId || 'local'),
              session_id: typeof msg.session_id === 'string' ? msg.session_id : undefined,
              kind: msg.kind === 'pick' ? 'pick' : 'input',
              title: String(msg.title || 'Den Prompt'),
              placeholder: typeof msg.placeholder === 'string' ? msg.placeholder : undefined,
              default_value: typeof msg.default_value === 'string' ? msg.default_value : undefined,
              items: Array.isArray(msg.items) ? msg.items : undefined,
            })
            return
          }
          handlers.onEvent?.(msg)
        }
        catch {}
      }
      ws.onclose = () => {
        handlers.onStatus?.(false)
        ws = null
        if (!closed) {
          const delay = Math.min(8000, 400 * 2 ** Math.min(attempt, 4))
          attempt += 1
          timer = setTimeout(open, delay)
        }
      }
      ws.onerror = () => {
        try { ws?.close() } catch {}
      }
    }
    catch {
      if (!closed) {
        timer = setTimeout(open, 1500)
      }
    }
  }

  void open()

  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    try { ws?.close() } catch {}
    ws = null
  }
}

export function buildDenAppMenus(viewItems: ReadonlyArray<object> = []): Array<Record<string, unknown>> {
  return [
    {
      label: 'File',
      items: [
        { id: 'session:new', label: 'New Session Tab', shortcut: 'Cmd+T' },
        { id: 'window:new', label: 'New Window', shortcut: 'Cmd+N' },
        { id: 'sep-file-1', label: '', separator: true },
        { id: 'pane:split-v', label: 'Split Pane Right', shortcut: 'Cmd+D' },
        { id: 'pane:split-h', label: 'Split Pane Down', shortcut: 'Cmd+Shift+D' },
        { id: 'pane:zoom', label: 'Toggle Zoom Pane', shortcut: 'Cmd+Shift+Enter' },
        { id: 'pane:equalize', label: 'Equalize Splits' },
        { id: 'sep-file-2', label: '', separator: true },
        { id: 'pane:close', label: 'Close Pane / Tab', shortcut: 'Cmd+W' },
        { id: 'sep-file-3', label: '', separator: true },
        { id: 'workspace:save', label: 'Save Workspace', shortcut: 'Cmd+S' },
        { id: 'workspace:restore', label: 'Restore Workspace', shortcut: 'Cmd+Shift+R' },
      ],
    },
    {
      label: 'Session',
      items: [
        { id: 'palette:open', label: 'Command Palette…', shortcut: 'Cmd+K' },
        { id: 'view:activity', label: 'Toggle Activity Mode', shortcut: 'Cmd+.' },
        { id: 'pane:find', label: 'Find in Terminal…', shortcut: 'Cmd+F' },
        { id: 'pane:broadcast', label: 'Toggle Broadcast Input', shortcut: 'Cmd+Alt+I' },
        { id: 'sep-sess-1', label: '', separator: true },
        { id: 'session:clear', label: 'Clear Scrollback', shortcut: 'Cmd+Shift+K' },
        { id: 'session:export', label: 'Export Transcript…' },
        { id: 'session:restart', label: 'Restart Session' },
        { id: 'session:pin', label: 'Pin / Unpin Session' },
        { id: 'sep-sess-2', label: '', separator: true },
        { id: 'host:add', label: 'Connect Host…' },
        { id: 'pair:open', label: 'Pair Mobile Device…' },
      ],
    },
    {
      label: 'View',
      items: [
        { id: 'font:larger', label: 'Bigger Text', shortcut: 'Cmd+=' },
        { id: 'font:smaller', label: 'Smaller Text', shortcut: 'Cmd+-' },
        { id: 'font:reset', label: 'Actual Size', shortcut: 'Cmd+0' },
        { id: 'sep-view-1', label: '', separator: true },
        { id: 'pane:next', label: 'Next Pane', shortcut: 'Cmd+]' },
        { id: 'pane:prev', label: 'Previous Pane', shortcut: 'Cmd+[' },
        { id: 'tab:move-left', label: 'Move Tab Left', shortcut: 'Cmd+Shift+[' },
        { id: 'tab:move-right', label: 'Move Tab Right', shortcut: 'Cmd+Shift+]' },
        { id: 'sep-view-2', label: '', separator: true },
        ...viewItems,
      ],
    },
    {
      label: 'Den',
      items: [
        { id: 'settings:open', label: 'Settings…', shortcut: 'Cmd+,' },
        { id: 'shortcuts:open', label: 'Keyboard Shortcuts…', shortcut: 'Cmd+/' },
      ],
    },
  ]
}

export function activeTabFrom(layout: WorkspaceLayout): WorkspaceTab {
  return layout.tabs.find(t => t.id === layout.activeTabId) ?? layout.tabs[0]!
}
