/**
 * Styles for Vim in .void documents. The build turns .css imports into nothing, so the
 * stylesheet is injected from a string, as other plugins do. Colours come from the app's theme
 * variables, so they follow light and dark themes instead of the library's fixed light colours.
 */

const STYLE_ID = 'voiden-vim-styles'

export const VIM_STYLES = `
/* Hide the native caret outside Insert and Replace; the block cursor is drawn instead. */
.vim-mode-normal,
.vim-mode-visual,
.vim-mode-visual-line {
  caret-color: transparent;
}
.vim-mode-insert,
.vim-mode-replace {
  caret-color: auto;
}

/* The library outlines the cursor of an editor that has lost focus. With several editors in one
   document (text, JSON body, scripts) that reads as a second cursor, so only the focused editor
   shows one. */
.cm-editor:not(.cm-focused) .cm-fat-cursor {
  outline: none !important;
  background: none !important;
}

.vim-block-cursor {
  background: rgb(var(--common-accent, 59 130 246) / 0.75);
  color: var(--editor-bg, #fff);
  border-radius: 1px;
}
.vim-block-cursor-eol {
  background: rgb(var(--common-accent, 59 130 246) / 0.75);
  border-radius: 1px;
}

.vim-visual-selection,
.vim-visual-selection-line {
  background: var(--ui-selection-normal, rgba(59, 130, 246, 0.3));
}
.vim-mode-visual ::selection,
.vim-mode-visual-line ::selection {
  background: transparent;
}

.vim-search-match {
  background: rgb(var(--common-accent, 59 130 246) / 0.2);
  border-radius: 2px;
}
.vim-search-match-current {
  background: rgb(var(--common-accent, 59 130 246) / 0.45);
  border-radius: 2px;
}

.vim-search-bar {
  display: flex;
  align-items: center;
  padding: 4px 8px;
  background: var(--ui-panel-bg, #f8f8f8);
  border-top: 1px solid var(--ui-line, #e0e0e0);
  font-family: 'SF Mono', 'Fira Code', 'Fira Mono', 'Roboto Mono', monospace;
  font-size: 13px;
  min-height: 28px;
  color: var(--editor-fg, #333);
}
.vim-search-prefix { color: var(--syntax-comment, #666); margin-right: 2px; }
.vim-search-input { white-space: pre; }
.vim-search-cursor { animation: vim-cursor-blink 1s step-end infinite; }
@keyframes vim-cursor-blink { 50% { opacity: 0; } }

/* The file editors hide every CodeMirror panel (their own search box is custom), which would
   also hide Vim's / and : prompt. Show the panel only when it holds Vim's prompt. */
.cm-editor .cm-panels.cm-panels-bottom:has(.cm-vim-panel) {
  display: block !important;
  max-width: none !important;
  width: auto !important;
  background: var(--ui-panel-bg, var(--panel, #fff)) !important;
  border-top: 1px solid var(--ui-line, #ccc) !important;
  color: var(--editor-fg, inherit);
}
.cm-vim-panel { padding: 2px 8px; font-family: var(--font-family-mono, monospace); }
.cm-vim-panel input {
  background: transparent !important;
  border: none !important;
  outline: none !important;
  color: inherit !important;
  font: inherit !important;
  min-width: 0 !important;
  height: auto !important;
  padding: 0 !important;
}
`

export function injectStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = VIM_STYLES
  document.head.appendChild(style)
}
