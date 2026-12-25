import { describe, expect, it } from 'bun:test'
import {
  classifyActivity,
  countAttentionSessions,
  filterCommands,
  groupSessionsByActivity,
  terminalWsEndpoint,
  type DenCommandItem,
  type DenSessionInfo,
} from '../resources/den/den-client'

describe('den-client activity mode & command palette', () => {
  const sample: DenSessionInfo[] = [
    { id: 'idle-1', hostId: 'local', name: 'zsh', cols: 80, rows: 24, alive: true },
    { id: 'work-1', hostId: 'local', name: 'build', cols: 80, rows: 24, alive: true, status: 'working', progress: 42 },
    { id: 'wait-1', hostId: 'local', name: 'claude', cols: 80, rows: 24, alive: true, status: 'waiting' },
    { id: 'fail-1', hostId: 'remote', name: 'deploy', cols: 80, rows: 24, alive: false, exit_code: 1 },
    { id: 'done-1', hostId: 'local', name: 'tests', cols: 80, rows: 24, alive: false, exit_code: 0 },
  ]

  it('classifies OSC 7501 and OSC 9;4 activity states into Rex priority order', () => {
    expect(classifyActivity(sample[2]!)).toBe('waiting')
    expect(classifyActivity(sample[3]!)).toBe('failed')
    expect(classifyActivity(sample[1]!)).toBe('working')
    expect(classifyActivity(sample[4]!)).toBe('done')
    expect(classifyActivity(sample[0]!)).toBe('idle')

    const groups = groupSessionsByActivity(sample)
    expect(groups.map(g => g.key)).toEqual(['waiting', 'failed', 'working', 'done', 'idle'])
    expect(countAttentionSessions(sample)).toBe(2)
  })

  it('fuzzy-filters command palette items by title, subtitle, and category', () => {
    const cmds: DenCommandItem[] = [
      { id: '1', title: 'Split Pane Right', category: 'Layout', run: () => {} },
      { id: '2', title: 'Browse 41 Rex Themes', category: 'View', run: () => {} },
      { id: '3', title: 'Connect Remote Host', subtitle: 'SSH / Tailscale', category: 'Host', run: () => {} },
    ]
    expect(filterCommands(cmds, 'spr')[0]?.id).toBe('1')
    expect(filterCommands(cmds, 'tailscale')[0]?.id).toBe('3')
    expect(filterCommands(cmds, 'rex')[0]?.id).toBe('2')
  })

  it('builds direct runs+diff WebSocket terminal endpoints', () => {
    const url = terminalWsEndpoint('local', 'sess 1', 'tok-abc')
    expect(url).toContain('/ws/terminal/sess%201?')
    expect(url).toContain('format=runs')
    expect(url).toContain('diff=1')
    expect(url).toContain('token=tok-abc')
  })
})
