import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DenHostStore } from '../app/Desktop/host-store'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'den-store-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('DenHostStore', () => {
  it('persists hosts, layout, snippets, and preferences atomically with 0600 permissions', () => {
    const dir = tempDir()
    const store = new DenHostStore(dir)

    store.upsertHost({ id: 'studio', label: 'Mac Studio', kind: 'tailscale', host: '100.64.0.12', port: 7878 })
    store.saveSnippets(['bun test', 'git status'])
    store.updatePreferences({ fontSize: 15, cursorStyle: 'bar' })
    store.saveLayout({ version: 1, tabs: [], activeTabId: '' })

    const reloaded = new DenHostStore(dir)
    expect(reloaded.listHosts()).toHaveLength(1)
    expect(reloaded.listHosts()[0]?.label).toBe('Mac Studio')
    expect(reloaded.getSnippets()).toEqual(['bun test', 'git status'])
    expect(reloaded.getPreferences().fontSize).toBe(15)
    expect(reloaded.getPreferences().cursorStyle).toBe('bar')

    const storeFile = store.filePath
    const mode = statSync(storeFile).mode & 0o777
    expect(mode).toBe(0o600)
    // Verify no secret/token fields are ever written to plaintext JSON
    expect(readFileSync(storeFile, 'utf8')).not.toContain('token')

    reloaded.removeHost('studio')
    expect(new DenHostStore(dir).listHosts()).toHaveLength(0)
  })
})
