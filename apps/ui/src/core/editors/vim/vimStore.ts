/**
 * State shared by both editors, the setting and the status bar.
 *
 * Voiden has two editors (Tiptap/ProseMirror for .void documents, CodeMirror for everything
 * else) and Vim runs in each. This module is the one place that knows whether Vim is on and
 * which mode the focused editor is in. It has no dependencies, so it works the same in the
 * plugin and in tests.
 */

export type VimMode = 'normal' | 'insert' | 'replace' | 'visual' | 'visual-line' | 'visual-block'

export interface EditorReport {
  mode: VimMode
  /** A pending prompt or message the status bar should show next to the mode (e.g. a search error). */
  message?: string
}

export interface VimSnapshot {
  enabled: boolean
  /** Mode of the focused editor, or null when no Vim editor has been used yet. */
  mode: VimMode | null
  message: string
}

type Listener = () => void

interface StoreState {
  enabled: boolean
  activeEditor: string | null
  reports: Map<string, EditorReport>
  snapshotListeners: Set<Listener>
  enabledListeners: Set<Listener>
  snapshot: VimSnapshot
}

// The state hangs off globalThis because Voiden can evaluate a plugin bundle more than once in a
// page (a dev build re-imports it, and the loader may import it twice). Every copy of this
// module must see the same setting and the same editors, or each copy would run its own Vim.
const GLOBAL_KEY = '__voidenVimStore'
const g = globalThis as unknown as Record<string, StoreState | undefined>
const store: StoreState = (g[GLOBAL_KEY] ??= {
  enabled: false,
  activeEditor: null,
  reports: new Map(),
  snapshotListeners: new Set(),
  enabledListeners: new Set(),
  snapshot: { enabled: false, mode: null, message: '' },
})

function rebuildSnapshot(): void {
  const report = store.activeEditor ? store.reports.get(store.activeEditor) : undefined
  const next: VimSnapshot = {
    enabled: store.enabled,
    mode: store.enabled ? (report?.mode ?? null) : null,
    message: store.enabled ? (report?.message ?? '') : '',
  }
  // useSyncExternalStore-style consumers need a stable reference while nothing changed.
  const current = store.snapshot
  if (next.enabled === current.enabled && next.mode === current.mode && next.message === current.message) return
  store.snapshot = next
  store.snapshotListeners.forEach(listener => listener())
}

export function isVimEnabled(): boolean {
  return store.enabled
}

/** Turn Vim on or off. Editors listening through onEnabledChange refresh themselves. */
export function setVimEnabled(value: boolean): void {
  if (value === store.enabled) return
  store.enabled = value
  if (!store.enabled) store.reports.clear()
  rebuildSnapshot()
  store.enabledListeners.forEach(listener => listener())
}

/** An editor's mode changed. Reports from editors that aren't focused are kept, not shown. */
export function reportEditorState(editorId: string, report: EditorReport): void {
  store.reports.set(editorId, report)
  // The first editor to report becomes the active one, so the indicator never starts blank.
  if (store.activeEditor === null) store.activeEditor = editorId
  rebuildSnapshot()
}

/** The editor took focus: the status bar follows it. */
export function setActiveEditor(editorId: string): void {
  store.activeEditor = editorId
  rebuildSnapshot()
}

/** The editor was closed. */
export function forgetEditor(editorId: string): void {
  store.reports.delete(editorId)
  if (store.activeEditor === editorId) store.activeEditor = null
  rebuildSnapshot()
}

export function getSnapshot(): VimSnapshot {
  return store.snapshot
}

export function subscribe(listener: Listener): () => void {
  store.snapshotListeners.add(listener)
  return () => store.snapshotListeners.delete(listener)
}

/** For editors, which have to refresh when the setting flips (a CodeMirror reconfigure, a ProseMirror redraw). */
export function onEnabledChange(listener: Listener): () => void {
  store.enabledListeners.add(listener)
  return () => store.enabledListeners.delete(listener)
}

/** Test helper: back to a clean slate. */
export function resetVimStore(): void {
  store.enabled = false
  store.activeEditor = null
  store.reports.clear()
  store.snapshotListeners.clear()
  store.enabledListeners.clear()
  store.snapshot = { enabled: false, mode: null, message: '' }
}
