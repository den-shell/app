import type { DesktopConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env

/**
 * Den native desktop application (Pure Craft AppKit + Shared STX + dend).
 *
 * - Zero WebKit / WebView on macOS: `CraftMacTerminalView` renders `dend`'s
 *   `libghostty-vt` `runs` diffs directly in CoreText over an authenticated
 *   local WebSocket data plane while STX owns the Rex-style control plane.
 * - `resources/native/desktop/{Main,Settings}.stx` mount the exact same shared
 *   `resources/components/Den*.stx` components used by the Web and iOS apps.
 */
const config: DesktopConfig = {
  macos: {
    appName: 'Den',
    bundleId: 'org.denshell.den',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    version: envVars.MACOS_APP_VERSION || '0.1.0',
    buildNumber: envVars.APPLE_BUILD_NUMBER || '1',
    minimumSystemVersion: '13.0',
    category: 'public.app-category.developer-tools',
    nativeScreens: ['Main', 'Settings'],
    nativeScreensDir: 'resources/native/desktop',
    initialScreen: 'Main',
    notifications: true,
    urlSchemes: ['den'],
    agent: {
      entry: 'app/Desktop/NativeAgent.ts',
      appRoutes: false,
      port: 47921,
    },
    window: {
      width: 1280,
      height: 820,
      minWidth: 880,
      minHeight: 560,
      titlebarStyle: 'transparent',
      trafficLights: [18, 18],
    },
    dockMenu: [
      { title: 'New Session', action: 'session:new' },
      { title: 'New Window', action: 'window:new' },
      { title: 'Toggle Activity Mode', action: 'view:activity' },
      { title: 'Save Workspace', action: 'workspace:save' },
      { title: 'Settings…', action: 'settings:open' },
    ],
    icon: 'resources/assets/images/app-icon.png',
    sandbox: false,
    privacy: {
      tracking: false,
      collectedDataTypes: [],
      accessedApiTypes: [
        {
          type: 'NSPrivacyAccessedAPICategoryUserDefaults',
          reasons: ['CA92.1'],
        },
      ],
    },
  },
}

export default config
