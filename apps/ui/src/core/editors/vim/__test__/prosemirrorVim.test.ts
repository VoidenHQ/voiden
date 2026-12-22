import { afterEach, describe, expect, it, vi } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import { createVimPlugin, vimPluginKey } from '../prosemirror/state'
import { getVisualRange, updateVisualSelection } from '../prosemirror/visual'
import { defaultVimState } from '../prosemirror/types'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 } },
      parseDOM: [{ tag: 'h1' }],
      toDOM: node => [`h${node.attrs.level}`, 0],
    },
    text: { group: 'inline' },
  },
})
const p = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : [])
const heading = (text: string) => schema.node('heading', { level: 1 }, [schema.text(text)])

const views: EditorView[] = []
afterEach(() => {
  while (views.length) views.pop()!.destroy()
})

function mount(enabled: () => boolean, onStateChange?: (s: any, e: boolean) => void) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const doc = schema.node('doc', null, [heading('Title'), p('First line'), p('Second line')])
  const view = new EditorView(host, {
    state: EditorState.create({
      doc,
      plugins: [createVimPlugin({ undo: () => false, redo: () => false }, { isEnabled: enabled, onStateChange })],
    }),
  })
  views.push(view)
  return view
}

/** Focus a position inside the paragraph that holds `text`, as a click would. */
function cursorIn(view: EditorView, text: string, offset = 0) {
  let pos = -1
  view.state.doc.descendants((node, at) => {
    if (pos < 0 && node.isText && node.text!.includes(text)) pos = at + node.text!.indexOf(text) + offset
  })
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
}

const key = (k: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
const press = (view: EditorView, k: string, init: KeyboardEventInit = {}) =>
  !!view.someProp('handleKeyDown', f => f(view, key(k, init)))
const text = (view: EditorView) => view.state.doc.textBetween(0, view.state.doc.content.size, '|')
const mode = (view: EditorView) => vimPluginKey.getState(view.state)!.mode

describe('the on/off switch', () => {
  it('voiden test : while off, it handles no keys and adds no classes or cursor', () => {
    const view = mount(() => false)
    cursorIn(view, 'First line')
    expect(press(view, 'x')).toBe(false)
    expect(press(view, 'd')).toBe(false)
    expect(press(view, 'Escape')).toBe(false)
    expect(view.dom.className).not.toContain('vim-mode')
    expect(view.dom.getAttribute('data-vim-mode')).toBeNull()
    expect(view.dom.querySelector('.vim-block-cursor, .vim-block-cursor-eol')).toBeNull()
    expect(text(view)).toBe('Title|First line|Second line')
  })

  it('voiden test : while on, it starts in Normal mode with a block cursor and handles keys', () => {
    const view = mount(() => true)
    cursorIn(view, 'First line')
    view.dispatch(view.state.tr)
    expect(view.dom.getAttribute('data-vim-mode')).toBe('normal')
    expect(view.dom.className).toContain('vim-mode-normal')
    expect(press(view, 'x')).toBe(true)
    expect(text(view)).toBe('Title|irst line|Second line')
  })

  it('voiden test : turning it off mid-session puts the keyboard back and resets the mode', () => {
    let on = true
    const view = mount(() => on)
    cursorIn(view, 'First line')
    press(view, 'i')
    expect(mode(view)).toBe('insert')
    on = false
    view.dispatch(view.state.tr) // what the plugin's refresh does when the setting flips
    expect(mode(view)).toBe('normal')
    expect(view.dom.className).not.toContain('vim-mode')
    expect(press(view, 'x')).toBe(false)
    expect(press(view, 'Escape')).toBe(false)
  })

  it('voiden test : turning it on again starts clean in Normal mode', () => {
    let on = true
    const view = mount(() => on)
    cursorIn(view, 'First line')
    press(view, 'i')
    on = false
    view.dispatch(view.state.tr)
    on = true
    view.dispatch(view.state.tr)
    expect(mode(view)).toBe('normal')
    expect(view.dom.className).toContain('vim-mode-normal')
  })

  it('voiden test : reports mode changes, and "off" once', () => {
    let on = true
    const reports: Array<[string, boolean]> = []
    const view = mount(() => on, (s, e) => reports.push([s.mode, e]))
    cursorIn(view, 'First line')
    view.dispatch(view.state.tr)
    press(view, 'i')
    press(view, 'Escape')
    on = false
    view.dispatch(view.state.tr)
    view.dispatch(view.state.tr)
    expect(reports.map(r => r.join(':'))).toEqual(['normal:true', 'insert:true', 'normal:true', 'normal:false'])
  })
})

describe('the block cursor only shows in the editor that has focus', () => {
  const blockCursors = (view: EditorView) => view.dom.querySelectorAll('.vim-block-cursor, .vim-block-cursor-eol').length

  // An embedded editor (the JSON body, a script) lives inside the document's DOM, so focus
  // moving into it blurs the document view while the document keeps its old selection.
  function mountWithEmbeddedEditor() {
    const view = mount(() => true)
    const embedded = document.createElement('div')
    embedded.setAttribute('contenteditable', 'true')
    embedded.tabIndex = 0
    view.dom.parentElement!.appendChild(embedded)
    return { view, embedded }
  }

  it('voiden test : shows no cursor while the document is not focused, even though it has a selection', () => {
    const view = mount(() => true)
    cursorIn(view, 'First line')
    view.dispatch(view.state.tr)
    expect(view.hasFocus()).toBe(false)
    expect(blockCursors(view)).toBe(0)
  })

  it('voiden test : shows the cursor when the document gains focus and removes it when focus leaves', () => {
    const { view, embedded } = mountWithEmbeddedEditor()
    cursorIn(view, 'First line')
    view.focus()
    expect(view.hasFocus()).toBe(true)
    expect(blockCursors(view)).toBe(1)

    embedded.focus()
    expect(view.hasFocus()).toBe(false)
    expect(blockCursors(view)).toBe(0)

    view.focus()
    expect(blockCursors(view)).toBe(1)
  })

  it('voiden test : a document that was already focused when Vim started still shows its cursor', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = schema.node('doc', null, [p('First line')])
    let enabled = false
    const view = new EditorView(host, {
      state: EditorState.create({
        doc,
        plugins: [createVimPlugin({ undo: () => false, redo: () => false }, { isEnabled: () => enabled })],
      }),
    })
    views.push(view)
    view.focus()
    enabled = true
    view.dispatch(view.state.tr)
    expect(blockCursors(view)).toBe(1)
  })
})

describe('app shortcuts are never swallowed', () => {
  it.each(['s', 'c', 'v', 'x', 'z', 'a'])('voiden test : Cmd+%s in Normal mode is left to the app', k => {
    const view = mount(() => true)
    cursorIn(view, 'First line')
    expect(press(view, k, { metaKey: true })).toBe(false)
    expect(text(view)).toBe('Title|First line|Second line') // and Normal-mode `s`, `x`... did not run
  })

  it.each(['s', 'v', 'z', 'a', 'Enter'])('voiden test : Ctrl+%s (Windows/Linux app shortcuts) passes through in Normal mode', k => {
    const view = mount(() => true)
    cursorIn(view, 'First line')
    expect(press(view, k, { ctrlKey: true })).toBe(false)
    expect(text(view)).toBe('Title|First line|Second line')
  })

  it('voiden test : Cmd+key also passes through while a search is being typed', () => {
    const view = mount(() => true)
    cursorIn(view, 'First line')
    press(view, '/')
    expect(press(view, 's', { metaKey: true })).toBe(false)
  })

  it('voiden test : Vim\'s own Ctrl keys still work (Ctrl-r redo, Ctrl-d half page)', () => {
    const undo = vi.fn(() => false)
    const redo = vi.fn(() => true)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView(host, {
      state: EditorState.create({
        doc: schema.node('doc', null, [p('one'), p('two')]),
        plugins: [createVimPlugin({ undo, redo }, { isEnabled: () => true })],
      }),
    })
    views.push(view)
    cursorIn(view, 'one')
    expect(press(view, 'r', { ctrlKey: true })).toBe(true)
    expect(redo).toHaveBeenCalled()
  })
})

describe('Visual-line mode', () => {
  const linewise = (view: EditorView, from: string, to: string) => {
    cursorIn(view, from)
    const vim = vimPluginKey.getState(view.state)!
    vim.mode = 'visual-line'
    vim.visualAnchor = view.state.selection.from
    let pos = -1
    view.state.doc.descendants((n, at) => {
      if (pos < 0 && n.isText && n.text!.includes(to)) pos = at
    })
    vim.visualHead = pos + 1
    return vim
  }

  it('voiden test : the range comes from the anchor and head lines, even if the selection has collapsed', () => {
    const view = mount(() => true)
    const vim = linewise(view, 'First line', 'Second line')
    // What happens in the app: the browser round trip leaves a collapsed selection somewhere else.
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    const range = getVisualRange(view.state, vim)!
    expect(range.linewise).toBe(true)
    const covered = view.state.doc.textBetween(range.from, range.to, '|')
    expect(covered).toBe('First line|Second line')
  })

  it('voiden test : a single line covers just that line', () => {
    const view = mount(() => true)
    const vim = linewise(view, 'First line', 'First line')
    const range = getVisualRange(view.state, vim)!
    expect(view.state.doc.textBetween(range.from, range.to, '|')).toBe('First line')
  })

  it('voiden test : the selection it makes is a real text selection inside the lines', () => {
    const view = mount(() => true)
    const vim = linewise(view, 'First line', 'Second line')
    const tr = view.state.tr
    updateVisualSelection(view.state, tr, vim, vim.visualHead!)
    view.dispatch(tr)
    const { $from, $to, from, to } = view.state.selection
    expect($from.parent.isTextblock).toBe(true)
    expect($to.parent.isTextblock).toBe(true)
    expect(view.state.doc.textBetween(from, to, '|')).toBe('First line|Second line')
  })

  it('voiden test : V then y yanks the line, and the document is untouched', async () => {
    const writes: string[] = []
    Object.assign(navigator, {
      clipboard: { writeText: async (t: string) => void writes.push(t), write: async () => {}, readText: async () => '', read: async () => [] },
    })
    const view = mount(() => true)
    cursorIn(view, 'First line')
    press(view, 'V')
    expect(mode(view)).toBe('visual-line')
    press(view, 'y')
    await new Promise(r => setTimeout(r, 20))
    expect(mode(view)).toBe('normal')
    expect(text(view)).toBe('Title|First line|Second line')
  })

  it('voiden test : V d deletes the line and leaves a valid document', () => {
    const view = mount(() => true)
    cursorIn(view, 'First line')
    press(view, 'V')
    press(view, 'd')
    view.state.doc.check()
    expect(text(view)).toBe('Title|Second line')
  })

  it('voiden test : V j d deletes two lines', () => {
    const view = mount(() => true)
    cursorIn(view, 'First line')
    press(view, 'V')
    press(view, 'j')
    press(view, 'd')
    view.state.doc.check()
    expect(text(view)).toBe('Title')
  })
})

describe('defaultVimState', () => {
  it('voiden test : a fresh state is Normal with nothing pending', () => {
    const s = defaultVimState()
    expect(s.mode).toBe('normal')
    expect(s.operator).toBeNull()
    expect(s.visualAnchor).toBeNull()
  })
})

// A document with a block that Vim must not take apart: a "request" holding a "url" line.
const blockSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    request: { group: 'block', content: 'url', toDOM: () => ['div', 0] },
    url: { content: 'inline*', toDOM: () => ['span', 0] },
    text: { group: 'inline' },
  },
})
const bp = (t: string) => blockSchema.node('paragraph', null, t ? [blockSchema.text(t)] : [])
const request = (url: string) => blockSchema.node('request', null, [blockSchema.node('url', null, [blockSchema.text(url)])])

function mountBlocks(nodes = [bp('one two three'), request('https://example.com'), bp('last')]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const view = new EditorView(host, {
    state: EditorState.create({
      doc: blockSchema.node('doc', null, nodes),
      plugins: [createVimPlugin({ undo: () => false, redo: () => false }, { isEnabled: () => true })],
    }),
  })
  views.push(view)
  return view
}
const keys = (view: EditorView, seq: string) => [...seq].forEach(k => press(view, k))

describe('structured blocks are left alone by line commands', () => {
  it('voiden test : dd on the URL line does nothing', () => {
    const view = mountBlocks()
    cursorIn(view, 'https://example.com')
    const before = text(view)
    keys(view, 'dd')
    expect(text(view)).toBe(before)
    expect(() => view.state.doc.check()).not.toThrow()
  })

  it('voiden test : V across paragraph, request and paragraph deletes only the paragraphs', () => {
    const view = mountBlocks()
    cursorIn(view, 'one two')
    keys(view, 'Vjjd')
    expect(text(view)).toContain('https://example.com')
    expect(text(view)).not.toContain('one two three')
    expect(text(view)).not.toContain('last')
    expect(() => view.state.doc.check()).not.toThrow()
  })

  it('voiden test : dd on an ordinary paragraph still works', () => {
    const view = mountBlocks()
    cursorIn(view, 'one two')
    keys(view, 'dd')
    expect(text(view)).not.toContain('one two three')
  })
})

describe('~ and quote objects', () => {
  it('voiden test : ~ flips the case of the character and moves on; 3~ flips three', () => {
    const view = mountBlocks([bp('abc def')])
    cursorIn(view, 'abc')
    keys(view, '~')
    expect(text(view)).toBe('Abc def')
    keys(view, '3~')
    expect(text(view)).toBe('ABC def')
  })

  it('voiden test : da" takes the space after the closing quote', () => {
    const view = mountBlocks([bp('say "hi there" now')])
    cursorIn(view, 'hi')
    keys(view, 'da"')
    expect(text(view)).toBe('say now')
  })

  it('voiden test : da" takes the space before when the quote ends the line', () => {
    const view = mountBlocks([bp('say "hi"')])
    cursorIn(view, 'hi')
    keys(view, 'da"')
    expect(text(view)).toBe('say')
  })
})

describe('the : command line', () => {
  it('voiden test : :3 goes to line 3 and the typed text shows while typing', () => {
    const view = mountBlocks([bp('a'), bp('b'), bp('c')])
    cursorIn(view, 'a')
    press(view, ':')
    expect(vimPluginKey.getState(view.state)!.commandActive).toBe(true)
    press(view, '3')
    expect(vimPluginKey.getState(view.state)!.commandQuery).toBe('3')
    press(view, 'Enter')
    expect(vimPluginKey.getState(view.state)!.commandActive).toBe(false)
    expect(view.state.selection.$from.parent.textContent).toBe('c')
  })

  it('voiden test : Esc cancels, and keys typed on the line never reach the document', () => {
    const view = mountBlocks([bp('abc')])
    cursorIn(view, 'abc')
    keys(view, ':wx')
    press(view, 'Escape')
    expect(text(view)).toBe('abc')
    expect(vimPluginKey.getState(view.state)!.commandActive).toBe(false)
  })

  it('voiden test : :q and unknown commands set a message', () => {
    const view = mountBlocks([bp('abc')])
    cursorIn(view, 'abc')
    keys(view, ':q')
    press(view, 'Enter')
    expect(vimPluginKey.getState(view.state)!.statusMessage).toContain('Close the tab')
    keys(view, ':zzz')
    press(view, 'Enter')
    expect(vimPluginKey.getState(view.state)!.statusMessage).toContain('Not an editor command')
  })
})

describe(':w uses the editor save command', () => {
  it('voiden test : :w and :wq call save, :q does not', () => {
    const save = vi.fn()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView(host, {
      state: EditorState.create({
        doc: blockSchema.node('doc', null, [bp('abc')]),
        plugins: [createVimPlugin({ undo: () => false, redo: () => false, save }, { isEnabled: () => true })],
      }),
    })
    views.push(view)
    cursorIn(view, 'abc')
    keys(view, ':w')
    press(view, 'Enter')
    expect(save).toHaveBeenCalledTimes(1)
    keys(view, ':wq')
    press(view, 'Enter')
    expect(save).toHaveBeenCalledTimes(2)
    keys(view, ':q')
    press(view, 'Enter')
    expect(save).toHaveBeenCalledTimes(2)
  })
})
