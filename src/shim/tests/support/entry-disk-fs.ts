// createRealDiskFs with the members a browser may or may not have (src/contracts/fs.ts): a listing with `kinds`, the root
// listed as '.', `stat().mode`, `rmdir`, `utimes` and `chmod`, each answering and failing as the contract says. Every call is
// counted, so a test can say what a `fs` call cost. `withSync` puts the synchronous twin in place, as a Worker has it.

import { chmodSync, lstatSync, readdirSync, rmdirSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import type { DirectoryEntry, FileStat } from '../../../contracts/handles.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import { LIMITS } from '../../../contracts/limits.js'
import { SYNCHRONOUS } from '../../worker/sync-channel.js'
import { createRealDiskFs, type RealDiskFs } from './real-disk-fs.js'

export interface EntryDisk extends RealDiskFs {
  /** `member path` of every call made, in order. */
  readonly calls: string[]
}

function failure (code: string, platformCode?: string): Error {
  return Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code, platformCode })
}

const isRoot = (path: string): boolean => path === '.' || path === ''

/** `run`'s error as the browser words it. */
function asBrowser<T> (run: () => T): T {
  try {
    return run()
  } catch (error) {
    const { code } = error as { code?: string }
    if (code === 'ENOTEMPTY' || code === 'EEXIST') throw failure('exists', code)
    if (code === 'ENOENT') throw failure('notFound', code)
    if (code === 'ENOTDIR') throw failure('invalid', code)
    throw error
  }
}

export async function createEntryDiskFs (options: { readonly withSync?: boolean, readonly without?: ReadonlyArray<'kinds' | 'rmdir' | 'utimes' | 'chmod' | 'mode'> } = {}): Promise<EntryDisk> {
  const real = await createRealDiskFs()
  const without = new Set(options.without ?? [])
  const calls: string[] = []
  const at = (path: string): string => join(real.root, path)

  const listing = (path: string, opts?: { kinds?: boolean }): Array<string | DirectoryEntry> => {
    calls.push(`readdir ${path}`)
    const kinds = opts?.kinds === true && !without.has('kinds')
    if (isRoot(path) && without.has('kinds')) throw failure('denied')
    return asBrowser(() => readdirSync(at(path))).map((name) => {
      if (!kinds) return name
      const stat = statSync(at(join(path, name)), { throwIfNoEntry: false })
      return { name, isFile: stat?.isFile() === true, isDirectory: stat?.isDirectory() === true }
    })
  }
  const stat = (path: string): FileStat => {
    calls.push(`stat ${path}`)
    const found = asBrowser(() => statSync(at(path)))
    return { size: found.size, isFile: found.isFile(), isDirectory: found.isDirectory(), mtimeMs: found.mtimeMs, ...(without.has('mode') ? {} : { mode: found.mode & 0o777 }) }
  }
  const rmdir = (path: string): void => {
    calls.push(`rmdir ${path}`)
    if (isRoot(path)) throw failure('denied')
    if (lstatSync(at(path), { throwIfNoEntry: false })?.isDirectory() === false) throw failure('invalid', 'ENOTDIR')
    asBrowser(() => { rmdirSync(at(path)) })
  }
  const utimes = (path: string, times: { atimeMs?: number, mtimeMs?: number }): void => {
    calls.push(`utimes ${path}`)
    if (Object.values(times).some((ms) => !(ms >= 0 && ms <= LIMITS.maxFileTimeMs))) throw failure('invalid')
    const found = asBrowser(() => statSync(at(path)))
    utimesSync(at(path), (times.atimeMs ?? found.atimeMs) / 1000, (times.mtimeMs ?? found.mtimeMs) / 1000)
  }
  const chmod = (path: string, mode: number): void => {
    calls.push(`chmod ${path}`)
    const found = asBrowser(() => statSync(at(path)))
    const owner = found.isDirectory() ? 0o700 : 0o600
    if (mode > 0o777 || (mode & owner) !== owner) throw failure('invalid')
    chmodSync(at(path), mode)
  }

  const added = { ...(without.has('rmdir') ? {} : { rmdir }), ...(without.has('utimes') ? {} : { utimes }), ...(without.has('chmod') ? {} : { chmod }) }
  const later = <A extends unknown[], R>(run: (...args: A) => R) => async (...args: A): Promise<R> => run(...args)
  const fs = {
    ...real.orivon.fs,
    readdir: later(listing),
    stat: later(stat),
    ...Object.fromEntries(Object.entries(added).map(([name, run]) => [name, later(run as (...args: unknown[]) => void)]))
  } as unknown as Orivon['fs']
  const twin = { ...real.syncFs, readdir: listing, stat, ...added }
  const orivon = { ...real.orivon, fs, ...(options.withSync === true ? { [SYNCHRONOUS]: { fs: twin } } : {}) } as Orivon
  return { ...real, orivon, calls }
}
