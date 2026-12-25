import type { MobileConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env
const origin = (envVars.DEN_MOBILE_URL || envVars.APP_URL || 'http://127.0.0.1:47921').trim()

/**
 * Den native iOS & Android companion configuration.
 *
 * Uses Craft's native UIKit renderer (`CraftNativeTerminalView`) mounting the
 * exact same shared STX workspace (`resources/components/DenWorkspace.stx`)
 * via `resources/native/mobile/Main.stx`, ready for `buddy build:ios`.
 */
export default {
  ios: {
    renderer: 'native',
    nativeScreens: { '/': 'Main' },
    nativeScreensDir: 'resources/native/mobile',
    appName: 'Den',
    bundleId: 'org.denshell.den.mobile',
    url: origin,
    deploymentTarget: '16.0',
    orientations: ['portrait', 'landscape-left', 'landscape-right'],
    urlSchemes: ['den'],
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      pushNotifications: true,
    },
  },
  android: {
    renderer: 'native',
    nativeScreens: { '/': 'Main' },
    nativeScreensDir: 'resources/native/mobile',
    appName: 'Den',
    packageName: 'org.denshell.den',
    url: origin,
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      pushNotifications: true,
    },
  },
} satisfies MobileConfig
