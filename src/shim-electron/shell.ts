// `shell`, as a tab can do it: the browser is the system's handler for a URL (`openExternal`), a file is handed to the
// browser (`open-path.ts`), a deletion goes to a trash in the site's private folder (`trash.ts`), `beep` is a tone
// (`beep.ts`), and the shortcut calls read `undefined`, as on Linux, where Electron has neither.

import { createBeep, type BeepRealm } from './beep.js'
import { refuse } from './errors.js'
import { createOpenPath, type OpenPathDeps, type OpenPathFs } from './open-path.js'
import { resolvePickedPath } from './picked-paths.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { createTrash, type TrashFs } from './trash.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export interface ElectronShell {
  openExternal(url: string, options?: { readonly activate?: boolean }): Promise<void>
  trashItem(path: string): Promise<void>
  openPath(path: string): Promise<string>
  showItemInFolder(path: string): void
  beep(): void
  readonly readShortcutLink: undefined
  readonly writeShortcutLink: undefined
}

export type { TrashFs }

export interface ShellDeps {
  readonly open: (url: string, target: string, features: string) => unknown
  /** `fs.promises` of the runtime's Node layer, read at each use; `undefined` in a page with no runtime. */
  readonly fs: () => (TrashFs & OpenPathFs) | undefined
  /** `app.getPath('home')`, where the trash is. */
  readonly home: () => string
  readonly realm: OpenPathDeps['realm'] & BeepRealm
  readonly theme: OpenPathDeps['theme']
}

/** Electron's own message when an item cannot be moved to the trash; the reason follows it. */
const TRASH_FAILED = 'Failed to move item to trash'

function trashFailure (reason: string, cause?: unknown): Error {
  return new Error(`${TRASH_FAILED}: ${reason}`, cause === undefined ? undefined : { cause })
}

async function trashItem (deps: ShellDeps, trash: ReturnType<typeof createTrash>, path: unknown): Promise<void> {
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
    await trash(fs, path)
  } catch (error) {
    throw trashFailure(error instanceof Error ? error.message : String(error), error)
  }
}

export function createShell (deps: ShellDeps): ElectronShell {
  const trash = createTrash(deps.home)
  const paths = createOpenPath(deps)
  const known: ElectronShell = {
    openPath: paths.openPath,
    showItemInFolder: paths.showItemInFolder,
    beep: createBeep(deps.realm),
    readShortcutLink: undefined,
    writeShortcutLink: undefined,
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
      await trashItem(deps, trash, path)
    }
  }
  return refusingProxy(known, (prop) => notConsidered(`shell.${prop}`), REFUSED_MEMBERS.shell ?? [])
}
