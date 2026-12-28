// Where a synchronous call goes: a path of the app's files is confined and served by the synchronous twin
// (sync-orivon.ts); a picked path is served from what its dialog holds in memory (shim-electron/picked-sync.ts),
// through the same shape, so core-sync.ts, copy-sync.ts and handle.ts make one set of calls for both.

import { normalize } from 'path/posix'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import {
  mkdirPickedSync, openPickedSync, readdirPickedSync, readPickedSync, renamePickedSync, rmdirPickedSync, rmPickedSync, statPickedSync, writePickedSync
} from '../../shim-electron/picked-sync.js'
import { confineSync, pathText, type PathLike } from './paths.js'
import { syncFs, syncFsWithOpen, type SyncOrivonFs } from './sync-orivon.js'

export interface SyncTarget {
  /** The path `fs` takes, which is also what a stat's `ino` comes from. */
  readonly at: string
  readonly picked: boolean
  /** Asked for only when a call is made: a page with no synchronous channel refuses here. */
  readonly fs: SyncOrivonFs
}

export const isPicked = (path: PathLike): boolean => resolvePickedPath(pathText(path)) !== undefined

/** A pick's error names the call that asked, not the one that found it out. */
function named<T> (syscall: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    const failure = error as { syscall?: string, message: string }
    // A folder read as a file fails at the read, as Node's does.
    if (failure.syscall !== undefined && failure.syscall !== syscall && (error as { code?: string }).code !== 'EISDIR') {
      failure.message = failure.message.replace(`, ${failure.syscall} '`, `, ${syscall} '`)
      failure.syscall = syscall
    }
    throw error
  }
}

function pickedFs (syscall: string): SyncOrivonFs & { open: NonNullable<SyncOrivonFs['open']> } {
  return {
    stat: (path) => named(syscall, () => statPickedSync(path)!),
    readFile: (path) => named(syscall, () => readPickedSync(path)!),
    readdir: (path) => named(syscall, () => readdirPickedSync(path)!),
    writeFile: (path, data) => { named(syscall, () => writePickedSync(path, data)) },
    mkdir: (path, opts) => { named(syscall, () => mkdirPickedSync(path, opts?.recursive === true)) },
    rm: (path, opts) => { named(syscall, () => rmPickedSync(path, opts?.recursive === true)) },
    rmdir: (path) => { named(syscall, () => rmdirPickedSync(path)) },
    rename: (from, to) => { named(syscall, () => renamePickedSync(from, to)) },
    open: (path, flags) => named(syscall, () => openPickedSync(path, flags)!)
  }
}

/** `confineSync` for the calls a pick serves too; `followLast` is its own. */
export function syncTarget (path: PathLike, syscall: string, api: string, followLast = true): SyncTarget {
  const text = pathText(path)
  if (resolvePickedPath(text) !== undefined) {
    return { at: normalize(text).replace(/(.)\/+$/, '$1'), picked: true, fs: pickedFs(syscall) }
  }
  return { at: confineSync(path, syscall, api, followLast), picked: false, get fs () { return syncFs(api) } }
}

/** The same, for a call that holds a handle, which the page's twin has none of and a pick has. */
export function openTarget (path: PathLike, syscall: string, api: string): SyncTarget & { readonly fs: SyncOrivonFs & { open: NonNullable<SyncOrivonFs['open']> } } {
  const target = syncTarget(path, syscall, api)
  if (target.picked) return target as SyncTarget & { fs: ReturnType<typeof pickedFs> }
  return { at: target.at, picked: false, get fs () { return syncFsWithOpen(api) } }
}
