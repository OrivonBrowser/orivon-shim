// `orivon.fs` over a real folder of this computer as a disk that takes two names for one has it: Windows' (NTFS) or macOS'
// (APFS as it comes), or as Linux has it, which is what the two are held to. Every name is looked up in its folder the way that disk does, so what is made as `A` answers to `a`
// and is listed as `A`. It refuses what the browser refuses on that system, and words its failures as the broker does.
// Provisional: written from what the systems document and a run on Windows showed; tests/windows/ asks a real one.

import {
  closeSync, fstatSync, ftruncateSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync, writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Orivon } from '../../../contracts/capability-api.js'
import { removeSync } from './remove-sync.js'

export type Disk = 'windows' | 'macos' | 'linux'

/** NTFS compares by a table of single capitals, unit by unit; APFS by whole foldings of the name taken apart. */
const folded: Record<Disk, (name: string) => string> = {
  windows: (name) => name.split('').map((unit) => { const upper = unit.toUpperCase(); return upper.length === 1 ? upper : unit }).join(''),
  macos: (name) => name.normalize('NFD').toLowerCase().normalize('NFD'),
  linux: (name) => name
}

const failure = (code: string, platformCode?: string): Error => Object.assign(new Error(platformCode ?? code), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })
const CODES: Readonly<Record<string, string>> = { ENOENT: 'notFound', EEXIST: 'exists', EACCES: 'denied', EPERM: 'denied' }

/**
 * Ends the name a file has on this computer's own disk where that disk, as Windows' and macOS' do, takes another file there
 * for it. No name of a test has it, and nothing here shows it: a test that looks past the shim asks `sync.readdir`.
 */
const ASIDE = '\uefff'
const shownName = (real: string): string => real.replace(/\uefff+$/, '')

const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/

export interface FoldingDisk {
  readonly root: string
  readonly orivon: Orivon
  readonly sync: Record<string, (...args: any[]) => any>
  /** What was asked, a line each, while it is not undefined. */
  asked: string[] | undefined
  /** Runs before each call that reaches the disk, for another program to come between two. */
  before: ((call: string, path: string) => void) | undefined
  readonly remove: () => void
}

/** `existing` is the folder of another such disk: one site in two tabs. */
export function foldingDisk (kind: Disk, listsRoot = true, existing?: string): FoldingDisk {
  const root = existing ?? mkdtempSync(join(tmpdir(), 'orivon-folding-'))
  const fold = folded[kind]
  const refuses = (part: string): boolean => part === '..' || part.trim() === '' || part.includes('\\') || /^[a-zA-Z]:/.test(part) ||
    DEVICE.test((part.split('.')[0] as string).replace(/[ .]+$/, '').toUpperCase()) ||
    (kind === 'windows' && /[<>:"|?*\x00-\x1f]|[. ]$/.test(part))

  /** What `folder` has that this disk finds under `part`, as it is called on this computer's. */
  const find = (folder: string, part: string): string | undefined => {
    const names = readdirSync(folder)
    return names.find((name) => shownName(name) === part) ?? names.find((name) => fold(shownName(name)) === fold(part))
  }
  /** What a file called `part` is called on this computer's disk, where `folder` has none: beside what that disk takes for it, but for the file `own` itself. */
  const free = (folder: string, part: string, own?: bigint): string => {
    const held = lstatSync(join(folder, part), { bigint: true, throwIfNoEntry: false })
    return held === undefined || held.ino === own ? part : free(folder, `${part}${ASIDE}`, own)
  }

  /** The real path of `path`, each name of it as its folder has it; `whole` takes folders that are not there too. */
  const at = (path: string, whole = false): string => {
    const parts = path.split('/').filter((part) => part !== '' && part !== '.')
    if (path.startsWith('/') || path === '' || parts.some(refuses)) throw failure('denied')
    let found = root
    parts.forEach((part, nth) => {
      const long = kind === 'windows' ? part.length > 255 : Buffer.byteLength(part) > 255
      // Windows finds nothing under a name it cannot hold.
      if (long) throw kind === 'windows' ? failure('notFound', 'ENOENT') : failure('internal', 'ENAMETOOLONG')
      let there: string | undefined
      try {
        there = find(found, part)
      } catch (error) {
        if (nth > 0 && (error as { code?: string }).code === 'ENOTDIR') throw error
      }
      if (there === undefined && !whole && nth < parts.length - 1) throw failure('notFound', 'ENOENT')
      const real = there ?? free(found, part)
      // Else another thread has made it since it was looked for.
      found = join(found, real === part ? real : there ?? find(found, part) ?? real)
    })
    return found
  }
  const isRoot = (path: string): boolean => path !== '' && !path.startsWith('/') && path.split('/').every((part) => part === '' || part === '.')

  const shown = (stat: { size: number, mtimeMs: number, isFile: () => boolean, isDirectory: () => boolean }): object =>
    ({ size: stat.size, isFile: stat.isFile(), isDirectory: stat.isDirectory(), mtimeMs: stat.mtimeMs })
  const worded = <T>(run: () => T): T => {
    try {
      return run()
    } catch (error) {
      const { name, code } = error as { name: string, code: string }
      if (name === 'OrivonError') throw error
      if (kind === 'windows' && code === 'ENOTDIR') throw failure('notFound', 'ENOENT')
      throw failure(CODES[code] ?? 'internal', code)
    }
  }
  const handle = (fd: number, appends: boolean): Record<string, any> => ({
    read: ({ position, length }: { position: number, length: number }) => worded(() => { const bytes = Buffer.alloc(length); return new Uint8Array(bytes.subarray(0, readSync(fd, bytes, 0, length, position))) }),
    write: ({ position, data }: { position: number, data: Uint8Array }) => worded(() => writeSync(fd, data, 0, data.length, appends ? null : position)),
    stat: () => worded(() => shown(fstatSync(fd))),
    truncate: (length: number) => { worded(() => { ftruncateSync(fd, length) }) },
    sync: () => { fsyncSync(fd) },
    close: () => { closeSync(fd) }
  })
  const disk: Record<string, (...args: any[]) => any> = {
    readFile: (path: string) => new Uint8Array(readFileSync(at(path))),
    writeFile: (path: string, data: Uint8Array) => { writeFileSync(at(path), data) },
    open: (path: string, flags: string) => handle(openSync(at(path), flags), flags.startsWith('a')),
    mkdir: (path: string, options?: { recursive?: boolean }) => { mkdirSync(at(path, options?.recursive), { recursive: options?.recursive === true }) },
    readdir: (path: string, options?: { kinds?: boolean }) => {
      if (isRoot(path) && !listsRoot) throw failure('denied')
      const folder = isRoot(path) ? root : at(path)
      return readdirSync(folder).map((real) => {
        const name = shownName(real)
        if (options?.kinds !== true) return name
        const stat = lstatSync(join(folder, real))
        return { name, isFile: stat.isFile(), isDirectory: stat.isDirectory() }
      })
    },
    stat: (path: string) => {
      if (isRoot(path) && !listsRoot) throw failure('denied')
      return shown(statSync(isRoot(path) ? root : at(path)))
    },
    rm: (path: string, options?: { recursive?: boolean }) => { removeSync(at(path), options?.recursive === true) },
    rmdir: (path: string) => { rmdirSync(at(path)) },
    utimes: (path: string, times: { atimeMs?: number, mtimeMs?: number }) => {
      const now = statSync(at(path))
      utimesSync(at(path), new Date(times.atimeMs ?? now.atimeMs), new Date(times.mtimeMs ?? now.mtimeMs))
    },
    rename: (from: string, to: string) => {
      const source = at(from)
      const target = at(to)
      const last = to.split('/').filter(Boolean).pop() as string
      // The file itself, in another case: its name changes, and nothing else does.
      if (source === target) { renameSync(source, join(dirname(source), free(dirname(source), last, lstatSync(source, { bigint: true }).ino))); return }
      renameSync(source, target)
    }
  }
  const made: FoldingDisk = { root, asked: undefined, before: undefined, remove: () => { rmSync(root, { recursive: true, force: true }) } } as unknown as FoldingDisk
  const call = (name: string) => (...args: any[]): any => {
    made.before?.(name, String(args[0]))
    made.asked?.push(`${name} ${args.filter((each) => typeof each === 'string').join(' ')}`)
    return worded(() => {
      if (!['readdir', 'stat'].includes(name) && args.slice(0, name === 'rename' ? 2 : 1).some(isRoot)) throw failure('denied')
      return disk[name]!(...args)
    })
  }
  let nextId = 1
  const later = (name: string) => async (...args: any[]): Promise<any> => {
    await new Promise((resolve) => { setImmediate(resolve) })
    const answer = call(name)(...args)
    if (name !== 'open') return answer
    const waits = Object.fromEntries(Object.entries(answer as Record<string, (...all: any[]) => any>).map(([member, run]) => [member, async (...all: any[]) => run(...all)]))
    return { id: `folding-${String(nextId++)}`, closed: new Promise(() => {}), ...waits }
  }
  const names = Object.keys(disk)
  const sync = Object.fromEntries(names.map((name) => [name, call(name)]))
  const orivon = {
    version: 0,
    fs: { ...Object.fromEntries(names.map((name) => [name, later(name)])), readFileSync: call('readFile') },
    [Symbol.for('orivon.synchronous')]: { fs: sync }
  } as unknown as Orivon
  return Object.assign(made, { sync, orivon })
}
