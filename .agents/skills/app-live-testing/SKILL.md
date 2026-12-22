---
name: app-live-testing
description: Use when verifying a change in the running Voiden desktop app (dev build, a PR branch, or an installed build) by driving it with a script — keyboard navigation, clicks, running requests, settings. Covers launching with an isolated profile, a scratch project, connecting over CDP, and the traps that make results wrong.
---

# Testing the Voiden app live

Unit tests don't cover editor focus, CodeMirror/ProseMirror hand-off or
plugin loading. For those, drive the real app over the Chrome DevTools
Protocol (CDP) with `playwright-core`.

## Safety first

- **Never type into a real project.** Simulated keystrokes land wherever the
  focus is. Create a scratch project folder with test `.void` files and open
  only that.
- **Use a throwaway profile** with `--user-data-dir`, so the test doesn't
  change your settings, recent projects or plugin cache. Overriding `HOME`
  does not isolate the profile on macOS.
- Point requests at local servers on `127.0.0.1`, not real APIs.
- Stop only the processes you started.

## Launch

Installed app (macOS):

```bash
/Applications/Voiden.app/Contents/MacOS/Voiden \
  --remote-debugging-port=9334 \
  --user-data-dir=/tmp/voiden-test-profile
```

Make sure `ELECTRON_RUN_AS_NODE` is not set in that shell.

Dev build of a branch: use a separate git worktree, run the app from there with
the same two flags (passed through to Electron). The dev start hook can wipe
`apps/electron/bundled-plugins/` in the worktree, leaving 0 plugins loaded;
copy the bundles from a working checkout and reload.

## Connect

```js
import { chromium } from 'playwright-core';
const b = await chromium.connectOverCDP('http://localhost:9334');
const page = b.contexts()[0].pages().find(p => /main_window|localhost:5173/.test(p.url()));
```

Opening a project through the UI shows a native folder dialog that CDP can't
drive. Set the active project through the app's preload API from
`page.evaluate` instead, and complete onboarding the same way on a fresh
profile.

The editor is reachable as `document.querySelector('.ProseMirror').editor`
(TipTap). Use it to load a test document and to read
`editor.state.selection` after each key press.

## Traps

- **Slash menu filters by title**, not by the command shortcut. Type `/`, then
  click the item whose label you want.
- **Programmatic scrolling is undone** by the editor. Scroll with
  `page.mouse.wheel`, then click.
- **Confirm where a click landed.** Record the `mousedown` target and check it
  is inside the block you meant; otherwise a "pass" may be testing the wrong
  block.
- On a fresh profile the file explorer starts collapsed.
- A small window changes layout; set a known viewport size before clicking by
  coordinates.
- Vim mode is a user setting (`editor.vim_mode`); turn it on through the
  settings API rather than the UI when testing it.

## Comparing branches

To show a change is a fix and not a regression, run the same script against
the base branch and the PR branch on the same test document and compare the
results per block. Report differences, and list anything that is the same on
both as pre-existing.

## Clean up

Close the app you launched, remove the worktree and throwaway profile, and
stop the local servers.
