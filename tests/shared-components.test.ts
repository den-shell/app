import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultConfig, loadStxConfig, processDirectives } from '@stacksjs/stx'
import { compileSharedScreenBundle } from '@stacksjs/stx/native/compiler/bundle'

const ROOT = join(import.meta.dir, '..')
const RESOURCES = join(ROOT, 'resources')

describe('Shared STX component architecture (Web + macOS + iOS)', () => {
  it('mounts the exact same DenWorkspace and DenSettingsPanel across macOS, iOS, and Web', () => {
    const macMain = readFileSync(join(RESOURCES, 'native/desktop/Main.stx'), 'utf8')
    const macSettings = readFileSync(join(RESOURCES, 'native/desktop/Settings.stx'), 'utf8')
    const mobileMain = readFileSync(join(RESOURCES, 'native/mobile/Main.stx'), 'utf8')
    const webIndex = readFileSync(join(RESOURCES, 'views/index.stx'), 'utf8')
    const webSettings = readFileSync(join(RESOURCES, 'views/settings.stx'), 'utf8')

    expect(macMain).toContain('<DenWorkspace')
    expect(mobileMain).toContain('<DenWorkspace')
    expect(webIndex).toContain('<DenWorkspace')

    expect(macSettings).toContain('<DenSettingsPanel')
    expect(webSettings).toContain('<DenSettingsPanel')
  })

  it('uses the universal <Terminal> primitive inside DenPane for native and Web surfaces', () => {
    const pane = readFileSync(join(RESOURCES, 'components/DenPane.stx'), 'utf8')
    expect(pane).toContain('<Terminal')
    expect(pane).toContain(':endpoint="endpoint()"')
    expect(pane).toContain(':palette="terminalPalette()"')
  })

  it('compiles macOS, iOS, and Web screens from the exact same shared STX components', async () => {
    const macMain = await compileSharedScreenBundle(join(RESOURCES, 'native/desktop/Main.stx'), { root: RESOURCES })
    const macSettings = await compileSharedScreenBundle(join(RESOURCES, 'native/desktop/Settings.stx'), { root: RESOURCES })
    const mobileMain = await compileSharedScreenBundle(join(RESOURCES, 'native/mobile/Main.stx'), { root: RESOURCES })

    expect(macMain.code).toContain('den-workspace')
    expect(macMain.code).toContain('den-sidebar')
    expect(macMain.code).toContain('den-split-stage')
    expect(macMain.code).toContain('Terminal')
    expect(macSettings.code).toContain('den-settings-panel')
    expect(mobileMain.code).toContain('den-workspace')
    expect(mobileMain.code).toContain('den-mobile-keys')

    const loaded = await loadStxConfig(ROOT)
    const deps = new Set<string>()
    const webFile = join(RESOURCES, 'views/index.stx')
    const webHtml = await processDirectives(
      readFileSync(webFile, 'utf8'),
      {},
      webFile,
      { ...defaultConfig, ...loaded, cache: false },
      deps,
    )
    expect(webHtml).toContain('den-workspace')
    expect(webHtml).toContain('data-stx-terminal')
    expect(webHtml).not.toContain('Error processing component')
    expect(deps.has(join(RESOURCES, 'components/DenWorkspace.stx'))).toBe(true)
    expect(deps.has(join(RESOURCES, 'components/DenSidebar.stx'))).toBe(true)
    expect(deps.has(join(RESOURCES, 'components/DenPane.stx'))).toBe(true)
  }, 30_000)

  it('ships CraftMacTerminalView (zero WebKit) and Bonjour discovery via published craft-native', () => {
    const swiftPath = join(ROOT, 'node_modules/craft-native/dist/macos/templates/CraftMacTerminal.swift')
    const swift = readFileSync(swiftPath, 'utf8')
    expect(swift).toContain('class CraftMacTerminalView')
    expect(swift).toContain('CraftMacBonjourBrowser')
    expect(swift).toContain('URLSessionWebSocketTask')
    expect(swift).not.toContain('WKWebView')
    expect(swift).not.toContain('import WebKit')
  })
})
