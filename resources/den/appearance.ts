import type {
  DesktopAppearanceMode,
  DesktopScheme,
  DesktopShortcutHintMode,
  DesktopSidebarBadge,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
  DesktopSurfaceTheme,
} from '@stacksjs/stx/native/desktop'
import { createDesktopAppearance, DESKTOP_PALETTES } from '@stacksjs/stx/native/desktop'
import { notifyOtherWindows, readStorage, writeStorage } from './platform-bridge'

export type Scheme = DesktopScheme

/** Den's warm ember-on-stone light & deep obsidian dark defaults from the 41 Rex palettes. */
export const DEN_DEFAULTS = { light: 'ivory-gallery', dark: 'ember-hollow' } as const

const appearance = createDesktopAppearance({
  storagePrefix: 'den',
  defaults: DEN_DEFAULTS,
  surfaces: 'wash',
  brand: {
    badge: {
      light: { top: '#ff7a2f', middle: '#f25c19', bottom: '#c94309', edge: '#8f2c04' },
      dark: { top: '#ff8c4c', middle: '#f25c19', bottom: '#bd3f08', edge: '#7a2503' },
    },
    colors: {
      light: {
        accent: 'color(display-p3 0.78 0.25 0.04)',
        accentSolid: 'color(display-p3 0.91 0.36 0.11)',
        accentOnSolid: 'color(display-p3 1 1 1)',
        accentContainer: 'color(display-p3 0.99 0.93 0.89)',
        accentBorder: 'color(display-p3 0.91 0.36 0.11 / 0.26)',
        sidebarBackground: 'color(display-p3 0.968 0.953 0.935)',
        paneBackground: 'color(display-p3 0.986 0.978 0.968)',
      },
      dark: {
        accent: 'color(display-p3 1 0.56 0.32)',
        accentSolid: 'color(display-p3 0.92 0.37 0.12)',
        accentOnSolid: 'color(display-p3 1 1 1)',
        accentContainer: 'color(display-p3 0.22 0.12 0.08)',
        accentBorder: 'color(display-p3 1 0.56 0.32 / 0.28)',
      },
    },
  },
  readStorage,
  writeStorage,
  notifyOtherWindows,
})

export const defaultThemes = appearance.defaults
export const paletteFor = appearance.paletteFor
export const themeOptions = appearance.themeOptions
export const themeSwatches = appearance.themeSwatches
export const selectedTheme = appearance.selectedTheme
export const selectTheme = appearance.selectTheme
export const desktopTheme = appearance.desktopTheme
export const desktopThemeCss = appearance.cssVariables
export const interfaceOptions = appearance.interfaceOptions
export const sidebarIconModeOptions = appearance.sidebarIconModeOptions
export const selectedSidebarIconMode = appearance.selectedSidebarIconMode
export const selectSidebarIconMode = appearance.selectSidebarIconMode
export const selectedAppearanceMode = appearance.selectedAppearanceMode
export const selectAppearanceMode = appearance.selectAppearanceMode
export const selectedShortcutHintMode = appearance.selectedShortcutHintMode
export const selectShortcutHintMode = appearance.selectShortcutHintMode
export const selectedTintWindow = appearance.selectedTintWindow
export const selectTintWindow = appearance.selectTintWindow
export const selectedCompactSidebar = appearance.selectedCompactSidebar
export const selectCompactSidebar = appearance.selectCompactSidebar
export const selectedSidebarPosition = appearance.selectedSidebarPosition
export const selectSidebarPosition = appearance.selectSidebarPosition

export type {
  DesktopAppearanceMode,
  DesktopShortcutHintMode,
  DesktopSidebarBadge,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
  DesktopSurfaceTheme,
}

export interface DenThemeColors {
  windowBg: string
  sidebarBg: string
  paneBg: string
  surfaceBg: string
  mutedBg: string
  border: string
  text: string
  textSecondary: string
  accent: string
  accentSolid: string
  accentOnSolid: string
  accentContainer: string
  accentBorder: string
}

export function denThemeColors(scheme: DesktopScheme, themeId: string): DenThemeColors {
  const t = desktopTheme(scheme, themeId)
  return {
    windowBg: t.canvas.backgroundColor,
    sidebarBg: t.sidebarBackground ?? t.canvas.backgroundColor,
    paneBg: t.paneBackground ?? t.pane.backgroundColor,
    surfaceBg: t.popover.backgroundColor || t.surfaceRaised,
    mutedBg: t.track.backgroundColor || t.controlHover,
    border: t.hairline || t.line.borderColor,
    text: t.text.color || t.content,
    textSecondary: t.secondary.color || t.contentSecondary,
    accent: t.accent,
    accentSolid: t.accentSolid,
    accentOnSolid: t.accentOnSolid,
    accentContainer: t.accentContainer,
    accentBorder: t.selected.borderColor || t.hairline,
  }
}

export interface DenTerminalPalette {
  background: string
  foreground: string
  cursor: string
  selectionBackground: string
  selectionForeground: string
  ansi: readonly string[]
}

function shiftHex(hex: string, delta: number): string {
  const clean = hex.replace(/^#/, '')
  if (clean.length !== 6) return hex
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  const r = clamp(Number.parseInt(clean.slice(0, 2), 16) + delta)
  const g = clamp(Number.parseInt(clean.slice(2, 4), 16) + delta)
  const b = clamp(Number.parseInt(clean.slice(4, 6), 16) + delta)
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
}

/** Resolve full 16-color ANSI terminal palette for the active Rex theme. */
export function resolveTerminalPalette(scheme: DesktopScheme, themeId: string): DenTerminalPalette {
  const p = DESKTOP_PALETTES.find(item => item.id === themeId)
    ?? DESKTOP_PALETTES.find(item => item.appearance === scheme)
    ?? DESKTOP_PALETTES[0]!
  const base = p.ansi.slice(0, 8)
  const delta = p.appearance === 'dark' ? 28 : -24
  const ansi = p.ansi.length >= 16 ? p.ansi.slice(0, 16) : [...base, ...base.map(c => shiftHex(c, delta))]
  return {
    background: p.backgroundHex,
    foreground: p.foregroundHex,
    cursor: p.cursorHex,
    selectionBackground: p.selectionBackgroundHex,
    selectionForeground: p.selectionForegroundHex,
    ansi,
  }
}

export const SIDEBAR_ICON_PATHS: Readonly<Record<string, string>> = {
  terminal: 'M4 17l6-6-6-6 M12 19h8',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  hosts: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4H4V6z M4 14h16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4z',
  pair: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h3v3h-3z M18 18h3v3h-3z',
  general: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51',
  interface: 'M4 5h16v14H4z M9 5v14',
  themes: 'M12 3a9 9 0 0 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a2 2 0 0 1 0-4h6a3 3 0 0 0 3-3 6 6 0 0 0-9-6z',
}

export function sidebarBadge(
  id: string,
  scheme: DesktopScheme,
  themeId: string,
  mode: DesktopSidebarIconMode,
): DesktopSidebarBadge | null {
  const path = SIDEBAR_ICON_PATHS[id]
  if (!path) return null
  return appearance.sidebarBadge(path, scheme, themeId, { mode })
}
