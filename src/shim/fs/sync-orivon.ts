// The Worker synchronous twin's `fs` surface (Symbol.for('orivon.synchronous'),
// worker/orivon-client.ts) -- a leaf both fs/core-sync.ts and fs/handle.ts
// import, so neither has to import the other just to reach it (core-sync.ts
// already needs handle.ts's openHandleSync, the one-way dependency core.ts
// and handle.ts already have).
//
// ADR-0016's amendment: every path-based fs *Sync call works over this twin,
// in a Worker (a forked child or a worker_threads thread) of a cross-origin
// isolated app, and on the page, where the preload serves the same members
// over a blocking IPC call. The page's twin has no `open`: a handle-based
// *Sync call (openSync and what rides it) works in a Worker only. Without a
// twin at all -- a Worker with no SharedArrayBuffer -- `syncFs()` throws
// fs/unsupported.ts's own OrivonFsUnsupportedError.

import { isLasting } from '../limit-retry.js'
import { callDeadline, refuseLate } from '../worker/call-deadline.js'
import { SYNCHRONOUS } from '../worker/sync-channel.js'
import { getOrivon, orivonIfAny } from '../orivon-global.js'
import { OrivonFsUnsupportedError } from './unsupported.js'
import { helperStarting, PAGE_CAP, readLarge, removeLarge, spin, startBehind, writeLarge } from './sync-agent.js'
import { heldBytes, heldMoved } from './held-writes.js'
import { toFsError, type FsCall } from './errors.js'
import { attachPageFile, openPageFile, type PageFileWire } from './page-files.js'
import { pageHooks, twinRenames } from './page-hooks.js'
import { appFs, diskNames } from './disk-names.js'

/** What orivon.fs.open's synchronous twin returns: a handle whose own methods block too (orivon-client.ts's `decodeSync`). */
export interface SyncFileHandleWire {
  read (opts: { position: number, length: number }): Uint8Array
  write (opts: { position: number, data: Uint8Array }): number
  stat (): { size: number, isFile: boolean, isDirectory: boolean, mtimeMs: number }
  truncate (length: number): void
  sync (): void
  close (): void
}

/** The same member names orivon.fs (async) has, called blocking instead of awaited. */
export interface SyncOrivonFs {
  stat (path: string): { size: number, isFile: boolean, isDirectory: boolean, mtimeMs: number }
  readFile (path: string): Uint8Array
  writeFile (path: string, data: Uint8Array): void
  mkdir (path: string, opts?: { recursive?: boolean }): void
  readdir (path: string): readonly string[]
  rm (path: string, opts?: { recursive?: boolean }): void
  rename (from: string, to: string): void
  rmdir?(path: string): void
  utimes?(path: string, times: { atimeMs?: number, mtimeMs?: number }): void
  chmod?(path: string, mode: number): void
  /** Absent on the page's twin: a synchronous handle would need the main process to hold state for a blocked caller. */
  open?(path: string, flags: string): SyncFileHandleWire
}

/** A refusal of the origin's call budget, which a wait ends; every other `limit` (a size, the quota) stays one. */
function isBusy (error: unknown): boolean {
  return isLimit(error) && /too frequently/.test(String((error as { message?: unknown }).message))
}

/** A file over the cap on one synchronous read: the bytes the page still holds of it, or fetched whole by the page's helper; `refusal` is thrown where there is neither. */
function largeFile (twin: SyncOrivonFs, path: string, refusal: unknown): Uint8Array {
  const stat = retriedSync(() => twin.stat(path))
  const bytes = stat.size > PAGE_CAP ? heldBytes(path, stat) ?? readLarge(twin, path, stat.size) : undefined
  if (bytes !== undefined) return bytes
  if (helperStarting() && refusal instanceof Error) refusal.message += '; the call works once the page has loaded (the helper for files over 2 MiB is starting)'
  throw refusal
}

/** `rmdir`, `utimes` and `chmod` where the twin has them (disk-entries.ts), each made by `made`; none where it has not. */
function newMembers (twin: SyncOrivonFs, made: (run: () => void) => void): Partial<SyncOrivonFs> {
  const { rmdir, utimes, chmod } = twin
  return {
    ...(rmdir === undefined ? {} : { rmdir: (path: string) => { pageHooks.settle(path); made(() => { rmdir(path) }) } }),
    ...(utimes === undefined ? {} : { utimes: (path: string, times: { atimeMs?: number, mtimeMs?: number }) => { pageHooks.settle(path); made(() => { utimes(path, times) }) } }),
    ...(chmod === undefined ? {} : { chmod: (path: string, mode: number) => { made(() => { chmod(path, mode) }) } })
  }
}

/** The page's twin with what its cap refuses handed to the helper (sync-agent.ts). */
function withLargeFiles (twin: SyncOrivonFs): SyncOrivonFs {
  return {
    stat: (path) => { pageHooks.settle(path); return twin.stat(path) },
    readdir: (path, ...opts: []) => twin.readdir(path, ...opts),
    ...newMembers(twin, (run) => run()),
    mkdir: (path, opts) => { twin.mkdir(path, opts) },
    rename: (from, to) => {
      pageHooks.settle(from)
      pageHooks.removing(to)
      twin.rename(from, to)
      heldMoved(from, to)
      pageHooks.moved(from, to)
      for (const heard of twinRenames) heard(from, to)
    },
    readFile: (path) => {
      pageHooks.settle(path)
      try {
        return twin.readFile(path)
      } catch (error) {
        if (!isLimit(error) || isBusy(error)) throw error
        return largeFile(twin, path, error)
      }
    },
    writeFile: (path, data) => {
      pageHooks.settle(path)
      if (data.length <= PAGE_CAP) twin.writeFile(path, data)
      else writeLarge(twin, path, data)
      pageHooks.written(path)
    },
    rm: (path, opts) => {
      pageHooks.removing(path)
      try {
        twin.rm(path, opts)
      } catch (error) {
        if (!isLimit(error) || isBusy(error) || opts?.recursive !== true || !removeLarge(twin, path)) throw error
      }
      pageHooks.removed(path)
    }
  }
}

/** The page's own calls, each waiting out the call budget: what the open files of page-files.ts work over. */
function waiting (twin: SyncOrivonFs): SyncOrivonFs {
  return {
    stat: (path) => retriedSync(() => twin.stat(path)),
    readdir: (path, ...opts: []) => retriedSync(() => twin.readdir(path, ...opts)),
    ...newMembers(twin, retriedSync),
    mkdir: (path, opts) => { retriedSync(() => { twin.mkdir(path, opts) }) },
    rename: (from, to) => { retriedSync(() => { twin.rename(from, to) }) },
    readFile: (path) => retriedSync(() => twin.readFile(path)),
    writeFile: (path, data) => { retriedSync(() => { twin.writeFile(path, data) }) },
    rm: (path, opts) => { retriedSync(() => { twin.rm(path, opts) }) }
  }
}

/** The page's twin as the channel gives it, or `undefined` in a Worker and where there is none. */
function pageChannel (): SyncOrivonFs | undefined {
  const twin = (getOrivon() as unknown as Record<symbol, { fs: SyncOrivonFs } | undefined>)[SYNCHRONOUS]?.fs
  return twin === undefined || twin.open !== undefined ? undefined : waiting(diskNames(twin, { of: getOrivon(), blocking: true }))
}

/** The blocking side of a file the callback family opened on a page (page-files.ts), or `undefined` off a page. */
export function pageOpener (): ((path: string, flags: string) => PageFileWire) | undefined {
  const twin = pageChannel()
  return twin === undefined ? undefined : (path, flags) => attachPageFile(twin, path, flags)
}

/** `syncFs` for the descriptor calls of `fs`: a Worker's twin holds a file open itself, a page's through page-files.ts. */
export function syncFsForFiles (api: string): SyncOrivonFs & { open: NonNullable<SyncOrivonFs['open']> } {
  const fs = syncFs(api)
  const page = pageChannel()
  if (fs.open !== undefined || page === undefined) return fs as SyncOrivonFs & { open: NonNullable<SyncOrivonFs['open']> }
  return { ...fs, open: (path, flags) => openPageFile(page, path, flags) }
}

const pageTwins = new WeakMap<SyncOrivonFs, SyncOrivonFs>()

/** `undefined` outside a Worker with shared memory -- never throws, for existsSync's own fallback to the page's whole-file-read route. */
export function trySyncFs (): SyncOrivonFs | undefined {
  const orivon = orivonIfAny()
  const twin = (orivon as unknown as Record<symbol, { fs: SyncOrivonFs } | undefined> | undefined)?.[SYNCHRONOUS]?.fs
  if (twin === undefined) return undefined
  // A Worker's twin has `open`, and no cap to get past.
  const whose = { of: orivon, blocking: true }
  if (twin.open !== undefined) return diskNames(twin, whose)
  let page = pageTwins.get(twin)
  if (page === undefined) pageTwins.set(twin, page = withLargeFiles(diskNames(twin, whose)))
  return page
}

/** `orivon.fs.readFileSync`, or over its cap the helper's read. */
export function readWholeSync (path: string): Uint8Array {
  pageHooks.settle(path)
  const page = trySyncFs()
  if (page !== undefined && page.open === undefined) startBehind()
  try {
    return appFs().readFileSync(path)
  } catch (error) {
    const twin = trySyncFs()
    if (twin === undefined || !isLimit(error) || isBusy(error)) throw error
    return largeFile(twin, path, error)
  }
}

/** Every *Sync export calls this first: the one place that decides whether it can run here at all. */
export function syncFs (api: string): SyncOrivonFs {
  const fs = trySyncFs()
  if (fs !== undefined && fs.open === undefined) startBehind()
  if (fs === undefined) {
    throw new OrivonFsUnsupportedError(
      api,
      'this call needs the synchronous channel: the page has it, and so does a forked child or a worker_threads.Worker ' +
      'of a cross-origin isolated app, but not a Worker with no SharedArrayBuffer. Use the async form here',
      'ERR_ORIVON_FS_SYNC_UNSUPPORTED'
    )
  }
  return fs
}

/** Whether a thread here has a blocking channel that can hold a file open. */
export function syncFsHasOpen (): boolean { return trySyncFs()?.open !== undefined }

/** `syncFs` for the handle-based calls (openSync and what rides it): a Worker's twin has `open`, the page's does not. */
export function syncFsWithOpen (api: string): SyncOrivonFs & { open: NonNullable<SyncOrivonFs['open']> } {
  const fs = syncFs(api)
  if (fs.open === undefined) {
    throw new OrivonFsUnsupportedError(
      api,
      'a file handle held across synchronous calls works in a forked child or a worker_threads.Worker of a cross-origin ' +
      'isolated app, not on the page. Use the path-based call (readFileSync, writeFileSync) or the async form here',
      'ERR_ORIVON_FS_SYNC_UNSUPPORTED'
    )
  }
  return fs as SyncOrivonFs & { open: NonNullable<SyncOrivonFs['open']> }
}

/**
 * A rate-limited call was refused before it ran, so asking again is safe, and a synchronous caller has no
 * way to wait and ask again itself: a burst of calls (a program starting up) would otherwise fail the
 * first call past the origin's bucket.
 */
const LIMIT_RETRIES = 40
const LIMIT_BACKOFF_MS = 25
/** How long a thread that may not block spins for the budget to admit a call: past a program's start. */
const PAGE_WAIT_MS = 60_000

function isLimit (error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'limit'
}

/** Blocks for `ms`, or returns false where a thread may not block (a page's main thread): there the caller spins. */
export function sleepSync (ms: number): boolean {
  try {
    // The platform's own, never the page's spinning one the plugin puts in a bundle: this caller waits its own way.
    ;(Reflect.get(Atomics, 'wait') as typeof Atomics.wait)(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    return true
  } catch {
    return false
  }
}

/** Waits `ms` on a thread that may block, and spins on one that may not. */
export function pauseSync (ms: number): void {
  if (!sleepSync(ms)) spin(ms)
}

/** Runs `run`, asking again while the limiter refuses it; any other error, or the last refusal, is thrown as it came. */
function retryLimited<T> (run: () => T, sleep: (ms: number) => boolean | void): T {
  let spun: number | undefined
  for (let attempt = 0; ; attempt += 1) {
    // A wait for the budget can outlast what the call was allowed under.
    refuseLate(callDeadline())
    try {
      return run()
    } catch (error) {
      if (!isLimit(error) || isLasting(error)) throw error
      if (spun === undefined) {
        if (attempt >= LIMIT_RETRIES) throw error
        if (sleep(LIMIT_BACKOFF_MS * Math.min(attempt + 1, 8)) !== false) continue
        spun = 0
      }
      // A size or quota refusal would be spun on for nothing.
      if (!isBusy(error) || spun >= PAGE_WAIT_MS) throw error
      const pause = Math.min(100, 10 * (attempt + 1))
      spin(pause)
      spun += pause
    }
  }
}

/** `run`, asked again while the limiter refuses it, with its errors left as they are for a caller that maps them itself. */
export function retriedSync<T> (run: () => T): T {
  return retryLimited(run, sleepSync)
}

/** Runs one orivon.fs call, rethrowing its OrivonError as a Node-shaped one, Node's own for `call` where Node has words for it -- fs/paths.ts's guarded(), synchronous. */
export function guardedSync<T> (run: () => T, call?: FsCall, sleep: (ms: number) => boolean | void = sleepSync): T {
  try {
    return retryLimited(run, sleep)
  } catch (error) {
    throw toFsError(error, call)
  }
}

/** existsSync's own probe: true/false in a Worker, undefined so the caller can fall back to the page's whole-file read. */
export function tryStatSync (confined: string): boolean | undefined {
  const fs = trySyncFs()
  if (fs === undefined) return undefined
  if (fs.open === undefined) startBehind()
  try {
    retryLimited(() => fs.stat(confined), sleepSync)
    return true
  } catch {
    // Missing, or refused for good: a limit that outlasts the retries is not an answer about the file, but existsSync has no other.
    return false
  }
}
