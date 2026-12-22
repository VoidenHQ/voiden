import { useEffect } from 'react'
import { setVimEnabled } from './vimStore'
import { injectStyles } from './styles'

/**
 * Keeps Vim mode in step with Settings > Editor > Vim mode. Mount it once, somewhere that is
 * always on screen (the status bar). Every open editor refreshes when the value flips, so no
 * tab has to be reopened and unsaved edits are untouched.
 */
export function useVimSetting(enabled: boolean | undefined): void {
  useEffect(() => {
    injectStyles()
  }, [])

  useEffect(() => {
    setVimEnabled(enabled === true)
  }, [enabled])
}
