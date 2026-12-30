// orivon.fs with Linux's rules for names, whatever disk is under it. On Windows a path that goes through a file is "not
// found" rather than "not a folder", and a folder moved onto a file takes its place and the file is lost. A program is
// built for Linux's rules, so on Windows each of these is looked at first, or once a call has failed; elsewhere the calls
// go through as they are and cost nothing more.

import type { FileStat } from '../../../../contracts/handles.js'
import type { WasiFs } from '../../../wasi/context.js'
import { type ErrnoName, isErrno } from './errno.js'
import { changesHeard } from './seen.js'
import { onWindows } from './system.js'

function refusal (name: ErrnoName): Error {
  return Object.assign(new Error(`${name}: refused as on Linux`), { name: 'OrivonError', code: 'internal', platformCode: name })
}

/** The folders remembered at once. */
const MOST_FOLDERS = 4096

export interface LinuxNames extends WasiFs {
  /**
   * On Windows: whether nothing at `key` is surely ENOENT, and not ENOTDIR for a file on the way, by what is known without a
   * call: `known` says of a path above whether it is a folder, null for nothing there.
   */
  readonly isMissing?: (key: string, known: (key: string) => boolean | null | undefined) => boolean
  /** A folder was removed by a call that does not go through here. */
  readonly folderGone?: () => void
}

export function withLinuxNames (fs: WasiFs, windows = onWindows()): LinuxNames {
  if (!windows) return fs

  const present = async (key: string): Promise<FileStat | undefined> => {
    try {
      return await fs.stat(key)
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return undefined
      throw error
    }
  }

  // A program looks for many files that are not there in the same few folders, and each call counts against the site's
  // budget: what was seen to be a folder is not asked about again until something is moved or removed, or another realm
  // has changed something.
  const folders = new Set<string>()
  let heard = changesHeard()
  const isFolder = (key: string): boolean => {
    if (heard !== changesHeard()) {
      heard = changesHeard()
      folders.clear()
    }
    return folders.has(key)
  }

  /** Whether the nearest thing that is there above `key` is a file. */
  const throughFile = async (key: string): Promise<boolean> => {
    for (let end = key.lastIndexOf('/'); end > 0; end = key.lastIndexOf('/', end - 1)) {
      const folder = key.slice(0, end)
      if (isFolder(folder)) return false
      const above = await present(folder)
      if (above === undefined) continue
      if (!above.isDirectory) return true
      if (folders.size >= MOST_FOLDERS) folders.clear()
      folders.add(folder)
      return false
    }
    return false
  }

  const told = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (isErrno(error, 'ENOENT') && await throughFile(key)) throw refusal('ENOTDIR')
      throw error
    }
  }

  /** Linux puts a folder in the place of an empty one. The empty one is moved aside first, so that a file added to it meanwhile is not lost. */
  const intoPlaceOf = async (from: string, to: string): Promise<void> => {
    if ((await fs.readdir(to)).length > 0) throw refusal('ENOTEMPTY')
    const aside = `${to}.replaced-${crypto.randomUUID()}`
    await fs.rename(to, aside)
    try {
      if ((await fs.readdir(aside)).length > 0) throw refusal('ENOTEMPTY')
      await fs.rename(from, to)
    } catch (error) {
      await fs.rename(aside, to)
      throw error
    }
    await fs.rm(aside, { recursive: true })
  }

  return {
    isMissing: (key, known) => {
      for (let end = key.lastIndexOf('/'); end > 0; end = key.lastIndexOf('/', end - 1)) {
        const folder = key.slice(0, end)
        if (isFolder(folder)) return true
        const above = known(folder)
        if (above !== null) return above === true
      }
      return true
    },
    folderGone: () => { folders.clear() },
    stat: async (path) => await told(path, async () => await fs.stat(path)),
    open: async (path, flags) => await told(path, async () => await fs.open(path, flags)),
    readdir: (async (path: string) => await told(path, async () => await fs.readdir(path))) as WasiFs['readdir'],
    mkdir: async (path, options) => { await told(path, async () => { await fs.mkdir(path, options) }) },
    rm: async (path, options) => {
      folders.clear()
      await told(path, async () => { await fs.rm(path, options) })
    },
    rename: async (from, to) => {
      folders.clear()
      const source = await told(from, async () => await fs.stat(from))
      if (source.isDirectory) {
        const target = await present(to)
        if (target?.isDirectory === false) throw refusal('ENOTDIR')
        if (target !== undefined) return await intoPlaceOf(from, to)
      }
      await told(to, async () => { await fs.rename(from, to) })
    }
  }
}
