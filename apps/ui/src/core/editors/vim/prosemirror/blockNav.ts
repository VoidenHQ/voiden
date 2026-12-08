/**
 * Moving with j and k between the text of a .void document and the blocks that have their own
 * editor: the JSON body, script and GraphQL areas (CodeMirror) and tables. ProseMirror's own
 * vertical motion steps over those blocks, so without this the mouse is the only way in or out.
 */

import { TextSelection } from '@tiptap/pm/state'
import type { EditorState } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'

type Dir = 1 | -1

interface Target {
  pos: number
  node: PMNode
}

/** The CodeMirror editor drawn inside a block, if any. */
function embeddedCodeMirror(view: EditorView, pos: number): any | null {
  const dom = view.nodeDOM(pos) as HTMLElement | null
  const content = dom?.querySelector?.('.cm-content') as (HTMLElement & { cmView?: { view?: any } }) | null
  return content?.cmView?.view ?? null
}

/** A block worth stepping into: it holds a CodeMirror editor or editable text of its own. */
function isEnterable(view: EditorView, node: PMNode, pos: number): boolean {
  if (!node.isAtom || node.isText) return false
  if (embeddedCodeMirror(view, pos)) return true
  let hasText = false
  node.descendants((child) => {
    if (child.isTextblock) hasText = true
    return !hasText
  })
  return hasText
}

/** The nearest enterable block between two positions, in the direction of travel. */
function findBlockBetween(
  view: EditorView,
  state: EditorState,
  from: number,
  to: number,
  dir: Dir,
): Target | null {
  const found: Target[] = []
  const lo = Math.max(0, Math.min(from, to))
  const hi = Math.min(state.doc.content.size, Math.max(from, to))
  state.doc.nodesBetween(lo, hi, (node, pos) => {
    if (node.isAtom && !node.isText) {
      const inside = dir === 1 ? pos >= from : pos + node.nodeSize <= from
      if (inside && isEnterable(view, node, pos)) found.push({ pos, node })
      return false
    }
    return true
  })
  if (found.length === 0) return null
  return dir === 1 ? found[0] : found[found.length - 1]
}

/** Put the cursor inside a block: its CodeMirror editor, or the first/last text line of it. */
function enter(view: EditorView, target: Target, dir: Dir): boolean {
  const cm = embeddedCodeMirror(view, target.pos)
  if (cm) {
    const line = dir === 1 ? cm.state.doc.line(1) : cm.state.doc.line(cm.state.doc.lines)
    cm.focus()
    cm.dispatch({ selection: { anchor: line.from }, scrollIntoView: true })
    return true
  }
  let textPos = -1
  target.node.descendants((child, offset) => {
    if (!child.isTextblock) return true
    const start = target.pos + 1 + offset + 1
    if (dir === 1) {
      if (textPos < 0) textPos = start
    } else {
      textPos = start
    }
    return false
  })
  if (textPos < 0) return false
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, textPos)).scrollIntoView())
  view.focus()
  return true
}

/**
 * Called when j or k would step over a block: if one with its own editor lies in the way, move
 * into it. `from` is where the cursor leaves (the end of its line going down, the start going up)
 * and `to` where the ordinary motion would have put it.
 */
export function enterBlockInWay(view: EditorView, from: number, to: number, dir: Dir): boolean {
  const target = findBlockBetween(view, view.state, from, to, dir)
  return target ? enter(view, target, dir) : false
}

/**
 * Called from an embedded CodeMirror editor when j or k runs off its last or first line: move to
 * the next line of the document in that direction, or into the next block with its own editor.
 */
export function leaveEmbeddedEditor(pmView: EditorView, cmDom: HTMLElement, dir: Dir): boolean {
  const { state } = pmView
  let own: Target | null = null
  state.doc.descendants((node, pos) => {
    if (own) return false
    if (node.isAtom && !node.isText) {
      const dom = pmView.nodeDOM(pos) as HTMLElement | null
      if (dom?.contains(cmDom)) own = { pos, node }
      return false
    }
    return true
  })
  if (!own) return false
  const here = own as Target
  const edge = dir === 1 ? here.pos + here.node.nodeSize : here.pos

  // The next piece of the document in that direction: a text line or another block.
  let next: { target: Target; text: boolean } | null = null
  const lo = dir === 1 ? edge : 0
  const hi = dir === 1 ? state.doc.content.size : edge
  state.doc.nodesBetween(lo, hi, (node, pos) => {
    if (node.isAtom && !node.isText) {
      if (isEnterable(pmView, node, pos)) {
        const candidate = { target: { pos, node }, text: false }
        if (dir === 1 ? !next : true) next = candidate
      }
      return false
    }
    if (node.isTextblock) {
      const candidate = { target: { pos, node }, text: true }
      if (dir === 1 ? !next : true) next = candidate
      return false
    }
    return true
  })
  if (!next) return false
  const chosen = next as { target: Target; text: boolean }
  if (!chosen.text) return enter(pmView, chosen.target, dir)
  const start = chosen.target.pos + 1
  const pos = dir === 1 ? start : start + chosen.target.node.content.size
  pmView.dispatch(pmView.state.tr.setSelection(TextSelection.create(pmView.state.doc, pos)).scrollIntoView())
  pmView.focus()
  return true
}
