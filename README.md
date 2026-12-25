# Den

Native macOS, iOS, and Web companion app for the [Den](https://github.com/den-shell/den) shell — built with [Stacks](https://github.com/stacksjs/stacks), [STX](https://github.com/stacksjs/stx), and [Craft](https://github.com/craft-native/craft).

## Highlights

- **Zero-WebKit Native macOS App (`Den.app`)**: Pure AppKit + CoreText host (`CraftMacTerminalView`) wired directly to `dend` over a sub-2ms `runs` + diff WebSocket data plane.
- **Shared STX Component Architecture**: macOS, iOS, and Web all mount the exact same universal components (`resources/components/DenWorkspace.stx`, `DenSidebar.stx`, `DenSplitStage.stx`, `DenPane.stx`, `DenCommandPalette.stx`, `DenHostModal.stx`, `DenPairModal.stx`, `DenSettingsPanel.stx`) and universal `<Terminal>` primitive.
- **Multi-Host Management**: Local detached `dend` (sessions survive quitting `Den.app`), Bonjour `_den._tcp` LAN auto-discovery, Tailscale, and `~/.ssh/config` auto-tunneled SSH hosts.
- **Session → Tab → Recursive Split Panes**: Vertical (`⌘D`) & horizontal (`⇧⌘D`) splits, pane zoom (`⌘⇧↩`), equalize, cycle focus (`⌘[` / `⌘]`), and workspace persistence (`⌘S` / `⇧⌘R`).
- **Activity Mode (`⌘.`)**: Real-time priority grouping (`Waiting on you`, `Failed`, `Working`, `Done`, `Idle`) driven by OSC 7501 & OSC 9;4, plus Dock badge, menu bar status, and desktop notifications.
- **41 Rex Palettes + Den Ember Brand**: Live ANSI-16 terminal remapping across all 41 Rex design-token themes and automatic CSI `?997` light/dark synchronization.
- **Scriptable Prompts & Mobile Pairing**: Interactive `den session ui-input` / `ui-pick` dialogs, `⌘K` fuzzy Command Palette, drag-and-drop file insertion / remote SCP upload, and `den://pair` QR mobile pairing.

## Development

```bash
bun install
bun run dev:desktop   # Run native macOS Craft AppKit companion
bun run dev           # Run Web companion (same STX components + HiDPI Canvas)
bun test              # Run unit, live dend integration, and shared STX tests
bun run build:desktop # Package signed Den.app bundle
```

## License

MIT
