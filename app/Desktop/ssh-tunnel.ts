import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface SshConfigHost {
  alias: string
  hostName?: string
  user?: string
  port?: number
}

/**
 * Validate an SSH target (`alias` or `user@host`) against OpenSSH option
 * injection (`-oProxyCommand=...`) and whitespace/control characters.
 */
export function validateSshTarget(raw: string): string {
  const target = String(raw || '').trim()
  if (!target || target.length > 255) throw new Error('Invalid SSH target')
  if (target.startsWith('-')) throw new Error('SSH target must not start with "-"')
  if (/[\s\0\r\n;|&`$()<>\\'"`!]/.test(target)) throw new Error('SSH target contains forbidden characters')
  return target
}

/** Parse `~/.ssh/config` for non-wildcard host aliases so users can connect remote `dend` boxes in one click. */
export function discoverSshConfigHosts(configPath: string = join(homedir(), '.ssh', 'config')): SshConfigHost[] {
  if (!existsSync(configPath)) return []
  let raw = ''
  try { raw = readFileSync(configPath, 'utf8') }
  catch { return [] }

  const hosts: SshConfigHost[] = []
  let current: SshConfigHost[] = []

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const match = /^(\S+)\s+(.+)$/.exec(line)
    if (!match) continue
    const key = match[1]!.toLowerCase()
    const val = match[2]!.trim()

    if (key === 'host') {
      const aliases = val.split(/\s+/).filter(a => a && !a.includes('*') && !a.includes('?') && !a.startsWith('!'))
      current = aliases.map(alias => ({ alias }))
      hosts.push(...current)
    }
    else if (current.length > 0) {
      if (key === 'hostname') {
        for (const h of current) h.hostName = val
      }
      else if (key === 'user') {
        for (const h of current) h.user = val
      }
      else if (key === 'port') {
        const p = Number(val)
        if (Number.isInteger(p) && p > 0 && p < 65536) {
          for (const h of current) h.port = p
        }
      }
    }
  }

  // Deduplicate by alias while preserving order
  const seen = new Set<string>()
  return hosts.filter((h) => {
    if (seen.has(h.alias)) return false
    seen.add(h.alias)
    return true
  })
}

async function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

export interface ActiveSshTunnel {
  hostId: string
  sshTarget: string
  localPort: number
  remotePort: number
  stop: () => void
}

/**
 * Manages `ssh -N -L 127.0.0.1:<localPort>:127.0.0.1:<remotePort>` tunnels to
 * remote `dend` servers with keepalive and deterministic process-group teardown.
 */
export class SshTunnelManager {
  private readonly tunnels = new Map<string, ActiveSshTunnel>()

  async ensureTunnel(hostId: string, sshTarget: string, remotePort = 7878): Promise<ActiveSshTunnel> {
    const safeTarget = validateSshTarget(sshTarget)
    const safeRemotePort = Number.isInteger(remotePort) && remotePort > 0 && remotePort <= 65535 ? remotePort : 7878
    const existing = this.tunnels.get(hostId)
    if (existing && existing.sshTarget === safeTarget && existing.remotePort === safeRemotePort)
      return existing
    existing?.stop()

    const localPort = await allocateLoopbackPort()
    const child = Bun.spawn([
      'ssh',
      '-N',
      '-o', 'BatchMode=yes',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ConnectTimeout=8',
      '-L', `127.0.0.1:${localPort}:127.0.0.1:${safeRemotePort}`,
      '--',
      safeTarget,
    ], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
      detached: true,
    })

    const stop = (): void => {
      this.tunnels.delete(hostId)
      try {
        // Reap entire process group so ssh child processes are never orphaned
        if (child.pid > 0) process.kill(-child.pid, 'SIGKILL')
      }
      catch {
        try { child.kill('SIGKILL') } catch {}
      }
    }

    const tunnel: ActiveSshTunnel = { hostId, sshTarget: safeTarget, localPort, remotePort: safeRemotePort, stop }
    this.tunnels.set(hostId, tunnel)
    void child.exited.then(() => {
      if (this.tunnels.get(hostId) === tunnel) this.tunnels.delete(hostId)
    })

    // Brief grace period for port-forward setup
    await Bun.sleep(250)
    return tunnel
  }

  getTunnel(hostId: string): ActiveSshTunnel | undefined {
    return this.tunnels.get(hostId)
  }

  stopTunnel(hostId: string): void {
    this.tunnels.get(hostId)?.stop()
  }

  dispose(): void {
    for (const t of [...this.tunnels.values()]) t.stop()
    this.tunnels.clear()
  }
}
