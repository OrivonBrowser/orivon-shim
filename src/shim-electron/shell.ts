// `shell.openExternal`: the browser itself is the system's handler for a URL. `shell.trashItem` deletes a file or
// folder of the site's own files: they have no trash, so what it deletes cannot be restored. The other members act on
// host paths or the desktop and refuse by name.

import { refuse } from './errors.js'
import { resolvePickedPath } from './picked-paths.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export interface ElectronShell {
  openExternal(url: string, options?: { readonly activate?: boolean }): Promise<void>
  trashItem(path: string): Promise<void>
}

/** The member of `fs.promises` that `trashItem` calls: the shim's own `fs` removes what it is asked to, under the site's files. */
export interface TrashFs {
  rm: (path: string, options: { recursive: true }) => Promise<void>
}

export interface ShellDeps {
  readonly open: (url: string, target: string, features: string) => unknown
  /** `fs.promises` of the runtime's Node layer, read at each use; `undefined` in a page with no runtime. */
  readonly fs: () => TrashFs | undefined
}

/** Members that act on a host path or the desktop: out of scope by design, not merely unbuilt. */
const DESKTOP_SHELL: ReadonlySet<string> = new Set(['openPath', 'showItemInFolder', 'beep'])

/** Electron's own message when an item cannot be moved to the trash; the reason follows it. */
const TRASH_FAILED = 'Failed to move item to trash'

function trashFailure (reason: string, cause?: unknown): Error {
  return new Error(`${TRASH_FAILED}: ${reason}`, cause === undefined ? undefined : { cause })
}

async function trashItem (deps: ShellDeps, path: unknown): Promise<void> {
  if (typeof path !== 'string' || path === '') {
    throw refuse('shell.trashItem', 'invalid-usage', 'shell.trashItem needs the path of a file or folder, as a string.')
  }
  // A pick is the person's file, which `fs` could delete through its handle; only the site's own files are this call's.
  if (resolvePickedPath(path) !== undefined) {
    throw trashFailure(`${path} is a file or folder the person picked, not one of this site's own files`)
  }
  const fs = deps.fs()
  if (fs === undefined) throw trashFailure('this page has no file system of the site\'s own to delete from')
  try {
    await fs.rm(path, { recursive: true })
  } catch (error) {
    throw trashFailure(error instanceof Error ? error.message : String(error), error)
  }
}

export function createShell (deps: ShellDeps): ElectronShell {
  const known: ElectronShell = {
    async openExternal (url) {
      if (typeof url !== 'string' || !URL.canParse(url)) {
        throw refuse('shell.openExternal', 'invalid-usage',
          'shell.openExternal needs an absolute URL string, such as https://example.com/ or mailto:a@b.c.')
      }
      try {
        // noopener: window.open then returns null whether the tab opened or the browser declined it,
        // so the returned window says nothing and is not read.
        deps.open(url, '_blank', 'noopener,noreferrer')
      } catch (error) {
        throw refuse('shell.openExternal', 'invalid-usage',
          `the browser refused to open ${url}: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
    async trashItem (path) {
      await trashItem(deps, path)
    }
  }
  return refusingProxy(known, (prop) => DESKTOP_SHELL.has(prop)
    ? refuse(`shell.${prop}`, 'desktop-shell',
      `shell.${prop} acts on the host's files or desktop, out of scope for a Web3site by design ` +
      '(compatibility-matrix.md Table 2).')
    : notConsidered(`shell.${prop}`), REFUSED_MEMBERS.shell ?? [])
}
