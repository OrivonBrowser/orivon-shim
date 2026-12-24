// State one running program's imports share: its memory, descriptors, the
// orivon.fs it reaches files through, and whether it has been stopped.

import type { OrivonFs } from '../../contracts/fs.js'
import type { FileStat } from '../../contracts/handles.js'
import { diskNames } from '../fs/disk-names.js'
import { fileAt, keyOf, linkCount } from '../fs/links.js'
import { hasStore } from '../fs/link-store.js'
import { namedFs } from '../fs/named-fs.js'
import { loadRecord } from '../fs/records.js'
import { isRootPath, rootStat } from '../fs/root.js'
import { createWarnOnce } from '../warn-once.js'
import { type Op, fsCall, shimCall } from './effects.js'
import { Filetype, type Filestat, GuestMemory } from './memory.js'
import { FdTable, inodeFor } from './fds.js'
import { type PeekableStdin, type Sink, type StdinSource, peekableStdin } from './stdio.js'
import { keptTimes } from '../fs/times.js'
import { monotonicNs, msToNs } from './time.js'
import { WasiTerminated, type WasiTerminationReason } from './termination.js'

/** The part of orivon.fs a WASI program can reach. A Worker's proxy provides the same shape. */
export type WasiFs = Pick<OrivonFs, 'open' | 'stat' | 'readdir' | 'mkdir' | 'rm' | 'rename'>

export function orivonCode (error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
}

/** The path the file at `path` is known by: a hard link's names are one file. */
export const fileOf = (path: string): string => fileAt(keyOf(path))

export class HostContext {
  readonly memory = new GuestMemory()
  readonly fds = new FdTable()
  /** The site's files, with the names of hard links followed. */
  readonly fs: WasiFs
  readonly args: readonly string[]
  readonly env: readonly string[]
  readonly stdin: PeekableStdin
  readonly stdout: Sink
  readonly stderr: Sink
  /** Whether the broker lists the site's root itself (root-marks.ts). */
  rootListable = true
  #terminated: WasiTerminationReason | undefined
  readonly #termination: Promise<never>
  #rejectTermination: (error: WasiTerminated) => void = () => {}
  readonly #warnOnce = createWarnOnce('orivon WASI host')
  readonly #startedNs = monotonicNs()
  #waitingNs = 0n
  #waiting = 0

  constructor (fs: WasiFs, args: readonly string[], env: readonly string[], stdin: StdinSource, stdout: Sink, stderr: Sink) {
    this.fs = namedFs(diskNames(fs))
    this.args = args
    this.env = env
    this.stdin = peekableStdin(stdin)
    this.stdout = stdout
    this.stderr = stderr
    this.#termination = new Promise<never>((_resolve, reject) => { this.#rejectTermination = reject })
    this.#termination.catch(() => {})
  }

  /**
   * The processor time the program has used, as close as a page can tell: the time it has run, less what it spent
   * waiting on the host. The process and the one thread of it have the same.
   */
  cpuNs (): bigint {
    return monotonicNs() - this.#startedNs - this.#waitingNs
  }

  /** Runs `work`, the time of which is not the program's own. Nested waits count once. */
  async whileWaiting<T> (work: () => Promise<T>): Promise<T> {
    const since = this.#enterWait()
    try {
      return await work()
    } finally {
      this.#leaveWait(since)
    }
  }

  blocked (work: () => void): void {
    const since = this.#enterWait()
    try {
      work()
    } finally {
      this.#leaveWait(since)
    }
  }

  #enterWait (): bigint | undefined {
    return this.#waiting++ === 0 ? monotonicNs() : undefined
  }

  #leaveWait (since: bigint | undefined): void {
    this.#waiting--
    if (since !== undefined) this.#waitingNs += monotonicNs() - since
  }

  terminate (reason: WasiTerminationReason): void {
    if (this.#terminated !== undefined) return
    this.#terminated = reason
    this.#rejectTermination(new WasiTerminated(reason))
  }

  throwIfTerminated (): void {
    if (this.#terminated !== undefined) throw new WasiTerminated(this.#terminated)
  }

  /**
   * Awaits `work` unless the program is stopped first, so kill() also ends a
   * program suspended on a read that never resolves. A value that arrives
   * after the stop goes to `discard`: an open handle is closed, not leaked.
   */
  async untilTerminated<T> (work: Promise<T>, discard?: (value: T) => void): Promise<T> {
    this.throwIfTerminated()
    work.then((value) => { if (this.#terminated !== undefined) discard?.(value) }, () => {})
    return await Promise.race([work, this.#termination])
  }

  /** The broker refuses the root itself; fs/root.ts answers it locally, as the Node shim does. */
  * stat (path: string): Op<FileStat> {
    if (isRootPath(path)) return rootStat()
    const stat = yield * fsCall<FileStat>('stat', path)
    // The times kept for it are read before `filestatOf` asks for them.
    if (hasStore()) yield * shimCall(async () => { await loadRecord(fileOf(path)) }, () => {})
    return stat
  }

  /** `stat`, or undefined when nothing is there. */
  * statIfExists (path: string): Op<FileStat | undefined> {
    try {
      return yield * this.stat(path)
    } catch (error) {
      if (orivonCode(error) === 'notFound') return undefined
      throw error
    }
  }

  /** A gap is named, never silent: one console line per program per call it cannot serve. */
  warnOnce (call: string, why: string): void {
    this.#warnOnce(call, why)
  }
}

/**
 * What a stat of `path` tells a program. The times are the ones set through fs/times.ts, and otherwise the modification
 * time. The names of a hard link are one file: one inode number, one set of times and a count of them.
 */
export function filestatOf (path: string, stat: FileStat): Filestat {
  const file = fileOf(path)
  const kept = keptTimes(file, stat)
  const mtimNs = kept === undefined ? msToNs(stat.mtimeMs) : kept.mtimeNs ?? msToNs(kept.mtimeMs)
  return {
    ino: inodeFor(file),
    nlink: BigInt(linkCount(file)),
    filetype: stat.isDirectory ? Filetype.DIRECTORY : stat.isFile ? Filetype.REGULAR_FILE : Filetype.UNKNOWN,
    size: BigInt(stat.size),
    atimNs: kept === undefined ? mtimNs : kept.atimeNs ?? msToNs(kept.atimeMs),
    mtimNs,
    ctimNs: kept === undefined ? mtimNs : msToNs(kept.ctimeMs)
  }
}
