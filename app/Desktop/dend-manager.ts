import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createDenTerminalBridge, resolveDefaultDenSocketPath } from '@stacksjs/realtime'

export interface DendStatus {
  running: boolean
  socketPath: string
  binaryPath: string | null
  startedByApp: boolean
  error?: string
}

function isExecutable(p: string | undefined): p is string {
  if (!p) return false
  try {
    accessSync(p, constants.X_OK)
    return true
  }
  catch {
    return false
  }
}

/** Locate the local `dend` persistent PTY + libghostty-vt daemon binary. */
export function resolveDendBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.DEN_DAEMON_BIN?.trim() || env.DEN_DEND_BIN?.trim()
  if (isExecutable(explicit)) return explicit

  const home = homedir()
  const candidates = [
    join(home, 'Code/Tools/den/zig-out/bin/dend'),
    join(home, '.local/share/pantry/global/bin/dend'),
    join(home, '.local/bin/dend'),
    '/opt/homebrew/bin/dend',
    '/usr/local/bin/dend',
  ]
  for (const c of candidates) {
    if (isExecutable(c)) return c
  }

  const pathEnv = env.PATH ?? ''
  for (const dir of pathEnv.split(':')) {
    if (!dir) continue
    const candidate = join(dir, 'dend')
    if (isExecutable(candidate)) return candidate
  }
  return null
}

/** Locate the default shell executable (`den` preferred, falling back to `$SHELL` or `/bin/zsh`). */
export function resolveDefaultShell(env: NodeJS.ProcessEnv = process.env): string {
  if (isExecutable(env.DEN_DEFAULT_SHELL)) return env.DEN_DEFAULT_SHELL
  const home = homedir()
  for (const c of [
    join(home, 'Code/Tools/den/zig-out/bin/den'),
    join(home, '.local/share/pantry/global/bin/den'),
    '/opt/homebrew/bin/den',
    '/usr/local/bin/den',
  ]) {
    if (isExecutable(c)) return c
  }
  if (isExecutable(env.SHELL)) return env.SHELL
  return existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh'
}

/**
 * Ensure local `dend` is listening on `socketPath`.
 *
 * When auto-starting `dend`, spawns it **detached** in its own session (`unref()`)
 * so quitting or updating `Den.app` NEVER terminates persistent shell/agent sessions.
 */
export async function ensureLocalDendRunning(options: {
  socketPath?: string
  binaryPath?: string | null
  restoreWorkspace?: boolean
  advertiseMdns?: boolean
  tcpListen?: string
  waitMs?: number
} = {}): Promise<DendStatus> {
  const socketPath = options.socketPath || resolveDefaultDenSocketPath()
  const probe = createDenTerminalBridge({ socketPath, timeoutMs: 1200 })

  try {
    if (await probe.ping()) {
      return {
        running: true,
        socketPath,
        binaryPath: options.binaryPath ?? resolveDendBinary(),
        startedByApp: false,
      }
    }
  }
  finally {
    probe.close()
  }

  const bin = options.binaryPath ?? resolveDendBinary()
  if (!bin) {
    return {
      running: false,
      socketPath,
      binaryPath: null,
      startedByApp: false,
      error: 'dend binary not found (install Den via Pantry or set DEN_DAEMON_BIN)',
    }
  }

  const args = ['--socket', socketPath, '--shell', resolveDefaultShell()]
  if (options.restoreWorkspace !== false) args.push('--restore')
  if (options.tcpListen) args.push('--listen', options.tcpListen)
  if (options.advertiseMdns) args.push('--advertise')

  try {
    const child = Bun.spawn([bin, ...args], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      detached: true,
      env: { ...process.env, DEN_DAEMON_SOCK: socketPath },
    })
    child.unref()
  }
  catch (err) {
    return {
      running: false,
      socketPath,
      binaryPath: bin,
      startedByApp: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }

  const deadline = Date.now() + (options.waitMs ?? 3000)
  const check = createDenTerminalBridge({ socketPath, timeoutMs: 500 })
  try {
    while (Date.now() < deadline) {
      if (await check.ping()) {
        return { running: true, socketPath, binaryPath: bin, startedByApp: true }
      }
      await Bun.sleep(60)
    }
  }
  finally {
    check.close()
  }

  return {
    running: false,
    socketPath,
    binaryPath: bin,
    startedByApp: false,
    error: `dend did not answer on ${socketPath} within ${options.waitMs ?? 3000}ms`,
  }
}
