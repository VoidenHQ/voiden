import { EditorState, Selection, Transaction, TextSelection } from '@tiptap/pm/state'
import { VimState } from './types'
import { lineBounds } from './utils'

/**
 * Update the visual selection based on anchor and new head position.
 */
export function updateVisualSelection(
  state: EditorState,
  tr: Transaction,
  vimState: VimState,
  newHead: number,
): Transaction {
  if (vimState.visualAnchor === null) return tr

  const anchor = vimState.visualAnchor
  const head = newHead

  if (vimState.mode === 'visual') {
    // Characterwise visual: select from anchor to head
    // In vim, visual selection is inclusive. We extend head by 1 when head >= anchor
    let selFrom: number, selTo: number
    if (head >= anchor) {
      selFrom = anchor
      selTo = Math.min(head + 1, state.doc.content.size)
    } else {
      selFrom = head
      selTo = Math.min(anchor + 1, state.doc.content.size)
    }

    try {
      tr.setSelection(TextSelection.create(tr.doc, selFrom, selTo))
    } catch {
      // leave as-is
    }
  } else if (vimState.mode === 'visual-line') {
    // Linewise visual: select full lines from anchor to head
    const { from, to } = linewiseBounds(state, anchor, newHead)

    try {
      // lineBounds are positions between blocks, which can't hold a text selection: the
      // browser's own selection round trip moves them, and the selection collapses to a point
      // on the wrong line. Select the text inside those lines instead. The lines themselves
      // are worked out from the anchor and head by getVisualRange, not read back from here.
      const inside = insideText(state, from, to)
      tr.setSelection(TextSelection.create(tr.doc, inside.from, inside.to))
    } catch {
      // leave as-is
    }
  }

  tr.scrollIntoView()
  return tr
}

/** The full lines between two positions, as positions between blocks. */
function linewiseBounds(state: EditorState, a: number, b: number): { from: number; to: number } {
  const first = lineBounds(state, a)
  const second = lineBounds(state, b)
  return { from: Math.min(first.from, second.from), to: Math.max(first.to, second.to) }
}

/** The first text position at or after `from` and the last one at or before `to`. */
function insideText(state: EditorState, from: number, to: number): { from: number; to: number } {
  const start = Selection.findFrom(state.doc.resolve(from), 1, true)
  const end = Selection.findFrom(state.doc.resolve(to), -1, true)
  const insideFrom = start ? start.from : from
  const insideTo = end ? end.to : to
  return insideTo >= insideFrom ? { from: insideFrom, to: insideTo } : { from: insideFrom, to: insideFrom }
}

/**
 * Get the effective selection range for visual mode operations (y, d, c, x).
 * Returns the from/to positions and whether it's a linewise operation.
 */
export function getVisualRange(
  state: EditorState,
  vimState: VimState,
): { from: number; to: number; linewise: boolean } | null {
  if (vimState.visualAnchor === null) return null

  if (vimState.mode === 'visual-line') {
    // From the anchor and head lines, not from state.selection: see updateVisualSelection.
    const { from, to } = linewiseBounds(state, vimState.visualAnchor, vimState.visualHead ?? vimState.visualAnchor)
    return { from, to, linewise: true }
  }

  const { from, to } = state.selection
  return { from, to, linewise: false }
}
