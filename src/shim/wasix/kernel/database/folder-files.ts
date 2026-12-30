// The lock folder of a database (../../../sqlite/lock-protocol.ts) over the site's files, as the kernel reaches them: every call
// answers later. The folder is told to nobody: it is no file of a program's.

import { whileHeld } from '../../../fs/while-held.js'
import { callDeadline, carriedOutBefore, refuseLate } from '../../../worker/call-deadline.js'
import type { LockFile, LockFiles } from '../../../sqlite/lock-protocol.js'
import { isErrno, type ErrnoName } from '../vfs/errno.js'
import { ask } from '../vfs/host.js'
import type { KernelOptions } from '../types.js'

type Fs = KernelOptions['fs']

/** What the protocol looks at in an error: `ENOENT` and `EEXIST` by name, and whether the call was carried out at all. */
const TOLD: readonly ErrnoName[] = ['ENOENT', 'EEXIST', 'EBUSY', 'EPERM']

/** `run`, made again while somebody has the file open, unless it is `contested`: then the refusal is the answer. */
async function told<T> (run: () => Promise<T>, contested = false): Promise<T> {
  const before = callDeadline()
  try {
    const asked = async (): Promise<T> => await ask(async () => {
      refuseLate(before)
      // The page refuses it too where it gets there late.
      return await (before === undefined ? run() : carriedOutBefore(before, run))
    })
    return await (contested ? asked() : whileHeld(asked))
  } catch (error) {
    const code = TOLD.find((name) => isErrno(error, name))
    if (code !== undefined) throw Object.assign(new Error(String((error as Error).message)), { code })
    const { code: orivonCode } = error as { code?: unknown }
    if (orivonCode === 'limit' || orivonCode === 'timeout') throw Object.assign(new Error(String((error as Error).message)), { orivonCode })
    throw error
  }
}

const fileOf = (handle: Awaited<ReturnType<Fs['open']>>): LockFile => ({
  read: async (position, length) => await told(async () => await handle.read({ position, length })),
  write: async (position, data) => { await told(async () => await handle.write({ position, data })) },
  close: async () => { await handle.close() }
})

export function folderFiles (fs: Fs): LockFiles {
  const missing = <T>(answer: T) => (error: unknown): T => {
    if ((error as { code?: unknown }).code === 'ENOENT') return answer
    throw error
  }
  const modified = async (path: string): Promise<number | undefined> => await told(async () => (await fs.stat(path)).mtimeMs).catch(missing(undefined))
  return {
    open: async (path, mode) => {
      const opened = async (flags: string): Promise<LockFile> => fileOf(await told(async () => await fs.open(path, flags)))
      if (mode === 'read') return await opened('r')
      if (mode === 'readwrite') return await opened('r+')
      return await opened('wx+').catch(async (error: unknown) => {
        if ((error as { code?: unknown }).code !== 'EEXIST') throw error
        return await opened('r+')
      })
    },
    exists: async (path) => await modified(path) !== undefined,
    modified,
    remove: async (path) => { await told(async () => { await fs.rm(path) }) },
    removeFolder: async (path) => { await told(async () => { await fs.rm(path, { recursive: true }) }) },
    rename: async (from, to, contested) => { await told(async () => { await fs.rename(from, to) }, contested) },
    makeFolder: async (path) => await told(async () => { await fs.mkdir(path) }).then(() => true, (error: unknown) => {
      if ((error as { code?: unknown }).code === 'EEXIST') return false
      throw error
    }),
    list: async (path) => await told(async () => await fs.readdir(path)),
    touch: async (path) => { await told(async () => { await fs.writeFile(path, new Uint8Array(1)) }) }
  }
}
