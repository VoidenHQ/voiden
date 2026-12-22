/**
 * Vim for the CodeMirror editors: Markdown, JSON, YAML and other plain files, and the code
 * areas inside .void files (request bodies, scripts, GraphQL queries).
 *
 * One extension is registered with Voiden for good, and the Vim part sits in a Compartment so
 * it can be switched on and off in every open editor without recreating them. Recreating an
 * editor drops its undo history and scroll position, and Voiden throws away unsaved edits when
 * the set of registered extensions changes.
 */

import { Compartment, Prec, type Extension } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import { redo, undo } from '@codemirror/commands'
import { Vim, getCM, vim } from '@replit/codemirror-vim'
import { globalSaveFile } from '@/core/file-system/hooks'
import { leaveEmbeddedEditor } from '../prosemirror/blockNav'
import {
  forgetEditor,
  isVimEnabled,
  onEnabledChange,
  reportEditorState,
  setActiveEditor,
  type VimMode,
} from '../vimStore'

const vimCompartment = new Compartment()

// The extension is built once. `status: false` keeps the editor free of a second status line:
// the mode shows in Voiden's own status bar. The `:` prompt still opens as a panel at the bottom
// of the editor, because that is how the library draws its dialogs.
let vimExtension: Extension | null = null
const getVimExtension = (): Extension => (vimExtension ??= Prec.high(vim({ status: false })))

interface LiveEditor {
  id: string
  view: EditorView
  detach?: () => void
}

let nextEditorId = 1
const liveEditors = new Map<EditorView, LiveEditor>()

/** The library names modes "visual line" and "visual block". */
function toStoreMode(mode: string): VimMode {
  switch (mode) {
    case 'insert':
      return 'insert'
    case 'replace':
      return 'replace'
    case 'visual':
      return 'visual'
    case 'visual line':
      return 'visual-line'
    case 'visual block':
      return 'visual-block'
    default:
      return 'normal'
  }
}

/** Switch Vim on or off in one editor and (re)attach the mode listener. */
function sync(live: LiveEditor): void {
  const { view } = live
  const on = isVimEnabled()
  
  live.detach?.()
  live.detach = undefined

  view.dispatch({ effects: vimCompartment.reconfigure(on ? getVimExtension() : []) })
  if (!on) return

  const cm = getCM(view)
    if (!cm) return
  const onModeChange = (event: { mode: string; subMode?: string }) => {
    const mode = event.subMode ? `${event.mode} ${event.subMode === 'linewise' ? 'line' : 'block'}` : event.mode
    reportEditorState(live.id, { mode: toStoreMode(mode) })
  }
  cm.on('vim-mode-change', onModeChange)
  live.detach = () => cm.off('vim-mode-change', onModeChange)
  reportEditorState(live.id, { mode: 'normal' })
  if (view.hasFocus) setActiveEditor(live.id)
}

onEnabledChange(() => {
  for (const live of liveEditors.values()) {
    if (!live.view.dom.isConnected) continue
    sync(live)
  }
})

/**
 * Save the active file with the app's own save function, the one the Save menu item ends up in.
 * It saves whichever tab is active in this window, document or code, and handles locked projects.
 */
function saveActiveFile(): void {
  globalSaveFile().catch(console.error)
}

/**
 * Make yank, delete and change in the unnamed register also go to the system clipboard, and let
 * `p` see text copied elsewhere (the register is refreshed from the clipboard when an editor
 * gains focus). The library keeps its registers in memory only.
 */
let lastClipboardWrite = ''
let clipboardHooked = false
function hookClipboard(): void {
  if (clipboardHooked) return
  clipboardHooked = true
  const controller = Vim.getRegisterController() as any
  const original = controller.pushText.bind(controller)
  controller.pushText = (registerName: string | null | undefined, operator: string, text: string, linewise?: boolean, blockwise?: boolean) => {
    original(registerName, operator, text, linewise, blockwise)
    const unnamed = !registerName || registerName === '"'
    if (!unnamed || !isVimEnabled() || typeof text !== 'string') return
    const out = linewise && !text.endsWith('\n') ? text + '\n' : text
    lastClipboardWrite = out
    void navigator.clipboard?.writeText(out).catch(() => {})
  }
}

/** Load the system clipboard into the unnamed register if it changed since Vim last wrote it. */
function pullClipboard(): void {
  if (!isVimEnabled()) return
  void navigator.clipboard
    ?.readText()
    .then((text) => {
      if (!text || text === lastClipboardWrite) return
      lastClipboardWrite = text
      const controller = Vim.getRegisterController() as any
      const linewise = text.endsWith('\n')
      // Go through the original so this refresh isn't written straight back to the clipboard.
      controller.unnamedRegister?.setText?.(text, linewise)
    })
    .catch(() => {})
}

/**
 * `da"`, `ca"` and `ya"` (and the same for ' and `): the library leaves the space next to the
 * quotes behind, so `say "hi" now` becomes `say  now`. Vim takes the space after the closing
 * quote, or the one before the opening quote when nothing follows.
 */
function quoteRange(cm: any, quote: string): { line: number; from: number; to: number } | null {
  const cursor = cm.getCursor()
  const line: string = cm.getLine(cursor.line)
  const quotes: number[] = []
  for (let i = 0; i < line.length; i++) if (line[i] === quote && line[i - 1] !== '\\') quotes.push(i)
  let open = -1
  let close = -1
  for (let i = 0; i + 1 < quotes.length; i += 2) {
    if (quotes[i] <= cursor.ch && cursor.ch <= quotes[i + 1]) {
      open = quotes[i]
      close = quotes[i + 1]
      break
    }
  }
  if (open < 0) return null
  let from = open
  let to = close + 1
  if (to < line.length && /\s/.test(line[to])) {
    while (to < line.length && /\s/.test(line[to])) to++
  } else {
    while (from > 0 && /\s/.test(line[from - 1])) from--
  }
  return { line: cursor.line, from, to }
}

function aroundQuote(cm: any, op: 'd' | 'c' | 'y', quote: string): void {
  const range = quoteRange(cm, quote)
  if (!range) return
  const { from, to } = range
  const cursor = { line: range.line }
  const text = cm.getLine(range.line).slice(from, to)
  Vim.getRegisterController().pushText('"', op === 'y' ? 'yank' : 'delete', text, false)
  if (op === 'y') return
  cm.replaceRange('', { line: cursor.line, ch: from }, { line: cursor.line, ch: to })
  cm.setCursor({ line: cursor.line, ch: from })
  if (op === 'c') Vim.handleKey(cm, 'i', 'mapping')
}

// What `.` repeats after `da"`. The library doesn't know about these edits, so Voiden keeps the
// last one itself and forgets it as soon as anything else changes the document.
let lastAroundQuote: { quote: string; op: 'd' | 'c' } | null = null
let applyingAroundQuote = false
const forgetAroundQuote = EditorView.updateListener.of((update) => {
  // Typing the replacement text after `ca"` changes the document too, and must not forget it.
  const typing = (getCM(update.view) as any)?.state?.vim?.insertMode
  if (update.docChanged && !applyingAroundQuote && !typing) lastAroundQuote = null
})

// `o`, `O` and `cc` open or empty a line and then take the typed text, and the library records
// those as two undo steps, so one `u` would leave a blank line behind. Vim undoes the whole thing
// in one go. Voiden remembers the text before such a command; after a `u`, if one more undo gets
// back to exactly that text, it takes it, and otherwise it puts things back as they were.
const beforeLineEdit = new WeakMap<EditorView, string[]>()

function noteLineEdit(view: EditorView, event: KeyboardEvent, cm: any): void {
  const vimState = cm?.state?.vim
  if (!vimState || vimState.insertMode || vimState.visualMode) return
  const input = vimState.inputState
  const idle = !input?.operator && !input?.keyBuffer?.length
  const startsLineEdit =
    (idle && (event.key === 'o' || event.key === 'O' || event.key === 'S')) ||
    (event.key === 'c' && input?.operator === 'change' && !input?.keyBuffer?.length)
  if (!startsLineEdit) return
  const stack = beforeLineEdit.get(view) ?? []
  stack.push(view.state.doc.toString())
  if (stack.length > 20) stack.shift()
  beforeLineEdit.set(view, stack)
}

// The full text before a double undo, so Ctrl-r can bring it all back in one go too.
const redoTargets = new WeakMap<EditorView, string[]>()

function finishLineEditUndo(view: EditorView, preUndo: string): void {
  const stack = beforeLineEdit.get(view)
  const before = stack?.pop()
  if (before === undefined || view.state.doc.toString() === before) return
  if (!undo(view)) return
  if (view.state.doc.toString() !== before) {
    redo(view)
    return
  }
  const targets = redoTargets.get(view) ?? []
  targets.push(preUndo)
  redoTargets.set(view, targets)
}

function finishLineEditRedo(view: EditorView): void {
  const target = redoTargets.get(view)?.pop()
  if (target === undefined || view.state.doc.toString() === target) return
  if (!redo(view)) return
  if (view.state.doc.toString() !== target) undo(view)
}

/** The quote key that finishes a pending `da`, `ca` or `ya`: handled here, before the library sees it. */
const aroundQuoteKey = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (isVimEnabled() && event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'r') {
        const vimState = (getCM(view) as any)?.state?.vim
        if (vimState && !vimState.insertMode && !vimState.visualMode) setTimeout(() => finishLineEditRedo(view), 0)
        return false
      }
      if (!isVimEnabled() || event.metaKey || event.ctrlKey || event.altKey) return false
      {
        const cm = getCM(view) as any
        const vimState = cm?.state?.vim
        const input = vimState?.inputState
        if (event.key === 'u' && vimState && !vimState.insertMode && !vimState.visualMode && !input?.operator && !input?.keyBuffer?.length) {
          const preUndo = view.state.doc.toString()
          setTimeout(() => finishLineEditUndo(view, preUndo), 0)
        } else {
          noteLineEdit(view, event, cm)
        }
      }
      if ((event.key === 'j' || event.key === 'k') && !event.shiftKey) {
        // Inside a .void document, j on the last line or k on the first line leaves the code
        // area for the document around it.
        const host = view.dom.closest('.ProseMirror') as (HTMLElement & { editor?: { view?: any } }) | null
        const cm = getCM(view) as any
        const vimState = cm?.state?.vim
        const input = vimState?.inputState
        const idle = vimState && !vimState.insertMode && !vimState.visualMode && !input?.operator && !input?.keyBuffer?.length && !input?.prefixRepeat?.length
        if (host?.editor?.view && idle) {
          const line = view.state.doc.lineAt(view.state.selection.main.head).number
          const edge = event.key === 'j' ? line === view.state.doc.lines : line === 1
          if (edge && leaveEmbeddedEditor(host.editor.view, view.dom, event.key === 'j' ? 1 : -1)) {
            event.preventDefault()
            return true
          }
        }
      }
      if (event.key === '.' && lastAroundQuote) {
        const cm = getCM(view) as any
        const input = cm?.state?.vim?.inputState
        const vimState = cm?.state?.vim
        if (!input?.operator && !input?.keyBuffer?.length && !vimState?.insertMode && !vimState?.visualMode) {
          event.preventDefault()
          applyingAroundQuote = true
          const { quote, op } = lastAroundQuote
          aroundQuote(cm, op, quote)
          if (op === 'c') {
            // Put back what was typed last time, then leave Insert mode.
            const typed = (Vim.getRegisterController() as any).getRegister?.('.')?.toString?.() ?? ''
            const at = cm.getCursor()
            cm.replaceRange(typed, at)
            Vim.handleKey(cm, '<Esc>', 'mapping')
          }
          applyingAroundQuote = false
          return true
        }
      }
      if (event.key !== '"' && event.key !== "'" && event.key !== '`') return false
      const cm = getCM(view) as any
      const input = cm?.state?.vim?.inputState
      if (cm?.state?.vim?.visualMode && input?.keyBuffer?.length === 1 && input.keyBuffer[0] === 'a') {
        // v a " : select the quotes and the space next to them, as Vim does.
        const range = quoteRange(cm, event.key)
        if (!range) return false
        event.preventDefault()
        // Esc clears the pending `a`, `v` starts a fresh selection, and then the selection is set.
        Vim.handleKey(cm, '<Esc>', 'mapping')
        Vim.handleKey(cm, 'v', 'mapping')
        cm.setSelection({ line: range.line, ch: range.from }, { line: range.line, ch: range.to })
        return true
      }
      const op = ({ delete: 'd', change: 'c', yank: 'y' } as Record<string, 'd' | 'c' | 'y'>)[input?.operator]
      if (!op || input.keyBuffer?.length !== 1 || input.keyBuffer[0] !== 'a') return false
      event.preventDefault()
      Vim.handleKey(cm, '<Esc>', 'mapping')
      applyingAroundQuote = true
      aroundQuote(cm, op, event.key)
      applyingAroundQuote = false
      lastAroundQuote = op === 'y' ? null : { quote: event.key, op }
      return true
    },
  }),
)

let exCommandsDefined = false
function defineExCommands(): void {
  if (exCommandsDefined) return
  exCommandsDefined = true

  // Shown next to the mode in the status bar for a few seconds.
  const notify = (cm: any, message: string) => {
    const view = cm?.cm6 as EditorView | undefined
    const live = view && liveEditors.get(view)
    if (!live) return
    reportEditorState(live.id, { mode: toStoreMode(cm.state?.vim?.visualMode ? 'visual' : cm.state?.vim?.insertMode ? 'insert' : 'normal'), message })
    setTimeout(() => reportEditorState(live.id, { mode: 'normal' }), 4000)
  }
  const write = () => saveActiveFile()

  Vim.defineEx('write', 'w', write)
  Vim.defineEx('xit', 'x', write)
  Vim.defineEx('wq', 'wq', (cm: any) => {
    write()
    notify(cm, 'Saved. Close the tab with Cmd/Ctrl+W.')
  })
  Vim.defineEx('quit', 'q', (cm: any) => notify(cm, 'Close the tab with Cmd/Ctrl+W.'))
}

class VimEditorPlugin {
  private live: LiveEditor

  constructor(view: EditorView) {
    this.live = { id: `code-${nextEditorId++}`, view }
        liveEditors.set(view, this.live)
    defineExCommands()
    hookClipboard()
    // A view can't be reconfigured from inside its own construction, so turn Vim on right after.
    if (isVimEnabled()) {
      queueMicrotask(() => {
        if (liveEditors.has(view) && view.dom.isConnected) sync(this.live)
      })
    }
  }

  destroy() {
    this.live.detach?.()
    liveEditors.delete(this.live.view)
    forgetEditor(this.live.id)
  }
}

const focusTracker = EditorView.domEventHandlers({
  focus(_event, view) {
    const live = liveEditors.get(view)
    if (live && isVimEnabled()) {
      setActiveEditor(live.id)
      pullClipboard()
    }
    return false
  },
  // CodeMirror only re-evaluates its focus class (cm-focused) on its next update, and nothing
  // forces one on blur. After j or k carries the cursor out of an embedded editor, the editor
  // kept looking focused, with a live cursor beside the real one, for up to a second.
  blur(_event, view) {
    setTimeout(() => {
      if (view.dom.isConnected && !view.hasFocus) view.update([])
    }, 0)
    return false
  },
})

/** The one extension registered with Voiden. Cheap while Vim is off: an empty compartment. */
export const vimCodeMirrorExtension: Extension = [
  vimCompartment.of([]),
  ViewPlugin.fromClass(VimEditorPlugin),
  focusTracker,
  aroundQuoteKey,
  forgetAroundQuote,
]
