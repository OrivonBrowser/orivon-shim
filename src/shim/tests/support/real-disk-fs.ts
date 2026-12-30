// A fake `orivon.fs` (src/contracts/capability-api.ts) backed by a REAL
// temporary directory on disk, via real node:fs/promises -- not the
// in-memory Map every other fs test here uses. nedb-storage.test.ts needs
// this: proving the shim's fs surface round-trips through @seald-io/nedb's
// own storage layer means proving real bytes land in a real file, not that
// an in-memory stand-in agrees with itself.
//
// EVERY PATH IS JOINED AGAINST `root`, NEVER TRUSTED AS ABSOLUTE -- the same
// shape the real broker's own confineForOrigin gives (capabilities/fs.ts,
// src/broker/, not imported here: this file is test-only and stays on the
// shim side of that boundary), so a relative path like nedb's own
// 'settings.db' lands inside `root` exactly like it would against a real
// per-origin files directory.
//
// ERRORS ARE RE-SHAPED TO MATCH THE BROKER'S OWN mapIoError (io-errors.ts) --
// re-derived here, not imported (same boundary reason) -- so a caller
// branching on `.code`/`.platformCode` sees what a real broker would hand
// back, not a raw Node errno the shim's toNodeError would then fail to
// recognise as an OrivonError at all.

import {
  closeSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync,
  writeFileSync, writeSync
} from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { FileHandle, FileStat } from '../../../contracts/handles.js'
import type { SyncFileHandle, SyncWasiFs } from '../../wasi/host.js'
// The SHIM's own root-detection, reused rather than a second copy: this
// fake stands in for the broker's confinement policy, and the one thing
// that must never drift between the two is which paths COUNT as the root
// -- a test where the two disagreed about that would validate nothing.
import { isRootPath } from '../../fs/root.js'
import { confined } from './confined.js'
import { removeSync } from './remove-sync.js'

/** Mirrors io-errors.ts's ERRNO_TO_CODE -- see this file's own header for why it is re-derived, not imported. */
const ERRNO_TO_CODE: Readonly<Record<string, string>> = {
  ENOENT: 'notFound',
  EEXIST: 'exists',
  EACCES: 'denied',
  EPERM: 'denied'
}

function mapError (error: unknown): never {
  const errno = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  const code = typeof errno === 'string' ? (ERRNO_TO_CODE[errno] ?? 'internal') : 'internal'
  // A denial says neither what refused nor why (the broker's rule), so a caller that goes by its errno works here alone.
  if (code === 'denied') throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code })
  const message = error instanceof Error ? error.message : String(error)
  throw Object.assign(new Error(message), { name: 'OrivonError', code, platformCode: errno })
}

/** The names the broker refuses on every system (`src/broker/policy/paths.ts`). */
function refusedName (path: string): boolean {
  if (path.trim() === '' || path.includes('\\') || /^[a-zA-Z]:/.test(path)) return true
  return path.split('/').some((segment) => /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test((segment.split('.')[0] as string).replace(/[ .]+$/, '').toUpperCase()))
}

/**
 * The real broker's own `confineForOrigin` denial, verbatim
 * (`src/broker/capabilities/fs.ts`: `fail(CONFINEMENT_ERROR_CODE, "the path
 * is outside this app's files directory")`) -- this fake throws the EXACT
 * same shape for a root-resolving path (`paths.ts`'s `deny('is-root')` is
 * one of several reasons that message covers; the app-facing shape never
 * distinguishes which). Called first, inside EVERY method below: a fix
 * that forgot to special-case even one orivon.fs entry point for the root
 * would still be caught here, exactly as it would be by a real broker.
 */
function denyIfRoot (path: string): void {
  if (isRootPath(path) || refusedName(path)) {
    throw Object.assign(new Error("the path is outside this app's files directory"), {
      name: 'OrivonError',
      code: 'denied'
    })
  }
}

function toFileStat (real: { size: number, mtimeMs: number, isFile: () => boolean, isDirectory: () => boolean }): FileStat {
  return { size: real.size, isFile: real.isFile(), isDirectory: real.isDirectory(), mtimeMs: real.mtimeMs }
}

// A file opened to append is written at its end, as Linux writes it: macOS would write at the position given.
function wrapHandle (real: Awaited<ReturnType<typeof open>>, appends: boolean): FileHandle {
  return {
    id: `real-disk-fs-handle-${real.fd}`,
    closed: new Promise(() => {}),
    close: async () => { await real.close() },
    read: async ({ position, length }) => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await real.read({ buffer, position, length })
      return new Uint8Array(buffer.subarray(0, bytesRead))
    },
    write: async ({ position, data }) => {
      const { bytesWritten } = await real.write(data, 0, data.length, appends ? null : position)
      return bytesWritten
    },
    readable: () => { throw new Error('not used by nedb-storage.test.ts -- fs.createReadStream uses fs/handle.ts\'s own open/read, not this') },
    writable: () => { throw new Error('not used by nedb-storage.test.ts -- fs.createWriteStream uses fs/handle.ts\'s own open/write, not this') },
    stat: async () => toFileStat(await real.stat()),
    truncate: async (length) => { await real.truncate(length) },
    // A real fsync -- @seald-io/nedb's own flushToStorageAsync (open + sync
    // + close, on both the datafile and its parent directory) is exactly
    // what this proves works end to end on this platform.
    sync: async () => { await real.sync() }
  }
}

/** What a Worker's synchronous twin of orivon.fs adds to the WASI host's driver: whole-file reads and writes. */
export type SyncDiskFs = SyncWasiFs & {
  readFile: (path: string) => Uint8Array
  writeFile: (path: string, data: Uint8Array) => void
}

const guard = <T>(run: () => T): T => { try { return run() } catch (error) { mapError(error) } }

const handleOf = (fd: number, appends: boolean): SyncFileHandle => ({
  read: ({ position, length }) => guard(() => {
    const buffer = Buffer.alloc(length)
    return new Uint8Array(buffer.subarray(0, readSync(fd, buffer, 0, length, position)))
  }),
  write: ({ position, data }) => guard(() => writeSync(fd, data, 0, data.length, appends ? null : position)),
  stat: () => guard(() => toFileStat(fstatSync(fd))),
  truncate: (length) => { guard(() => { ftruncateSync(fd, length) }) },
  sync: () => { guard(() => { fsyncSync(fd) }) },
  close: () => { guard(() => { closeSync(fd) }) }
})

/**
 * The calls a program makes most, `stat`, `open` and those of the open file, answered without a thread of Node's pool in
 * between: that costs ten times what the disk takes. What may wait for another program, such as a FIFO, is opened as before.
 */
function quickOver (fs: Orivon['fs'], resolve: (path: string) => string): { readonly fs: Orivon['fs'], readonly leave: () => void } {
  const left = new Set<number>()
  const { open: slow } = fs
  const quick = {
    stat: async (path: string) => { denyIfRoot(path); return guard(() => toFileStat(statSync(resolve(path)))) },
    open: async (path: string, flags: string): Promise<FileHandle> => {
      denyIfRoot(path)
      const found = guard(() => statSync(resolve(path), { throwIfNoEntry: false }))
      if (found !== undefined && !found.isFile() && !found.isDirectory()) return await slow(path, flags as never)
      const fd = guard(() => openSync(resolve(path), flags))
      left.add(fd)
      const file = handleOf(fd, flags.startsWith('a'))
      const shut = { code: 'closed', message: 'the file is closed' }
      const use = <T>(run: () => T): T => { if (!left.has(fd)) throw Object.assign(new Error(shut.message), shut); return run() }
      return {
        id: `real-disk-fs-handle-${fd}`,
        closed: new Promise(() => {}),
        // The number may be another file's as soon as it is closed: nothing is done with it twice.
        close: async () => { if (left.delete(fd)) file.close() },
        read: async (opts) => use(() => file.read(opts)),
        write: async (opts) => use(() => file.write(opts)),
        stat: async () => use(() => file.stat()),
        truncate: async (length) => { use(() => { file.truncate(length) }) },
        sync: async () => { use(() => { file.sync() }) },
        readable: () => { throw new Error('a program reads by position') },
        writable: () => { throw new Error('a program writes by position') }
      } as FileHandle
    }
  }
  return { fs: Object.assign(fs, quick), leave: () => { for (const fd of left) { left.delete(fd); closeSync(fd) } } }
}

/** The same disk, answered synchronously: what a Worker's bridge gives the WASI host's synchronous driver. */
function syncFsOver (resolve: (path: string, followLast?: boolean) => string): SyncDiskFs {
  return {
    readFile: (path) => { denyIfRoot(path); return guard(() => new Uint8Array(readFileSync(resolve(path)))) },
    writeFile: (path, data) => { denyIfRoot(path); guard(() => { writeFileSync(resolve(path), data) }) },
    open: (path, flags) => { denyIfRoot(path); return handleOf(guard(() => openSync(resolve(path), flags)), String(flags).startsWith('a')) },
    stat: (path) => { denyIfRoot(path); return guard(() => toFileStat(statSync(resolve(path)))) },
    readdir: (path) => { denyIfRoot(path); return guard(() => readdirSync(resolve(path))) },
    mkdir: (path, opts) => { denyIfRoot(path); guard(() => mkdirSync(resolve(path), { recursive: opts?.recursive })) },
    rm: (path, opts) => { denyIfRoot(path); guard(() => { removeSync(resolve(path, false), opts?.recursive) }) },
    rename: (from, to) => { denyIfRoot(from); denyIfRoot(to); guard(() => { renameSync(resolve(from, false), resolve(to, false)) }) }
  }
}

export interface RealDiskFs {
  readonly orivon: Orivon
  /** The synchronous twin, over the same directory. */
  readonly syncFs: SyncDiskFs
  readonly root: string
  /** Reads a file directly off the real filesystem, bypassing the shim entirely -- for asserting the actual on-disk bytes. */
  readRealFile: (relativePath: string) => Promise<string>
  /** True when a real file (or directory) sits at `root`/relativePath -- bypassing the shim entirely, same reason as readRealFile. */
  existsOnDisk: (relativePath: string) => Promise<boolean>
  cleanup: () => Promise<void>
  /** With `quick`: closes the files that nobody closed. */
  leave: () => void
}

/** One per test -- a fresh OS temp directory, deleted in `cleanup()`, or `existing`, which is left as it is. `listsKinds`: `readdir` with `kinds` says what each name is, as a browser that has the option does. `quick`: `quickOver`, for running programs; a test keeps the answers that come later, as a browser's do. */
export async function createRealDiskFs (existing?: string, listsKinds = false, quick = false): Promise<RealDiskFs> {
  const root = existing ?? await mkdtemp(join(tmpdir(), 'orivon-shim-nedb-'))
  // As the broker does, a link that leads out of the folder is refused.
  const resolve = (path: string, followLast = true): string => confined(root, join(root, path), followLast)

  const fs = {
    readFile: async (path) => { denyIfRoot(path); try { return new Uint8Array(await readFile(resolve(path))) } catch (error) { mapError(error) } },
    writeFile: async (path, data) => { denyIfRoot(path); try { await writeFile(resolve(path), data) } catch (error) { mapError(error) } },
    readFileSync: (path) => { denyIfRoot(path); return guard(() => new Uint8Array(readFileSync(resolve(path)))) },
    open: async (path, flags) => { denyIfRoot(path); try { return wrapHandle(await open(resolve(path), flags), String(flags).startsWith('a')) } catch (error) { mapError(error) } },
    mkdir: async (path, opts) => { denyIfRoot(path); try { await mkdir(resolve(path), { recursive: opts?.recursive }) } catch (error) { mapError(error) } },
    readdir: (async (path: string, opts?: { readonly kinds?: boolean }) => {
      denyIfRoot(path)
      try {
        if (!listsKinds || opts?.kinds !== true) return await readdir(resolve(path))
        return await Promise.all((await readdir(resolve(path), { withFileTypes: true })).map(async (entry) => {
          // A link of the disk has the kind of what it leads to inside the folder, or none.
          const is = entry.isSymbolicLink() ? await (async () => await stat(resolve(join(path, entry.name))))().catch(() => undefined) : entry
          return { name: entry.name, isFile: is?.isFile() === true, isDirectory: is?.isDirectory() === true }
        }))
      } catch (error) { mapError(error) }
    }) as unknown as Orivon['fs']['readdir'],
    stat: async (path) => { denyIfRoot(path); try { return toFileStat(await stat(resolve(path))) } catch (error) { mapError(error) } },
    rm: async (path, opts) => { denyIfRoot(path); try { await rm(resolve(path, false), { recursive: opts?.recursive ?? false }) } catch (error) { mapError(error) } },
    rename: async (from, to) => { denyIfRoot(from); denyIfRoot(to); try { await rename(resolve(from, false), resolve(to, false)) } catch (error) { mapError(error) } },
    userSelected: (async () => { throw new Error('not used by nedb-storage.test.ts') }) as Orivon['fs']['userSelected']
  } satisfies Omit<Orivon['fs'], 'rmdir' | 'utimes' | 'chmod'> as Orivon['fs']

  // What the store is still writing when a test ends (the shim's own records follow a call) is waited for before the
  // folder goes: a file made while it is being removed leaves it "not empty".
  // The calls of an open file count: a record is made with several, and the next begins when the file is closed.
  const inFlight = new Set<Promise<unknown>>()
  const counted = (target: object, uncounted: readonly string[]): void => {
    for (const [name, method] of Object.entries(target) as Array<[string, unknown]>) {
      if (typeof method !== 'function' || uncounted.includes(name)) continue
      Object.assign(target, {
        [name]: async (...args: unknown[]): Promise<unknown> => {
          const running = Promise.resolve(method(...args)).then((answer) => {
            if (name === 'open') counted(answer as object, ['readable', 'writable'])
            return answer
          })
          inFlight.add(running)
          try { return await running } finally { inFlight.delete(running) }
        }
      })
    }
  }
  counted(fs, ['readFileSync', 'userSelected'])
  const leave = quick ? quickOver(fs, resolve).leave : () => {}
  const settled = async (): Promise<void> => {
    do {
      await Promise.allSettled(inFlight)
      await new Promise((resolve) => { setImmediate(resolve) })
    } while (inFlight.size > 0)
  }

  return {
    orivon: { version: 0, fs, app: undefined, net: undefined, id: undefined } as unknown as Orivon,
    syncFs: syncFsOver(resolve),
    root,
    leave,
    readRealFile: async (relativePath) => await readFile(join(root, relativePath), 'utf8'),
    existsOnDisk: async (relativePath) => {
      try {
        await stat(join(root, relativePath))
        return true
      } catch {
        return false
      }
    },
    cleanup: async () => {
      await settled()
      // Windows frees a file a moment after the last handle on it is closed, and its folder is not empty until then.
      if (existing === undefined) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
}

/** True when `path` never escaped `root` -- proves a relative path like nedb's own 'settings.db' landed inside the app's own fs root, never anywhere else. */
export function isInside (root: string, path: string): boolean {
  return path === root || path.startsWith(root + sep)
}
