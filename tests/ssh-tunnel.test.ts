import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverSshConfigHosts } from '../app/Desktop/ssh-tunnel'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('discoverSshConfigHosts', () => {
  it('parses concrete SSH aliases while ignoring wildcards and comments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'den-ssh-test-'))
    dirs.push(dir)
    const cfg = join(dir, 'config')
    writeFileSync(cfg, `
# Global defaults
Host *
  AddKeysToAgent yes

Host prod-box staging-box
  HostName 10.0.1.50
  User deploy
  Port 2222

Host mac-studio
  HostName 100.88.12.4
  User chris
`)
    const parsed = discoverSshConfigHosts(cfg)
    expect(parsed.map(h => h.alias)).toEqual(['prod-box', 'staging-box', 'mac-studio'])
    expect(parsed[0]).toMatchObject({ alias: 'prod-box', hostName: '10.0.1.50', user: 'deploy', port: 2222 })
    expect(parsed[2]).toMatchObject({ alias: 'mac-studio', hostName: '100.88.12.4', user: 'chris' })
  })
})
