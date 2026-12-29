// The advisory locks of one family's files, as Linux keeps them: byte ranges owned by a process (`F_SETLK`) or by an open
// file description (`F_OFD_SETLK`), and whole-file `flock` locks, which the ranges do not see. A file is known by its
// identity, so two spellings of a path, a rename and a second open all meet the same locks.

import { live } from './call.js'
import { Changes } from './changes.js'
import { E, refuse } from './errno.js'
import { LIMITS } from './limits.js'
import { lockName, type LockManagerLike, WebHold } from './lock-holds.js'
import type { Call, OpenFile, Process } from './types.js'

export const Lock = { READ: 0, WRITE: 1, NONE: 2 } as const
export type LockType = typeof Lock[keyof typeof Lock]

/** Past every offset a file can have: the end of a range that goes to the end of the file, however long it grows. */
export const TO_THE_END = 1n << 63n

/** A process, or an open file description. */
export type Owner = Process | OpenFile

export interface Range {
  readonly owner: Owner
  readonly type: typeof Lock.READ | typeof Lock.WRITE
  readonly start: bigint
  /** One past the last byte. */
  readonly end: bigint
}

export interface LockRequest {
  readonly owner: Owner
  readonly type: LockType
  readonly start: bigint
  readonly end: bigint
}

/** What a lock is taken on: the object that stands for the file, and its real path where other kernels can reach it. */
export interface Target {
  readonly identity: object
  readonly path: string | undefined
}

function overlaps (one: Range, other: LockRequest): boolean {
  return one.start < other.end && other.start < one.end
}

class FileLocks extends Changes {
  ranges: Range[] = []
  readonly flocks = new Map<OpenFile, typeof Lock.READ | typeof Lock.WRITE>()
  /** Calls under way on this file, which keep its record and its hold. */
  users = 0

  constructor (readonly identity: object, public hold: WebHold | undefined) { super() }

  get empty (): boolean { return this.ranges.length === 0 && this.flocks.size === 0 }

  conflict (wanted: LockRequest): Range | undefined {
    return this.ranges.find((range) => range.owner !== wanted.owner && overlaps(range, wanted) &&
      (range.type === Lock.WRITE || wanted.type === Lock.WRITE))
  }

  /** Puts `wanted` in the place of what its owner had there, splitting and joining ranges; NONE unlocks. */
  apply (wanted: LockRequest): void {
    const next: Range[] = []
    let { start, end } = wanted
    for (const range of this.ranges) {
      if (range.owner !== wanted.owner) { next.push(range); continue }
      // Ranges of one kind that meet or touch become one.
      if (range.type === wanted.type && range.start <= end && start <= range.end) {
        if (range.start < start) start = range.start
        if (range.end > end) end = range.end
        continue
      }
      if (!overlaps(range, wanted)) { next.push(range); continue }
      if (range.start < wanted.start) next.push({ ...range, end: wanted.start })
      if (range.end > wanted.end) next.push({ ...range, start: wanted.end })
    }
    if (wanted.type !== Lock.NONE) next.push({ owner: wanted.owner, type: wanted.type, start, end })
    if (next.length > LIMITS.lockRanges) refuse(E.NOLCK)
    // In the order of their bytes, which is how `F_GETLK` names the first in the way.
    this.ranges = next.sort((one, other) => one.start < other.start ? -1 : one.start > other.start ? 1 : 0)
  }

  flockConflict (owner: OpenFile, type: LockType): boolean {
    return [...this.flocks].some(([other, held]) => other !== owner && (held === Lock.WRITE || type === Lock.WRITE))
  }

  /** Drops every lock of `owner`; true when it had one. */
  drop (owner: Owner): boolean {
    const before = this.ranges.length
    this.ranges = this.ranges.filter((range) => range.owner !== owner)
    const flocked = this.flocks.delete(owner as OpenFile)
    return flocked || this.ranges.length !== before
  }
}

/** What a lock has to agree with beside the kernels' own, before it is granted (database/). */
export interface Beside {
  /** Runs `take`, which answers whether the lock was still to be had, once the others agree; false where they do not. */
  readonly grant: (take: () => boolean) => Promise<boolean>
  /** Before a lock is given back. */
  readonly before: () => Promise<void>
  /** After locks were given back. */
  readonly settle: () => Promise<void>
  /** Whether another holds what `F_GETLK` asks about. */
  readonly meets: () => Promise<boolean>
}

/** How often a lock another holds in `Beside`'s way, which tells nobody that it is free, is asked for again. */
const BESIDE_MS = 20

/** A process that waits in `F_SETLKW`, which a cycle is found through. */
interface Waiting {
  readonly locks: FileLocks
  readonly wanted: LockRequest
}

/** The hold on one path's Web Lock, and this kernel's files that stand on it. */
interface SharedHold {
  readonly hold: WebHold
  readonly files: Set<FileLocks>
}

export class Locks {
  readonly #files = new Map<object, FileLocks>()
  /** By name, not by file: a removed file and the one made in its place are two files under one path, and one kernel
   * must not wait for itself. */
  readonly #holds = new Map<string, SharedHold>()
  /** By name too: the release under way of a hold that was dropped, which the next hold of the name waits for. */
  readonly #releasing = new Map<string, Promise<unknown>>()
  readonly #waiting = new Map<Process, Set<Waiting>>()

  /** Told of a file that lost locks with a descriptor or a program. */
  released: ((identity: object) => void) | undefined

  constructor (readonly manager: () => LockManagerLike | undefined) {}

  /** The ranges held on a file. */
  of (identity: object | undefined): readonly Range[] { return identity === undefined ? [] : this.#files.get(identity)?.ranges ?? [] }

  /** The same as they would be with `wanted`. */
  with (identity: object, wanted: LockRequest): readonly Range[] {
    const locks = new FileLocks(identity, undefined)
    locks.ranges = [...this.of(identity)]
    locks.apply(wanted)
    return locks.ranges
  }

  #of (target: Target): FileLocks {
    let locks = this.#files.get(target.identity)
    if (locks === undefined) {
      locks = new FileLocks(target.identity, undefined)
      this.#files.set(target.identity, locks)
    }
    if (locks.hold === undefined && target.path !== undefined) {
      const manager = this.manager()
      if (manager === undefined) refuse(E.NOLCK)
      const name = lockName(target.path)
      let shared = this.#holds.get(name)
      if (shared === undefined) {
        const files = new Set<FileLocks>()
        shared = { files, hold: new WebHold(manager as LockManagerLike, name, () => { for (const each of files) each.changed() }, this.#releasing.get(name)) }
        this.#holds.set(name, shared)
      }
      shared.files.add(locks)
      locks.hold = shared.hold
    }
    return locks
  }

  /** Lets go of what nothing needs any more. */
  #settle (locks: FileLocks): void {
    if (locks.users > 0 || !locks.empty) return
    this.#files.delete(locks.identity)
    const { hold } = locks
    if (hold === undefined) return
    const shared = this.#holds.get(hold.name)
    shared?.files.delete(locks)
    if (shared === undefined || shared.files.size > 0) return
    this.#holds.delete(hold.name)
    hold.letGo()
    const { released } = hold
    this.#releasing.set(hold.name, released)
    void released.then(() => { if (this.#releasing.get(hold.name) === released) this.#releasing.delete(hold.name) })
  }

  /** Whether another process of this family waits, through any number of others, for `process`. */
  #closesACycle (process: Process, locks: FileLocks, wanted: LockRequest): boolean {
    const blockers = (from: FileLocks, request: LockRequest): Process[] => from.ranges
      .filter((range) => range.owner !== request.owner && overlaps(range, request) && (range.type === Lock.WRITE || request.type === Lock.WRITE))
      .map((range) => range.owner)
      .filter((owner): owner is Process => 'pid' in owner)
    const seen = new Set<Process>()
    const next = blockers(locks, wanted)
    for (let other = next.pop(); other !== undefined; other = next.pop()) {
      if (other === process) return true
      if (seen.has(other)) continue
      seen.add(other)
      for (const waiting of this.#waiting.get(other) ?? []) next.push(...blockers(waiting.locks, waiting.wanted))
    }
    return false
  }

  /**
   * Runs `grant` once nothing of this family stands in its way (`blocked`) and this kernel holds the file. Without
   * `wait`, fails with AGAIN where it would have to.
   */
  async #take (call: Call, target: Target, wait: boolean, blocked: (locks: FileLocks) => boolean, grant: (locks: FileLocks) => void, beside?: Beside): Promise<void> {
    const locks = this.#of(target)
    locks.users++
    try {
      const { hold } = locks
      if (beside !== undefined) { await this.#takeBeside(call, locks, wait, blocked, grant, beside); return }
      if (!wait) {
        if (hold !== undefined && !await hold.takeIfFree()) refuse(hold.failed ? E.NOLCK : E.AGAIN)
        if (blocked(locks)) refuse(E.AGAIN)
        grant(locks)
        return
      }
      await call.wait([locks], () => {
        if (blocked(locks)) return undefined
        if (hold !== undefined && !hold.held) {
          if (hold.failed) refuse(E.NOLCK)
          hold.want()
          return undefined
        }
        grant(locks)
        return true
      })
    } finally {
      locks.users--
      this.#settle(locks)
    }
  }

  async #takeBeside (call: Call, locks: FileLocks, wait: boolean, blocked: (locks: FileLocks) => boolean, grant: (locks: FileLocks) => void, beside: Beside): Promise<void> {
    const { hold } = locks
    for (;;) {
      const free = hold === undefined || await hold.takeIfFree()
      if (hold?.failed === true) refuse(E.NOLCK)
      if (free && !blocked(locks) && await beside.grant(() => {
        live(call)
        if (blocked(locks) || hold?.held === false) return false
        grant(locks)
        return true
      })) return
      if (!wait) refuse(E.AGAIN)
      await call.wait([locks], () => undefined, { until: performance.now() + BESIDE_MS })
    }
  }

  /**
   * A byte-range lock or unlock. `open` says whether the descriptor it came through is still the file's, which another
   * thread may have closed while this one waited.
   */
  async setRange (call: Call, target: Target, wanted: LockRequest, wait: boolean, open: () => boolean, beside?: Beside): Promise<void> {
    if (wanted.type === Lock.NONE) {
      const locks = this.#files.get(target.identity)
      if (locks === undefined) return
      locks.users++
      try {
        await beside?.before()
        locks.apply(wanted)
        locks.changed()
        await beside?.settle()
      } finally {
        locks.users--
        this.#settle(locks)
      }
      return
    }
    const process = 'pid' in wanted.owner ? wanted.owner : undefined
    let waiting: Waiting | undefined
    try {
      await this.#take(call, target, wait, (locks) => {
        if (!open()) refuse(E.BADF)
        if (locks.conflict(wanted) === undefined) return false
        if (wait && process !== undefined) {
          if (this.#closesACycle(process, locks, wanted)) refuse(E.DEADLK)
          if (waiting === undefined) {
            waiting = { locks, wanted }
            const own = this.#waiting.get(process) ?? new Set()
            this.#waiting.set(process, own.add(waiting))
          }
        }
        return true
      }, (locks) => {
        locks.apply(wanted)
        // A read lock that replaces a write lock lets readers in.
        locks.changed()
      }, beside)
      // One lock in the place of another may need less of the others.
      if (wanted.type === Lock.READ) await beside?.settle()
    } finally {
      if (waiting !== undefined) {
        const own = this.#waiting.get(process as Process)
        own?.delete(waiting)
        if (own?.size === 0) this.#waiting.delete(process as Process)
      }
    }
  }

  /** `F_GETLK`: the lock that would stand in the way of `wanted`, or undefined where it would be given. */
  async blocking (target: Target, wanted: LockRequest, beside?: Beside): Promise<Omit<Range, 'owner'> & { readonly owner: Owner | undefined } | undefined> {
    const locks = this.#of(target)
    locks.users++
    try {
      const own = locks.conflict(wanted)
      if (own !== undefined) return own
      const { hold } = locks
      const free = hold === undefined || await hold.takeIfFree()
      if (!free || await beside?.meets() === true) {
        if (hold?.failed === true) refuse(E.NOLCK)
        // Another kernel's: which bytes it has is not told, so all that were asked about.
        return { owner: undefined, type: Lock.WRITE, start: wanted.start, end: wanted.end }
      }
      return undefined
    } finally {
      locks.users--
      this.#settle(locks)
    }
  }

  /** `flock`. A change from one kind to the other gives up the old lock first, as on Linux. */
  async flock (call: Call, target: Target, owner: OpenFile, type: LockType, wait: boolean, open: () => boolean): Promise<void> {
    const before = this.#files.get(target.identity)
    const held = before?.flocks.get(owner)
    if (held === type) return
    if (before !== undefined && held !== undefined) {
      before.flocks.delete(owner)
      before.changed()
    }
    if (type === Lock.NONE) {
      if (before !== undefined) this.#settle(before)
      return
    }
    await this.#take(call, target, wait, (locks) => {
      if (!open()) refuse(E.BADF)
      return locks.flockConflict(owner, type)
    }, (locks) => { locks.flocks.set(owner, type) })
  }

  /** `owner` is gone, or a process closed a descriptor of the file: its locks on it go. */
  /** Every lock held, with the file each is on: what `/proc/locks` lists. */
  held (): Array<{ readonly identity: object, readonly ranges: readonly Range[], readonly flocks: ReadonlyMap<OpenFile, typeof Lock.READ | typeof Lock.WRITE> }> {
    return [...this.#files.values()].filter((locks) => !locks.empty)
  }

  release (identity: object, owner: Owner): void {
    const locks = this.#files.get(identity)
    if (locks === undefined || !locks.drop(owner)) return
    locks.changed()
    this.#settle(locks)
    this.released?.(identity)
  }
}
