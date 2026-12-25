import { describe, expect, it } from 'bun:test'
import {
  closeTabPane,
  collectPanes,
  createTabForSession,
  cycleFocusPane,
  equalizeSplitNode,
  findPane,
  parseWorkspaceLayout,
  reorderTabs,
  setSplitRatioNode,
  splitActivePane,
  toggleZoomPane,
} from '../resources/den/split-tree'

describe('split-tree model', () => {
  it('splits vertically and horizontally and closes panes cleanly', () => {
    const tab = createTabForSession('s1', 'den', 'local')
    expect(collectPanes(tab.root)).toHaveLength(1)

    const splitV = splitActivePane(tab, 'vertical', 's2', 'local')
    expect(splitV.root.kind).toBe('split')
    expect(collectPanes(splitV.root).map(p => p.sessionId)).toEqual(['s1', 's2'])
    expect(findPane(splitV.root, splitV.activePaneId)?.sessionId).toBe('s2')

    const splitH = splitActivePane(splitV, 'horizontal', 's3', 'remote-1')
    expect(collectPanes(splitH.root).map(p => p.sessionId)).toEqual(['s1', 's2', 's3'])

    const closedS3 = closeTabPane(splitH, splitH.activePaneId)!
    expect(collectPanes(closedS3.root).map(p => p.sessionId)).toEqual(['s1', 's2'])

    const closedS2 = closeTabPane(closedS3, collectPanes(closedS3.root)[1]!.paneId)!
    expect(closedS2.root.kind).toBe('pane')
    expect(collectPanes(closedS2.root).map(p => p.sessionId)).toEqual(['s1'])

    const closedLast = closeTabPane(closedS2, closedS2.activePaneId)
    expect(closedLast).toBeNull()
  })

  it('clamps split ratios, equalizes splits, toggles zoom, and cycles focus', () => {
    const tab = splitActivePane(createTabForSession('s1', 'main'), 'vertical', 's2')
    const splitId = tab.root.kind === 'split' ? tab.root.splitId : ''
    const clampedHigh = setSplitRatioNode(tab.root, splitId, 0.99)
    expect(clampedHigh.kind === 'split' && clampedHigh.ratio).toBe(0.85)
    const clampedLow = setSplitRatioNode(tab.root, splitId, 0.01)
    expect(clampedLow.kind === 'split' && clampedLow.ratio).toBe(0.15)
    const eq = equalizeSplitNode(clampedHigh)
    expect(eq.kind === 'split' && eq.ratio).toBe(0.5)

    const zoomed = toggleZoomPane(tab)
    expect(zoomed.zoomedPaneId).toBe(tab.activePaneId)
    const unzoomed = toggleZoomPane(zoomed)
    expect(unzoomed.zoomedPaneId).toBeNull()

    const cycled = cycleFocusPane(tab, 1)
    expect(cycled.activePaneId).not.toBe(tab.activePaneId)
  })

  it('reorders tabs and validates persisted workspace layouts', () => {
    const t1 = createTabForSession('s1', 'One', 'local', 'default', 't1')
    const t2 = createTabForSession('s2', 'Two', 'local', 'default', 't2')
    const t3 = createTabForSession('s3', 'Three', 'local', 'default', 't3')
    const moved = reorderTabs([t1, t2, t3], 't3', 't1')
    expect(moved.map(t => t.id)).toEqual(['t3', 't1', 't2'])

    const parsed = parseWorkspaceLayout({ version: 1, tabs: moved, activeTabId: 'missing' })
    expect(parsed?.activeTabId).toBe('t3')
    expect(parseWorkspaceLayout({ version: 2, tabs: [] })).toBeNull()
  })
})
