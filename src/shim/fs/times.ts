// The times `utimes`, `lutimes` and `futimes` set. The disk takes the modification and access dates of the app's own
// files (disk-entries.ts) and reports the first of them; what it does not report or would not take, and every time of a
// link, a picked path or a browser without `utimes`, the shim keeps in the store (records.ts), keyed by the path the stat
// is of, and `toNodeStats` reads it, over the disk's. A file with no record answers its mtime for all four, as `stats.ts` says. Every page, thread and tab of the app
// sees them, and they outlive a reload.
//
// Times stand for the file as it was when they were set. The record holds the size and mtime the host reported then, and
// the first stat that meets another size or mtime forgets them: the file was written, so its times are the host's again,
// as they are in Node after a write. The mode and the birth time stay. `rename` moves the records, and `rm`, `unlink` and
// `rmdir` drop them.

import { keyOf, under } from './store-keys.js'
import {
  forgetTimes, hasRecords, holdingWrites, isHeld, loadRecordsSync, onlyRepeats, recordKeysUnder, recordOf, setRecord, type FileRecord
} from './records.js'
import { isRootPath } from './root.js'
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

const NANOSECONDS_PER_SECOND = 1e9
const MICROSECOND = 1000
/** The largest second count a `time_t` holds: past it the host refuses the time (`EINVAL`). */
const TIME_T_LIMIT = 2 ** 63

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
 * The times kept for `identity` while the file still is what it was: a stat of it reports `host`. Times that no longer
 * agree are forgotten, the birth time kept. `identity` is empty for a stat of no path (the tests of `toNodeStats` make those).
 */
export function keptTimes (identity: string, host: FileStat): FileTimes | undefined {
  if (identity === '') return undefined
  return timesOf(keyOf(identity), recordOf(keyOf(identity)), host)
}

function timesOf (key: string, record: FileRecord | undefined, host: FileStat): FileTimes | undefined {
  if (record === undefined) return undefined
  let { times } = record
  if (times !== undefined && (times.size !== host.size || times.hostMtimeMs !== host.mtimeMs)) {
    forgetTimes(key, record)
    times = undefined
  }
  const birthtimeMs = record.birthtimeMs ?? host.mtimeMs
  const ctimeMs = record.ctimeMs === undefined ? host.mtimeMs : Math.max(record.ctimeMs, host.mtimeMs)
  return {
    atimeMs: times?.atimeMs ?? host.mtimeMs,
    mtimeMs: times?.mtimeMs ?? host.mtimeMs,
    ctimeMs,
    birthtimeMs,
    ...(times?.atimeNs === undefined ? {} : { atimeNs: BigInt(times.atimeNs) }),
    ...(times?.mtimeNs === undefined ? {} : { mtimeNs: BigInt(times.mtimeNs) })
  }
}

/** One time to set: its milliseconds, and its nanoseconds where the caller has them. */
interface NewTime { readonly ms: number, readonly ns?: bigint | undefined }

/** Whether `identity` is a file or folder of the app's own files, whose dates and mode the disk can hold. */
export function onDisk (identity: string): boolean {
  return identity !== '' && !identity.startsWith('/') && !isRootPath(identity)
}

/** What of `utimes`' seconds the disk is asked to set: a time before 1970, or none, stays with the record. */
export function diskTimes (atimeSeconds: number, mtimeSeconds: number): { atimeMs?: number, mtimeMs?: number } {
  const [atimeMs, mtimeMs] = [atimeSeconds, mtimeSeconds].map((seconds) => Number.isNaN(seconds) ? undefined : hostMilliseconds(seconds))
  return {
    ...(atimeMs !== undefined && atimeMs >= 0 ? { atimeMs } : {}),
    ...(mtimeMs !== undefined && mtimeMs >= 0 ? { mtimeMs } : {})
  }
}

const same = (one: number, other: number): boolean => Math.abs(one - other) < 0.001

/**
 * Keeps `atime` and `mtime` for the file `identity`; an undefined one stays what it is. The change time is `changed`. `host` is
 * the stat before the call and `written` the one after the disk was given what it takes, the same where it was given nothing.
 */
function keep (identity: string, host: FileStat, atime: NewTime | undefined, mtime: NewTime | undefined, written: FileStat = host, changed = Date.now()): void {
  if (atime === undefined && mtime === undefined) return
  const key = keyOf(identity)
  const record = recordOf(key)
  const current = timesOf(key, record, host)
  const accessed = atime ?? { ms: current?.atimeMs ?? host.mtimeMs, ns: current?.atimeNs }
  const modified = mtime ?? { ms: current?.mtimeMs ?? host.mtimeMs, ns: current?.mtimeNs }
  const { times: _replaced, ...rest } = record ?? {}
  const times = {
    atimeMs: accessed.ms,
    mtimeMs: modified.ms,
    ...(accessed.ns === undefined ? {} : { atimeNs: String(accessed.ns) }),
    ...(modified.ns === undefined ? {} : { mtimeNs: String(modified.ns) }),
    size: written.size,
    hostMtimeMs: written.mtimeMs
  }
  // What the disk now says needs no record: both dates are its modification date.
  const repeats = written !== host && accessed.ns === undefined && modified.ns === undefined && same(accessed.ms, written.mtimeMs) && same(modified.ms, written.mtimeMs)
  const next: FileRecord = { ...rest, birthtimeMs: record?.birthtimeMs ?? host.mtimeMs, ctimeMs: changed, ...(repeats ? {} : { times }) }
  setRecord(key, onlyRepeats(next, written.mtimeMs) ? null : next)
}

/**
 * Sets the times of the file `identity`, which a stat has just found to be `host`. `NaN` leaves that time as it is, as the
 * host reads it; the change time is now. `syscall` and `path` name the call in the error for a time the host cannot hold.
 */
export function keepTimes (identity: string, host: FileStat, atimeSeconds: number, mtimeSeconds: number, syscall: string, path?: string, written?: FileStat): void {
  checkTimes(atimeSeconds, mtimeSeconds, syscall, path)
  const time = (seconds: number): NewTime | undefined => Number.isNaN(seconds) ? undefined : { ms: hostMilliseconds(seconds) }
  keep(identity, host, time(atimeSeconds), time(mtimeSeconds), written)
}

/** keepTimes for the nanoseconds a WASI program names: an undefined time is left as it is. */
export function keepTimesNs (identity: string, host: FileStat, atimeNs: bigint | undefined, mtimeNs: bigint | undefined, changedNs?: bigint): void {
  const time = (ns: bigint | undefined): NewTime | undefined => ns === undefined ? undefined : { ms: Number(ns / 1000n) / 1000, ns }
  keep(identity, host, time(atimeNs), time(mtimeNs), host, time(changedNs)?.ms)
}

/** `EINVAL` for a time the host cannot hold. */
export function checkTimes (atimeSeconds: number, mtimeSeconds: number, syscall: string, path?: string): void {
  for (const seconds of [atimeSeconds, mtimeSeconds]) {
    if (Math.abs(seconds) >= TIME_T_LIMIT) throw fsError('EINVAL', 'invalid argument', syscall, path)
  }
}

/** The removal of one file: its record, whether or not it was read. */
export function dropTimes (identity: string): void {
  if (hasRecords()) setRecord(keyOf(identity), null)
}

/** A removal: the record of `identity`, and every one inside it. An asynchronous caller reads the records first (`loadRecords`). */
export function dropTimesUnder (identity: string): void {
  if (!hasRecords()) return
  loadRecordsSync()
  const folder = keyOf(identity)
  for (const key of recordKeysUnder(folder)) setRecord(key, null)
  setRecord(folder, null)
}

/** A rename: the records at and inside `from` go to `to` with their change time moved to now, and any at or inside `to` are gone. */
export function moveTimes (from: string, to: string): void {
  if (!hasRecords()) return
  const [source, target] = [keyOf(from), keyOf(to)]
  if (source === target) return
  loadRecordsSync()
  const moved = recordKeysUnder(source).map((key) => [key, recordOf(key)] as const)
  dropTimesUnder(target)
  const ctimeMs = Date.now()
  for (const [key, record] of moved) {
    // A change that was held back is held back under the new name too.
    const hold = isHeld(key)
    setRecord(key, null)
    if (record === undefined || !under(key, source)) continue
    const move = (): void => { setRecord(`${target}${key.slice(source.length)}`, { ...record, ctimeMs }) }
    if (hold) holdingWrites(move)
    else move()
  }
}
