import { useEffect, useState } from 'react'
import { getSnapshot, subscribe, type VimMode } from './vimStore'

const LABELS: Record<VimMode, string> = {
  normal: 'NORMAL',
  insert: 'INSERT',
  replace: 'REPLACE',
  visual: 'VISUAL',
  'visual-line': 'V-LINE',
  'visual-block': 'V-BLOCK',
}

/** The mode indicator in the status bar. Display only; it draws nothing while Vim is off. */
export function VimStatus() {
  const [snapshot, setSnapshot] = useState(getSnapshot())

  useEffect(() => {
    setSnapshot(getSnapshot())
    return subscribe(() => setSnapshot(getSnapshot()))
  }, [])

  if (!snapshot.enabled) return null
  const mode = snapshot.mode ?? 'normal'
  return (
    <span className="font-mono text-[11px] px-2 flex items-center h-full text-comment select-none" data-vim-status={mode}>
      -- {LABELS[mode]} --{snapshot.message ? `  ${snapshot.message}` : ''}
    </span>
  )
}
