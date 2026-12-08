import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forgetEditor, getSnapshot, isVimEnabled, onEnabledChange, reportEditorState, resetVimStore,
  setActiveEditor, setVimEnabled, subscribe,
} from '../vimStore'

afterEach(() => resetVimStore())

describe('vimStore', () => {
  it('voiden test : starts off', () => {
    expect(isVimEnabled()).toBe(false)
    expect(getSnapshot()).toEqual({ enabled: false, mode: null, message: '' })
  })

  it('voiden test : shows nothing while off, even if an editor reports a mode', () => {
    reportEditorState('a', { mode: 'insert' })
    expect(getSnapshot().mode).toBeNull()
    setVimEnabled(true)
    expect(getSnapshot().mode).toBe('insert')
  })

  it('voiden test : follows the focused editor, and each editor keeps its own mode', () => {
    setVimEnabled(true)
    reportEditorState('doc', { mode: 'normal' })
    reportEditorState('code', { mode: 'insert' })
    expect(getSnapshot().mode).toBe('normal') // the first reporter is active until another takes focus
    setActiveEditor('code')
    expect(getSnapshot().mode).toBe('insert')
    reportEditorState('doc', { mode: 'visual' }) // a background editor changing doesn't change the display
    expect(getSnapshot().mode).toBe('insert')
    setActiveEditor('doc')
    expect(getSnapshot().mode).toBe('visual')
  })

  it('voiden test : closing the active editor clears the indicator, not another editor\'s mode', () => {
    setVimEnabled(true)
    reportEditorState('a', { mode: 'insert' })
    reportEditorState('b', { mode: 'visual' })
    forgetEditor('a')
    expect(getSnapshot().mode).toBeNull()
  })

  it('voiden test : passes a message through and clears it with the next report', () => {
    setVimEnabled(true)
    reportEditorState('a', { mode: 'normal', message: 'pattern not found' })
    expect(getSnapshot().message).toBe('pattern not found')
    reportEditorState('a', { mode: 'normal' })
    expect(getSnapshot().message).toBe('')
  })

  it('voiden test : turning Vim off forgets every editor\'s mode', () => {
    setVimEnabled(true)
    reportEditorState('a', { mode: 'insert' })
    setVimEnabled(false)
    setVimEnabled(true)
    expect(getSnapshot().mode).toBeNull()
  })

  it('voiden test : notifies subscribers only when what the status bar shows changes', () => {
    setVimEnabled(true)
    const listener = vi.fn()
    subscribe(listener)
    reportEditorState('a', { mode: 'normal' })
    expect(listener).toHaveBeenCalledTimes(1)
    reportEditorState('a', { mode: 'normal' }) // same thing again
    expect(listener).toHaveBeenCalledTimes(1)
    reportEditorState('a', { mode: 'insert' })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('voiden test : the snapshot is the same object until something changes', () => {
    setVimEnabled(true)
    reportEditorState('a', { mode: 'normal' })
    const first = getSnapshot()
    reportEditorState('a', { mode: 'normal' })
    expect(getSnapshot()).toBe(first)
  })

  it('voiden test : enabled-change listeners fire on a real change only, and can unsubscribe', () => {
    const listener = vi.fn()
    const stop = onEnabledChange(listener)
    setVimEnabled(false) // already off
    expect(listener).not.toHaveBeenCalled()
    setVimEnabled(true)
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    setVimEnabled(false)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
