import {
  Plugin,
  PluginKey,
  EditorState,
  Selection,
  Transaction,
} from '@tiptap/pm/state'
import { Decoration, DecorationSet, EditorView } from '@tiptap/pm/view'
import { VimState, VimEditorCommands, defaultVimState } from './types'
import { handleKeyDown } from './keyHandler'
import { findAllMatches } from './utils'

export const vimPluginKey = new PluginKey<VimState>('vimMode')

export interface VimPluginOptions {
  /**
   * While this returns false the plugin does nothing at all: it handles no keys, adds no
   * cursor, classes or highlights, and leaves the search bar hidden. Called on every event, so
   * it can follow a setting that changes at runtime. Defaults to always on.
   */
  isEnabled?: () => boolean
  /** Called when the mode or the search prompt changes, and once when the plugin is turned off. */
  onStateChange?: (state: VimState, enabled: boolean) => void
  /**
   * Return true to leave a key press to the rest of the editor. The host uses it to let an open
   * popup (the slash menu, variable suggestions) have Esc, Enter, Tab and the arrows first.
   */
  shouldDefer?: (event: KeyboardEvent) => boolean
}

/** Back to a fresh state, keeping the register so a yank survives turning Vim off and on. */
function resetVimState(vimState: VimState) {
  const register = vimState.register
  Object.assign(vimState, defaultVimState(), { register })
}

export function createVimPlugin(
  commands: VimEditorCommands,
  options: VimPluginOptions = {},
): Plugin<VimState> {
  const vimState = defaultVimState()
  const isEnabled = options.isEnabled ?? (() => true)
  // Whether this document view has focus. The block cursor is drawn from the selection, which
  // outlives focus: a block with its own editor (JSON body, script) sits inside this view's DOM,
  // so moving into it blurs the view while its selection stays put. Without this the old spot
  // keeps a block cursor next to the real one.
  let viewFocused = false

  return new Plugin<VimState>({
    key: vimPluginKey,

    state: {
      init(): VimState {
        return vimState
      },
      apply(tr: Transaction, value: VimState): VimState {
        // Map mark positions through document changes
        if (tr.docChanged && Object.keys(value.marks).length > 0) {
          const newMarks: Record<string, number> = {}
          for (const [key, pos] of Object.entries(value.marks)) {
            newMarks[key] = tr.mapping.map(pos)
          }
          value.marks = newMarks
        }
        return value
      },
    },

    view(editorView) {
      viewFocused = editorView.hasFocus()

      // Create search bar element
      const searchBar = document.createElement('div')
      searchBar.className = 'vim-search-bar'
      searchBar.style.display = 'none'

      const searchPrefix = document.createElement('span')
      searchPrefix.className = 'vim-search-prefix'
      searchPrefix.textContent = '/'
      searchBar.appendChild(searchPrefix)

      const searchInput = document.createElement('span')
      searchInput.className = 'vim-search-input'
      searchBar.appendChild(searchInput)

      const searchCursor = document.createElement('span')
      searchCursor.className = 'vim-search-cursor'
      searchCursor.textContent = '\u2588'
      searchBar.appendChild(searchCursor)

      // Insert after the editor
      editorView.dom.parentNode?.insertBefore(
        searchBar,
        editorView.dom.nextSibling,
      )

      let lastReported = ''
      let wasEnabled = false
      const report = (enabled: boolean) => {
        // Only the parts the status bar shows, so typing in the editor doesn't re-render it.
        const signature = `${enabled}|${vimState.mode}|${vimState.searchActive}|${vimState.commandActive}|${vimState.commandActive ? vimState.commandQuery : vimState.searchActive ? vimState.searchQuery : ''}|${vimState.statusMessage}`
        if (signature === lastReported) return
        lastReported = signature
        options.onStateChange?.(vimState, enabled)
      }

      return {
        update() {
          const enabled = isEnabled()
          if (!enabled) {
            if (wasEnabled) resetVimState(vimState)
            wasEnabled = false
            searchBar.style.display = 'none'
            report(false)
            return
          }
          wasEnabled = true
          if (vimState.searchActive || vimState.commandActive) {
            searchBar.style.display = 'flex'
            searchPrefix.textContent = vimState.commandActive ? ':' : '/'
            searchInput.textContent = vimState.commandActive ? vimState.commandQuery : vimState.searchQuery
          } else {
            searchBar.style.display = 'none'
          }
          report(true)
        },
        destroy() {
          searchBar.remove()
        },
      }
    },

    props: {
      handleDOMEvents: {
        // Redraw when focus moves, so the block cursor follows it. An empty transaction changes
        // nothing in the document, so it doesn't mark the tab as edited.
        focus: (view: EditorView) => {
          if (!viewFocused) {
            viewFocused = true
            if (isEnabled()) view.dispatch(view.state.tr)
          }
          return false
        },
        blur: (view: EditorView) => {
          if (viewFocused) {
            viewFocused = false
            if (isEnabled()) view.dispatch(view.state.tr)
          }
          return false
        },
        mouseup: (view: EditorView) => {
          if (!isEnabled()) return false
          setTimeout(() => {
            const { from, to } = view.state.selection
            if (from !== to && vimState.mode === 'normal') {
              // Native selection in normal mode → enter visual mode
              vimState.mode = 'visual'
              vimState.visualAnchor = from
              vimState.visualHead = to > from ? to - 1 : from
              view.dispatch(view.state.tr)
            } else if (
              from === to &&
              (vimState.mode === 'visual' || vimState.mode === 'visual-line')
            ) {
              // Click (empty selection) in visual mode → exit to normal
              vimState.mode = 'normal'
              vimState.visualAnchor = null
              vimState.visualHead = null
              view.dispatch(view.state.tr)
            }
          }, 0)
          return false
        },
      },

      handleKeyDown(view: any, event: any) {
        if (!isEnabled()) return false
        if (options.shouldDefer?.(event)) return false
        return handleKeyDown(view, event, vimState, commands)
      },

      handleTextInput(
        _view: EditorView,
        _from: number,
        _to: number,
        text: string,
      ) {
        if (!isEnabled()) return false
        if (vimState.isTrackingInsert) {
          vimState.insertTextBuffer += text
        }
        return false
      },

      attributes(_state: any): { [name: string]: string } {
        if (!isEnabled()) return {}
        return {
          'data-vim-mode': vimState.mode,
          class: `vim-mode vim-mode-${vimState.mode}`,
        }
      },

      decorations(state: EditorState) {
        if (!isEnabled()) return DecorationSet.empty
        const decorations: Decoration[] = []
        const cursorPos = vimState.visualHead ?? state.selection.$head.pos

        if (vimState.mode !== 'insert' && vimState.mode !== 'replace') {
          // Block cursor, only in the view that has focus
          try {
            let $pos = state.doc.resolve(cursorPos)
            // If at document root (depth 0), find nearest textblock
            if ($pos.depth === 0) {
              const sel =
                Selection.findFrom($pos, 1, true) ||
                Selection.findFrom($pos, -1, true)
              if (sel) $pos = sel.$from
            }
            if (viewFocused && $pos.depth > 0) {
              const lineEnd = $pos.end($pos.depth)
              if (cursorPos < lineEnd) {
                decorations.push(
                  Decoration.inline(cursorPos, cursorPos + 1, {
                    class: 'vim-block-cursor',
                  }),
                )
              } else {
                decorations.push(
                  Decoration.widget(
                    cursorPos,
                    () => {
                      const span = document.createElement('span')
                      span.className = 'vim-block-cursor-eol'
                      span.textContent = '\u00a0'
                      return span
                    },
                    { side: 0 },
                  ),
                )
              }
            }
          } catch {
            // Position invalid, skip cursor decoration
          }

          // Visual selection highlight via decoration (more reliable than ::selection)
          if (
            (vimState.mode === 'visual' || vimState.mode === 'visual-line') &&
            state.selection.from < state.selection.to
          ) {
            decorations.push(
              Decoration.inline(state.selection.from, state.selection.to, {
                class: 'vim-visual-selection',
              }),
            )

            // Inline decorations won't visibly highlight empty textblocks, so
            // add a block-level decoration for selected empty lines.
            state.doc.nodesBetween(
              state.selection.from,
              state.selection.to,
              (node, pos) => {
                if (
                  node.isTextblock &&
                  node.content.size === 0 &&
                  state.selection.from <= pos + node.nodeSize &&
                  state.selection.to >= pos
                ) {
                  decorations.push(
                    Decoration.node(pos, pos + node.nodeSize, {
                      class: 'vim-visual-selection-line',
                    }),
                  )
                }
              },
            )
          }
        }

        // Search match highlights (visible in all modes)
        const activeSearchTerm = vimState.searchActive
          ? vimState.searchQuery
          : vimState.searchHighlightsVisible
            ? vimState.searchTerm
            : ''
        if (activeSearchTerm) {
          const wholeWord = !vimState.searchActive && vimState.searchWholeWord
          const matches = findAllMatches(state, activeSearchTerm, wholeWord)
          for (const matchPos of matches) {
            const end = matchPos + activeSearchTerm.length
            if (end <= state.doc.content.size) {
              const isCurrent = matchPos <= cursorPos && cursorPos < end
              decorations.push(
                Decoration.inline(matchPos, end, {
                  class: isCurrent
                    ? 'vim-search-match-current'
                    : 'vim-search-match',
                }),
              )
            }
          }
        }

        return decorations.length > 0
          ? DecorationSet.create(state.doc, decorations)
          : DecorationSet.empty
      },
    },
  })
}

/**
 * Get the current vim state from an EditorState.
 */
export function getVimStateFromEditorState(
  state: EditorState,
): VimState | null {
  return vimPluginKey.getState(state) ?? null
}
