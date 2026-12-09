/**
 * Vim for .void documents: the Tiptap extension.
 *
 * It is registered once, for good, and switches itself on and off. Adding or removing a Tiptap
 * extension changes the editor's extension set, and Voiden reacts to that by throwing away each
 * tab's unsaved edits and rebuilding it, so toggling Vim by adding and removing the extension
 * would lose work. This extension stays registered, and the plugin underneath it does nothing
 * while Vim is off.
 */

import { Extension } from '@tiptap/core'
import { globalSaveFile } from '@/core/file-system/hooks'
import { createVimPlugin, vimPluginKey } from './state'
import type { Mode, VimState } from './types'
import {
  forgetEditor,
  isVimEnabled,
  onEnabledChange,
  reportEditorState,
  setActiveEditor,
  type VimMode as StoreMode,
} from '../vimStore'

let nextEditorId = 1
const editorIds = new WeakMap<object, string>()
const refreshers = new Map<string, () => void>()

function idFor(editor: object): string {
  let id = editorIds.get(editor)
  if (!id) {
    id = `doc-${nextEditorId++}`
    editorIds.set(editor, id)
  }
  return id
}

// When the setting flips, every open document redraws once so the cursor, classes and search
// bar appear or go away at once. An empty transaction changes nothing in the document, so it
// doesn't mark the tab as edited.
onEnabledChange(() => {
  for (const refresh of refreshers.values()) refresh()
})

/** Keys a popup list uses to navigate, pick and close. */
const POPUP_KEYS = new Set(['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown'])

/**
 * Whether one of Voiden's suggestion popups (the slash menu, variable suggestions, table cell
 * autocomplete) is on screen. They are all tippy popups; tippy marks a shown one with
 * data-state="visible". Only these keys are left to the popup, so Vim keeps working while,
 * say, a hover tooltip is up.
 */
function popupWantsKey(event: KeyboardEvent): boolean {
  if (!POPUP_KEYS.has(event.key)) return false
  return document.querySelector('[data-tippy-root] [data-state="visible"]') !== null
}

/** Map the library's modes onto the shared ones. */
const toStoreMode = (mode: Mode): StoreMode => mode

export const VimDocumentMode = Extension.create({
  name: 'vimMode',

  // Above the editor's own key handling, so Enter, Backspace, Tab and the arrows mean what Vim
  // says in Normal mode instead of splitting a block or indenting. The one exception is an open
  // popup, which gets its keys first (see shouldDefer below).
  priority: 1000,

  addProseMirrorPlugins() {
    const editor = this.editor
    const id = idFor(editor)

    return [
      createVimPlugin(
        {
          undo: () => (editor.commands as any).undo(),
          redo: () => (editor.commands as any).redo(),
          // Saves the active tab in this window, the same function the Save menu item ends up in.
          save: () => {
            globalSaveFile().catch(console.error)
          },
          indent: () => {
            try {
              return editor.commands.sinkListItem('listItem')
            } catch {
              return false
            }
          },
          outdent: () => {
            try {
              return editor.commands.liftListItem('listItem')
            } catch {
              return false
            }
          },
        },
        {
          isEnabled: isVimEnabled,
          shouldDefer: popupWantsKey,
          onStateChange: (state: VimState, enabled: boolean) => {
            if (!enabled) return
            reportEditorState(id, {
              mode: toStoreMode(state.mode),
              message: state.commandActive
                ? `:${state.commandQuery}`
                : state.searchActive
                  ? `/${state.searchQuery}`
                  : state.statusMessage,
            })
          },
        },
      ),
    ]
  },

  onCreate() {
    const editor = this.editor
    const id = idFor(editor)
    refreshers.set(id, () => {
      if (editor.isDestroyed) return
      editor.view.dispatch(editor.state.tr)
      // Report right away: the plugin only reports from its own update, which has just run.
      const state = vimPluginKey.getState(editor.state)
      if (state && isVimEnabled()) {
        reportEditorState(id, { mode: toStoreMode(state.mode), message: state.statusMessage })
      }
    })
  },

  onFocus() {
    setActiveEditor(idFor(this.editor))
  },

  onDestroy() {
    const id = idFor(this.editor)
    refreshers.delete(id)
    forgetEditor(id)
  },
})
