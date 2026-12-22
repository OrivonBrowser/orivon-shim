// The times `utimes`, `lutimes` and `futimes` set. orivon.fs reports a file's size, kind and mtime and has no call that
// sets a time, so the shim keeps them itself: a table of this page or Worker, keyed by the path the stat is of, that
// `toNodeStats` reads. A file the table holds answers the times that were set; any other answers its mtime for all four,
// as `stats.ts` says. What it cannot do: another realm of the app, a WASI program and the disk never see these times, and
// a reload loses them.
//
// An entry stands for the file as it was when the times were set. It holds the size and mtime the host reported then, and
// the first stat that meets another size or mtime drops it: the file was written, so its times are the host's again, as
// they are in Node after a write. `rename` moves the entries, and `rm`, `unlink` and `rmdir` drop them.

import { keyOf } from './links.js'
import { fsError } from './errors.js'
import type { FileStat } from '../../contracts/handles.js'

/** The four times of a stat, in milliseconds. */
export interface FileTimes {
  readonly atimeMs: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly birthtimeMs: number
  /** Exact nanoseconds, for a time a WASI program set: a number of milliseconds cannot hold one. */
  readonly atimeNs?: bigint | undefined
  readonly mtimeNs?: bigint | undefined
}

interface Kept {
  readonly atimeMs: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly atimeNs?: bigint | undefined
  readonly mtimeNs?: bigint | undefined
  /** What the host reported when the times were set: an entry holds only while it still does. */
  readonly size: number
  readonly hostMtimeMs: number
}

/** More entries than this and the oldest is forgotten: its file reads as one whose times were never set. */
const LIMIT = 100_000
const NANOSECONDS_PER_SECOND = 1e9
const MICROSECOND = 1000
/** The largest second count a `time_t` holds: past it the host refuses the time (`EINVAL`). */
const TIME_T_LIMIT = 2 ** 63

const entries = new Map<string, Kept>()
/** For each folder, how many entries lie inside it: a removal or a rename looks inside a folder only when this says something is there. */
const holders = new Map<string, number>()

function folderKeys (key: string): string[] {
  const parts = key.split('/')
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/')).filter((folder) => folder !== '' && folder !== '.')
}

function hold (key: string, by: 1 | -1): void {
  for (const folder of folderKeys(key)) {
    const count = (holders.get(folder) ?? 0) + by
    if (count > 0) holders.set(folder, count)
    else holders.delete(folder)
  }
}

function remove (key: string): void {
  if (entries.delete(key)) hold(key, -1)
}

function store (key: string, kept: Kept): void {
  if (entries.has(key)) remove(key)
  else if (entries.size >= LIMIT) {
    const oldest = entries.keys().next()
    if (oldest.done !== true) remove(oldest.value)
  }
  entries.set(key, kept)
  hold(key, 1)
}

/**
 * A time in seconds as the host holds it: libuv takes the whole seconds and the fraction in nanoseconds, cuts the
 * nanoseconds to whole microseconds, and a stat reads it back as seconds times 1000 plus nanoseconds over a million.
 * `1.9999995` is read back as `1999.999`.
 */
export function hostMilliseconds (seconds: number): number {
  let whole = Math.trunc(seconds)
  let nanoseconds = Math.trunc((seconds - whole) * NANOSECONDS_PER_SECOND)
  nanoseconds -= nanoseconds % MICROSECOND
  if (nanoseconds < 0) {
    nanoseconds += NANOSECONDS_PER_SECOND
    whole -= 1
  }
  return whole * 1000 + nanoseconds / 1e6
}

/**
 * The times kept for `identity` while the file still is what it was: a stat of it reports `host`. An entry that no longer
 * agrees is dropped. `identity` is empty for a stat of no path (the tests of `toNodeStats` make those).
 */
export function keptTimes (identity: string, host: FileStat): FileTimes | undefined {
  if (entries.size === 0 || identity === '') return undefined
  const key = keyOf(identity)
  const kept = entries.get(key)
  if (kept === undefined) return undefined
  if (kept.size !== host.size || kept.hostMtimeMs !== host.mtimeMs) {
    remove(key)
    return undefined
  }
  return {
    atimeMs: kept.atimeMs, mtimeMs: kept.mtimeMs, ctimeMs: kept.ctimeMs, birthtimeMs: kept.hostMtimeMs, atimeNs: kept.atimeNs, mtimeNs: kept.mtimeNs
  }
}

/**
 * Sets the times of the file `identity`, which a stat has just found to be `host`. `NaN` leaves that time as it is, as the
 * host reads it; the change time is now. `syscall` and `path` name the call in the error for a time the host cannot hold.
 */
export function keepTimes (identity: string, host: FileStat, atimeSeconds: number, mtimeSeconds: number, syscall: string, path?: string): void {
  for (const seconds of [atimeSeconds, mtimeSeconds]) {
    if (Math.abs(seconds) >= TIME_T_LIMIT) throw fsError('EINVAL', 'invalid argument', syscall, path)
  }
  if (Number.isNaN(atimeSeconds) && Number.isNaN(mtimeSeconds)) return
  const current = keptTimes(identity, host) ?? { atimeMs: host.mtimeMs, mtimeMs: host.mtimeMs, ctimeMs: host.mtimeMs, birthtimeMs: host.mtimeMs }
  store(keyOf(identity), {
    atimeMs: Number.isNaN(atimeSeconds) ? current.atimeMs : hostMilliseconds(atimeSeconds),
    mtimeMs: Number.isNaN(mtimeSeconds) ? current.mtimeMs : hostMilliseconds(mtimeSeconds),
    atimeNs: Number.isNaN(atimeSeconds) ? current.atimeNs : undefined,
    mtimeNs: Number.isNaN(mtimeSeconds) ? current.mtimeNs : undefined,
    ctimeMs: Date.now(),
    size: host.size,
    hostMtimeMs: host.mtimeMs
  })
}

/** keepTimes for the nanoseconds a WASI program names: an undefined time is left as it is. */
export function keepTimesNs (identity: string, host: FileStat, atimeNs: bigint | undefined, mtimeNs: bigint | undefined): void {
  if (atimeNs === undefined && mtimeNs === undefined) return
  const current = keptTimes(identity, host) ?? { atimeMs: host.mtimeMs, mtimeMs: host.mtimeMs, ctimeMs: host.mtimeMs, birthtimeMs: host.mtimeMs }
  const ms = (ns: bigint): number => Number(ns / 1000n) / 1000
  store(keyOf(identity), {
    atimeMs: atimeNs === undefined ? current.atimeMs : ms(atimeNs),
    mtimeMs: mtimeNs === undefined ? current.mtimeMs : ms(mtimeNs),
    atimeNs: atimeNs ?? current.atimeNs,
    mtimeNs: mtimeNs ?? current.mtimeNs,
    ctimeMs: Date.now(),
    size: host.size,
    hostMtimeMs: host.mtimeMs
  })
}

/** Whether `key` is `folder` or inside it. */
function isUnder (key: string, folder: string): boolean {
  return key === folder || key.startsWith(`${folder}/`)
}

/** A removal: the entry of `identity`, and every one inside it. */
export function dropTimesUnder (identity: string): void {
  if (entries.size === 0) return
  const folder = keyOf(identity)
  remove(folder)
  if ((holders.get(folder) ?? 0) === 0) return
  for (const key of [...entries.keys()]) if (isUnder(key, folder)) remove(key)
}

/** A rename: the entries at and inside `from` go to `to` with their change time moved to now, and any at or inside `to` are gone. */
export function moveTimes (from: string, to: string): void {
  if (entries.size === 0) return
  const [source, target] = [keyOf(from), keyOf(to)]
  if (source === target) return
  const inside = (holders.get(source) ?? 0) > 0
  const own = entries.get(source)
  const moved: Array<readonly [string, Kept]> = inside ? [...entries].filter(([key]) => isUnder(key, source)) : own === undefined ? [] : [[source, own]]
  dropTimesUnder(target)
  const now = Date.now()
  for (const [key, kept] of moved) {
    remove(key)
    store(`${target}${key.slice(source.length)}`, { ...kept, ctimeMs: now })
  }
}
