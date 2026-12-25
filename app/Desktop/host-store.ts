import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'

export interface SavedHostRecord {
  id: string
  label: string
  kind: 'local' | 'tcp' | 'ssh' | 'bonjour' | 'tailscale'
  host?: string
  port?: number
  sshTarget?: string
  remotePort?: number
  socketPath?: string
  autoConnect?: boolean
  createdAt: string
}

export interface PersistedWorkspaceData {
  version: 1
  hosts: SavedHostRecord[]
  snippets: string[]
  layout: Record<string, unknown> | null
  preferences: {
    autoStartDend: boolean
    restoreOnLaunch: boolean
    notifyBlocked: boolean
    notifyDone: boolean
    notifyBell: boolean
    confirmMultilinePaste: boolean
    optionAsMeta: 'none' | 'left' | 'right' | 'both'
    cursorStyle: 'block' | 'bar' | 'underline'
    notificationsEnabled: boolean
    activityModeDefault: boolean
    fontFamily: string
    fontSize: number
  }
}

const DEFAULT_PREFERENCES: PersistedWorkspaceData['preferences'] = {
  autoStartDend: true,
  restoreOnLaunch: true,
  notifyBlocked: true,
  notifyDone: true,
  notifyBell: false,
  confirmMultilinePaste: true,
  optionAsMeta: 'left',
  cursorStyle: 'block',
  notificationsEnabled: true,
  activityModeDefault: false,
  fontFamily: 'SF Mono',
  fontSize: 13,
}

const DEFAULT_SNIPPETS = [
  'git status -sb',
  'git diff --stat',
  'den session ls',
  'bun test',
  'zig build',
  'clear',
]

export function defaultDenDataDir(): string {
  const fromEnv = process.env.STACKS_DESKTOP_DATA_DIR?.trim()
  if (fromEnv) return fromEnv
  const home = homedir()
  if (process.platform === 'darwin')
    return join(home, 'Library', 'Application Support', 'Den')
  return join(home, '.local', 'share', 'den-app')
}

/**
 * Atomic, 0600-permission JSON store for saved remote host definitions (zero
 * secrets — auth tokens are stored in macOS Keychain), workspace split trees,
 * snippets, and user preferences.
 */
export class DenHostStore {
  readonly filePath: string
  private data: PersistedWorkspaceData

  constructor(dataDir: string = defaultDenDataDir()) {
    this.filePath = join(dataDir, 'store.json')
    this.data = this.load()
  }

  private load(): PersistedWorkspaceData {
    if (!existsSync(this.filePath)) {
      return {
        version: 1,
        hosts: [],
        snippets: [...DEFAULT_SNIPPETS],
        layout: null,
        preferences: { ...DEFAULT_PREFERENCES },
      }
    }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PersistedWorkspaceData>
      return {
        version: 1,
        hosts: Array.isArray(raw.hosts) ? raw.hosts.filter(h => h && typeof h.id === 'string' && h.id !== 'local') : [],
        snippets: Array.isArray(raw.snippets) && raw.snippets.length ? raw.snippets.map(String) : [...DEFAULT_SNIPPETS],
        layout: raw.layout && typeof raw.layout === 'object' ? raw.layout : null,
        preferences: { ...DEFAULT_PREFERENCES, ...(raw.preferences ?? {}) },
      }
    }
    catch {
      return {
        version: 1,
        hosts: [],
        snippets: [...DEFAULT_SNIPPETS],
        layout: null,
        preferences: { ...DEFAULT_PREFERENCES },
      }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 })
    const tmp = `${this.filePath}.tmp`
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 })
    try { chmodSync(tmp, 0o600) } catch {}
    renameSync(tmp, this.filePath)
  }

  listHosts(): SavedHostRecord[] {
    return [...this.data.hosts]
  }

  upsertHost(record: Omit<SavedHostRecord, 'createdAt'> & { createdAt?: string }): SavedHostRecord {
    const cleanId = record.id.trim().replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64)
    if (!cleanId || cleanId === 'local') throw new Error('Invalid host id')
    const next: SavedHostRecord = {
      id: cleanId,
      label: (record.label || cleanId).trim().slice(0, 80),
      kind: record.kind,
      ...(record.host ? { host: record.host.trim() } : {}),
      ...(typeof record.port === 'number' && record.port > 0 ? { port: Math.round(record.port) } : {}),
      ...(record.sshTarget ? { sshTarget: record.sshTarget.trim() } : {}),
      ...(typeof record.remotePort === 'number' && record.remotePort > 0 ? { remotePort: Math.round(record.remotePort) } : {}),
      ...(record.socketPath ? { socketPath: record.socketPath.trim() } : {}),
      autoConnect: record.autoConnect !== false,
      createdAt: record.createdAt || new Date().toISOString(),
    }
    const idx = this.data.hosts.findIndex(h => h.id === cleanId)
    if (idx >= 0) this.data.hosts[idx] = next
    else this.data.hosts.push(next)
    this.save()
    return next
  }

  removeHost(id: string): boolean {
    const before = this.data.hosts.length
    this.data.hosts = this.data.hosts.filter(h => h.id !== id)
    if (this.data.hosts.length !== before) {
      this.save()
      return true
    }
    return false
  }

  getLayout(): Record<string, unknown> | null {
    return this.data.layout
  }

  saveLayout(layout: Record<string, unknown> | null): void {
    this.data.layout = layout
    this.save()
  }

  getSnippets(): string[] {
    return [...this.data.snippets]
  }

  saveSnippets(snippets: string[]): string[] {
    this.data.snippets = snippets.map(s => s.trim()).filter(Boolean).slice(0, 100)
    this.save()
    return this.getSnippets()
  }

  getPreferences(): PersistedWorkspaceData['preferences'] {
    return { ...this.data.preferences }
  }

  updatePreferences(patch: Partial<PersistedWorkspaceData['preferences']>): PersistedWorkspaceData['preferences'] {
    this.data.preferences = { ...this.data.preferences, ...patch }
    this.save()
    return this.getPreferences()
  }
}
