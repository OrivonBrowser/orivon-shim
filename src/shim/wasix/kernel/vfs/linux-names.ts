// orivon.fs with Linux's rules for names, whatever disk is under it. On Windows a path that goes through a file is "not
// found" rather than "not a folder", and a folder moved onto a file takes its place and the file is lost. A program is
// built for Linux's rules, so on Windows each of these is looked at first, or once a call has failed; elsewhere the calls
// go through as they are and cost nothing more.

import type { FileStat } from '../../../../contracts/handles.js'
import type { WasiFs } from '../../../wasi/context.js'
import { type ErrnoName, isErrno } from './errno.js'
import { onWindows } from './system.js'

function refusal (name: ErrnoName): Error {
  return Object.assign(new Error(`${name}: refused as on Linux`), { name: 'OrivonError', code: 'internal', platformCode: name })
}

/** The folders remembered at once. */
const MOST_FOLDERS = 4096

export function withLinuxNames (fs: WasiFs, windows = onWindows()): WasiFs {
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
  // budget: what was seen to be a folder is not asked about again until something is moved or removed.
  const folders = new Set<string>()

  /** Whether the nearest thing that is there above `key` is a file. */
  const throughFile = async (key: string): Promise<boolean> => {
    for (let end = key.lastIndexOf('/'); end > 0; end = key.lastIndexOf('/', end - 1)) {
      const folder = key.slice(0, end)
      if (folders.has(folder)) return false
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
