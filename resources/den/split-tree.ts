/**
 * Pure immutable Session -> Tab -> Binary Split-Tree layout model shared across
 * Web, native Craft macOS, and native Craft iOS.
 */

export type SplitOrientation = 'horizontal' | 'vertical'

export interface PaneLeaf {
  kind: 'pane'
  paneId: string
  hostId: string
  sessionId: string
}

export interface SplitBranch {
  kind: 'split'
  splitId: string
  orientation: SplitOrientation
  ratio: number // 0.15 .. 0.85
  first: SplitNode
  second: SplitNode
}

export type SplitNode = PaneLeaf | SplitBranch

export interface WorkspaceTab {
  id: string
  title: string
  groupId: string
  root: SplitNode
  activePaneId: string
  zoomedPaneId: string | null
}

export interface WorkspaceLayout {
  version: 1
  tabs: WorkspaceTab[]
  activeTabId: string
}

let seq = 1
function nextUid(prefix: string): string {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`
}

export function createPaneLeaf(sessionId: string, hostId = 'local', paneId?: string): PaneLeaf {
  return { kind: 'pane', paneId: paneId || nextUid('pane'), hostId, sessionId }
}

export function createTabForSession(
  sessionId: string,
  title: string,
  hostId = 'local',
  groupId = 'default',
  tabId?: string,
): WorkspaceTab {
  const leaf = createPaneLeaf(sessionId, hostId)
  return {
    id: tabId || nextUid('tab'),
    title,
    groupId,
    root: leaf,
    activePaneId: leaf.paneId,
    zoomedPaneId: null,
  }
}

export function collectPanes(node: SplitNode): PaneLeaf[] {
  if (node.kind === 'pane') return [node]
  return [...collectPanes(node.first), ...collectPanes(node.second)]
}

export function findPane(node: SplitNode, paneId: string): PaneLeaf | null {
  if (node.kind === 'pane') return node.paneId === paneId ? node : null
  return findPane(node.first, paneId) ?? findPane(node.second, paneId)
}

export function splitPaneNode(
  node: SplitNode,
  targetPaneId: string,
  orientation: SplitOrientation,
  newPane: PaneLeaf,
): SplitNode {
  if (node.kind === 'pane') {
    if (node.paneId !== targetPaneId) return node
    return {
      kind: 'split',
      splitId: nextUid('split'),
      orientation,
      ratio: 0.5,
      first: node,
      second: newPane,
    }
  }
  const first = splitPaneNode(node.first, targetPaneId, orientation, newPane)
  if (first !== node.first) return { ...node, first }
  const second = splitPaneNode(node.second, targetPaneId, orientation, newPane)
  if (second !== node.second) return { ...node, second }
  return node
}

export function closePaneNode(node: SplitNode, targetPaneId: string): SplitNode | null {
  if (node.kind === 'pane') return node.paneId === targetPaneId ? null : node
  const first = closePaneNode(node.first, targetPaneId)
  if (first === null) return node.second
  const second = closePaneNode(node.second, targetPaneId)
  if (second === null) return node.first
  if (first !== node.first || second !== node.second) {
    return { ...node, first, second }
  }
  return node
}

export function setSplitRatioNode(node: SplitNode, splitId: string, ratio: number): SplitNode {
  if (node.kind === 'pane') return node
  const clamped = Math.max(0.15, Math.min(0.85, Number.isFinite(ratio) ? ratio : 0.5))
  if (node.splitId === splitId) return { ...node, ratio: clamped }
  const first = setSplitRatioNode(node.first, splitId, clamped)
  const second = setSplitRatioNode(node.second, splitId, clamped)
  if (first !== node.first || second !== node.second) return { ...node, first, second }
  return node
}

export function equalizeSplitNode(node: SplitNode): SplitNode {
  if (node.kind === 'pane') return node
  return {
    ...node,
    ratio: 0.5,
    first: equalizeSplitNode(node.first),
    second: equalizeSplitNode(node.second),
  }
}

export function splitActivePane(
  tab: WorkspaceTab,
  orientation: SplitOrientation,
  newSessionId: string,
  hostId = 'local',
): WorkspaceTab {
  const newPane = createPaneLeaf(newSessionId, hostId)
  return {
    ...tab,
    root: splitPaneNode(tab.root, tab.activePaneId, orientation, newPane),
    activePaneId: newPane.paneId,
    zoomedPaneId: null,
  }
}

export function closeTabPane(tab: WorkspaceTab, paneId: string): WorkspaceTab | null {
  const nextRoot = closePaneNode(tab.root, paneId)
  if (!nextRoot) return null
  const remaining = collectPanes(nextRoot)
  const activePaneId = remaining.some(p => p.paneId === tab.activePaneId)
    ? tab.activePaneId
    : remaining[0]!.paneId
  return {
    ...tab,
    root: nextRoot,
    activePaneId,
    zoomedPaneId: tab.zoomedPaneId === paneId ? null : tab.zoomedPaneId,
  }
}

export function toggleZoomPane(tab: WorkspaceTab, paneId?: string): WorkspaceTab {
  const target = paneId || tab.activePaneId
  if (collectPanes(tab.root).length <= 1) return { ...tab, zoomedPaneId: null }
  return {
    ...tab,
    zoomedPaneId: tab.zoomedPaneId === target ? null : target,
  }
}

export function cycleFocusPane(tab: WorkspaceTab, delta: 1 | -1): WorkspaceTab {
  const panes = collectPanes(tab.root)
  if (panes.length <= 1) return tab
  const idx = panes.findIndex(p => p.paneId === tab.activePaneId)
  const next = panes[(idx + delta + panes.length) % panes.length]!
  return { ...tab, activePaneId: next.paneId, zoomedPaneId: tab.zoomedPaneId ? next.paneId : null }
}

export function reorderTabs(tabs: WorkspaceTab[], fromId: string, toId: string): WorkspaceTab[] {
  const fromIdx = tabs.findIndex(t => t.id === fromId)
  const toIdx = tabs.findIndex(t => t.id === toId)
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return tabs
  const copy = [...tabs]
  const [moved] = copy.splice(fromIdx, 1)
  copy.splice(toIdx, 0, moved!)
  return copy
}

export function parseWorkspaceLayout(raw: unknown): WorkspaceLayout | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Partial<WorkspaceLayout>
  if (obj.version !== 1 || !Array.isArray(obj.tabs) || obj.tabs.length === 0) return null
  const validTabs = obj.tabs.filter(t => t && typeof t.id === 'string' && t.root && collectPanes(t.root).length > 0)
  if (!validTabs.length) return null
  const activeTabId = validTabs.some(t => t.id === obj.activeTabId) ? obj.activeTabId! : validTabs[0]!.id
  return { version: 1, tabs: validTabs, activeTabId }
}
