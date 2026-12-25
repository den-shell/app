import type { DesktopScheme } from '@stacksjs/stx/native/desktop'

export interface BonjourHost {
  name: string
  host: string
  port: number
  type?: string
}

function craftHandle(): Record<string, any> | null {
  return (globalThis as Record<string, any>).craft ?? null
}

function nativeBridge(): Record<string, any> | null {
  return (globalThis as Record<string, any>).__stxNativeBridge ?? null
}

export function isNativeDesktop(): boolean {
  return nativeBridge()?.platform === 'macos'
}

export function isNativeMobile(): boolean {
  const p = nativeBridge()?.platform
  return p === 'ios' || p === 'android'
}

export function getAppOrigin(): string {
  const fromBridge = String(nativeBridge()?.appURL ?? '').trim()
  if (fromBridge) return fromBridge.replace(/\/+$/, '')
  if (typeof location !== 'undefined' && location.origin && location.origin !== 'null')
    return location.origin.replace(/\/+$/, '')
  return 'http://127.0.0.1:47921'
}

export function toWsOrigin(httpOrigin: string = getAppOrigin()): string {
  return httpOrigin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
}

export function readStorage(key: string): string | null {
  try {
    const craft = craftHandle()
    if (typeof craft?.storage?.getSync === 'function') {
      const v = craft.storage.getSync(key)
      if (typeof v === 'string' && v.length > 0) return v
      if (v && typeof v === 'object') return JSON.stringify(v)
    }
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key)
  }
  catch {}
  return null
}

export function writeStorage(key: string, value: string): void {
  try {
    const craft = craftHandle()
    if (typeof craft?.storage?.setSync === 'function') craft.storage.setSync(key, value)
    else if (typeof craft?.storage?.set === 'function') craft.storage.set(key, value)
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  }
  catch {}
}

/** Store remote host tokens in macOS/iOS Keychain (never plaintext JSON); sessionStorage on Web. */
export async function readSecret(key: string): Promise<string | null> {
  try {
    const craft = craftHandle()
    if (typeof craft?.secureStorage?.getSync === 'function')
      return craft.secureStorage.getSync(key) ?? null
    if (typeof craft?.secureStorage?.get === 'function')
      return (await craft.secureStorage.get(key)) ?? null
    if (typeof sessionStorage !== 'undefined') return sessionStorage.getItem(key)
  }
  catch {}
  return null
}

export async function writeSecret(key: string, value: string): Promise<void> {
  try {
    const craft = craftHandle()
    if (typeof craft?.secureStorage?.set === 'function') {
      await craft.secureStorage.set(key, value)
      return
    }
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, value)
  }
  catch {}
}

export function currentColorScheme(): DesktopScheme {
  try {
    const craft = craftHandle()
    const s = craft?.appearance?.colorScheme?.()
      ?? craft?.desktop?.appearance?.scheme?.()
      ?? nativeBridge()?.colorScheme
    if (s === 'dark' || s === 'light') return s
    if (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches)
      return 'dark'
  }
  catch {}
  return 'dark'
}

export function onColorSchemeChange(cb: (scheme: DesktopScheme) => void): () => void {
  try {
    const craft = craftHandle()
    const sub = craft?.appearance?.onChange ?? craft?.desktop?.onAppearanceChange
    if (typeof sub === 'function') {
      const stop = sub((next: string) => cb(next === 'dark' ? 'dark' : 'light'))
      if (typeof stop === 'function') return stop
    }
    if (typeof matchMedia === 'function') {
      const mq = matchMedia('(prefers-color-scheme: dark)')
      const listener = (e: MediaQueryListEvent) => cb(e.matches ? 'dark' : 'light')
      mq.addEventListener('change', listener)
      return () => mq.removeEventListener('change', listener)
    }
  }
  catch {}
  return () => {}
}

export async function setNativeAppearance(mode: 'system' | 'light' | 'dark'): Promise<void> {
  try {
    const native = craftHandle()?.desktop?.appearance
    if (typeof native?.set === 'function') await native.set(mode)
  }
  catch {}
}

export interface ParsedPairLink {
  host: string
  port: number
  name: string
  token?: string
}

/** Parse a `den://pair?host=...&port=...&name=...&token=...` deep link safely. */
export function parseDenPairUrl(raw: string): ParsedPairLink | null {
  const trimmed = String(raw || '').trim()
  if (!/^den:\/\/pair(?:\?|$)/i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    const host = (parsed.searchParams.get('host') || '').trim()
    if (!host) return null
    const rawPort = Number(parsed.searchParams.get('port') || '7878')
    const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535 ? Math.round(rawPort) : 7878
    const name = (parsed.searchParams.get('name') || host).trim().slice(0, 80)
    const token = (parsed.searchParams.get('token') || '').trim() || undefined
    return { host, port, name, token }
  }
  catch {
    return null
  }
}

export function onOpenUrl(cb: (url: string) => void): () => void {
  const stops: Array<() => void> = []
  try {
    const craft = craftHandle()
    const sub = craft?.app?.onUrl ?? craft?.desktop?.onUrl ?? craft?.desktop?.onOpenUrl
    if (typeof sub === 'function') {
      const stop = sub((u: unknown) => {
        if (typeof u === 'string' && u) cb(u)
      })
      if (typeof stop === 'function') stops.push(stop)
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onCustom = (ev: Event) => {
        const url = (ev as CustomEvent<{ url?: string }>).detail?.url
        if (typeof url === 'string' && url) cb(url)
      }
      window.addEventListener('craftOpenUrl', onCustom)
      stops.push(() => window.removeEventListener('craftOpenUrl', onCustom))
    }
  }
  catch {}
  return () => {
    for (const s of stops) { try { s() } catch {} }
  }
}

let webChannel: BroadcastChannel | null = null
function getWebChannel(): BroadcastChannel | null {
  if (webChannel) return webChannel
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      webChannel = new BroadcastChannel('den-workspace-sync')
      return webChannel
    }
  }
  catch {}
  return null
}

export function notifyOtherWindows(payload: Record<string, unknown>): void {
  try {
    const post = craftHandle()?.desktop?.post
    if (typeof post === 'function') void post(payload)
  }
  catch {}
  try {
    getWebChannel()?.postMessage(payload)
  }
  catch {}
}

export function onDesktopMessage(cb: (payload: Record<string, unknown>) => void): () => void {
  const stops: Array<() => void> = []
  try {
    const sub = craftHandle()?.desktop?.onMessage
    if (typeof sub === 'function') {
      const stop = sub((msg: unknown) => {
        if (msg && typeof msg === 'object') cb(msg as Record<string, unknown>)
      })
      if (typeof stop === 'function') stops.push(stop)
    }
  }
  catch {}
  try {
    const ch = getWebChannel()
    if (ch) {
      const listener = (ev: MessageEvent) => {
        if (ev.data && typeof ev.data === 'object') cb(ev.data as Record<string, unknown>)
      }
      ch.addEventListener('message', listener)
      stops.push(() => ch.removeEventListener('message', listener))
    }
  }
  catch {}
  return () => {
    for (const s of stops) { try { s() } catch {} }
  }
}

export function onDesktopCommand(cb: (id: string) => void): () => void {
  try {
    const sub = craftHandle()?.desktop?.onCommand
    if (typeof sub === 'function') {
      const stop = sub(cb)
      if (typeof stop === 'function') return stop
    }
  }
  catch {}
  return () => {}
}

export function onCommandKeyHeld(cb: (held: boolean) => void): () => void {
  try {
    const sub = craftHandle()?.desktop?.onModifiers
    if (typeof sub === 'function') {
      const stop = sub((keys: { command?: boolean }) => cb(Boolean(keys?.command)))
      if (typeof stop === 'function') return stop
    }
  }
  catch {}
  return () => {}
}

export function setNativeAppMenus(menus: Array<Record<string, unknown>>): void {
  try {
    const fn = craftHandle()?.desktop?.setMenus
    if (typeof fn === 'function') void fn(menus)
  }
  catch {}
}

export function setDockBadge(count: number): void {
  try {
    const fn = craftHandle()?.desktop?.setBadge
    if (typeof fn === 'function') void fn(Math.max(0, Math.round(count)))
  }
  catch {}
}

export function setTrayStatus(opts: { title?: string, symbol?: string, tooltip?: string }): void {
  try {
    const fn = craftHandle()?.desktop?.setTrayStatus
    if (typeof fn === 'function') void fn(opts)
  }
  catch {}
}

export function sendNativeNotification(title: string, body: string): void {
  try {
    const notif = craftHandle()?.notifications
    if (typeof notif?.schedule === 'function') {
      void notif.schedule({ title, body })
      return
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      void new Notification(title, { body })
    }
  }
  catch {}
}

export function startBonjourDiscovery(onHosts: (hosts: BonjourHost[]) => void): () => void {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.browseBonjour === 'function') {
      void desktop.browseBonjour({ type: '_den._tcp.' })
      const handler = (ev: Event) => {
        const detail = (ev as CustomEvent<{ hosts?: BonjourHost[] }>).detail
        if (Array.isArray(detail?.hosts)) onHosts(detail.hosts)
      }
      if (typeof addEventListener === 'function') {
        addEventListener('craftBonjourHosts', handler)
        return () => {
          removeEventListener('craftBonjourHosts', handler)
          if (typeof desktop?.stopBonjour === 'function') void desktop.stopBonjour()
        }
      }
    }
  }
  catch {}
  return () => {}
}

export function openSettingsWindow(pane?: string): boolean {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.openWindow === 'function') {
      void desktop.openWindow({
        name: 'settings',
        route: 'Settings',
        title: 'Den Settings',
        titlebarStyle: 'transparent',
        trafficLights: [18, 18],
        width: 840,
        height: 600,
        minWidth: 720,
        minHeight: 480,
        ...(pane ? { params: { pane } } : {}),
      })
      if (pane) notifyOtherWindows({ type: 'den:settings-pane', pane })
      return true
    }
  }
  catch {}
  return false
}

export function openNewWorkspaceWindow(): boolean {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.openWindow === 'function') {
      void desktop.openWindow({
        name: `workspace-${Date.now()}`,
        route: 'Main',
        title: 'Den',
        titlebarStyle: 'transparent',
        trafficLights: [18, 18],
        width: 1220,
        height: 780,
        minWidth: 860,
        minHeight: 540,
      })
      return true
    }
  }
  catch {}
  return false
}

export function copyToClipboard(text: string): boolean {
  if (!text) return false
  try {
    const cb = craftHandle()?.clipboard
    if (typeof cb?.write === 'function') { void cb.write(text); return true }
    if (typeof cb?.writeText === 'function') { void cb.writeText(text); return true }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      void navigator.clipboard.writeText(text)
      return true
    }
  }
  catch {}
  return false
}

export function openExternalUrl(url: string): void {
  try {
    const fn = craftHandle()?.desktop?.openExternal ?? craftHandle()?.shell?.openExternal
    if (typeof fn === 'function') { void fn(url); return }
    if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
  }
  catch {}
}

export async function fetchWsToken(): Promise<string> {
  try {
    const res = await fetch('/native/ws-token')
    if (res.ok) {
      const data = await res.json() as { token?: string }
      if (typeof data.token === 'string') return data.token
    }
  }
  catch {}
  return ''
}
