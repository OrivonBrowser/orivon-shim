// What the store keeps of a file of the site beside orivon.fs: mode, times and extended attributes. These are the records
// the Node side of the shim keeps (fs/records.ts), so what one sets the other reads. A hard link's names share one record,
// under the hidden file their bytes are in.

import type { FileStat } from '../../../../contracts/handles.js'
import type { FileRecord } from '../../../fs/link-store.js'
import { fileAt } from '../../../fs/links.js'
import { onWindows } from '../../../fs/host-system.js'
import { hasRecords, holdingWrites, loadRecord, mayHaveRecord, recordOf, setRecord } from '../../../fs/records.js'
import { keyOf } from '../../../fs/store-keys.js'
import { keepTimesNs, keptTimes } from '../../../fs/times.js'
import { msToNs } from '../../../wasi/time.js'
import { isPickedPath } from '../picked/place.js'
import type { FullFilestat } from '../vfs/filestat.js'

export type { FileRecord }

/**
 * A stat of a store that says the mode its file came with, which a mode set since stands for. `uid` is 0 for a file the site
 * ships: to a program it is another user's, which it may read and never change.
 */
export interface StatWithMode extends FileStat { readonly mode?: number, readonly uid?: 0 }

/**
 * The mode a stat says, where it says one. Windows keeps none and answers these two whatever a file was made or set with
 * (contracts/fs-entries.ts), so there they say nothing; a file the site ships says its own on every system.
 */
export function modeSaid ({ mode, isDirectory }: StatWithMode): { readonly mode?: number } {
  return mode === undefined || (onWindows() && mode === (isDirectory ? 0o777 : 0o666)) ? {} : { mode }
}

export { hasRecords }

const identity = (key: string): string => keyOf(fileAt(key))

// Nothing is kept of what the person picked: the file's modes are not ours to make up, and a pick's id is new at each load
// (dates are held for the family alone, on the node: picked/place.ts).

export async function recordFor (key: string): Promise<FileRecord | undefined> {
  if (!hasRecords() || isPickedPath(key)) return undefined
  const at = identity(key)
  await loadRecord(at)
  return recordOf(at)
}

/** Changes the record of the file at `key`, which `stat` describes; its change time moves. */
export async function changeRecord (key: string, stat: FileStat, patch: (record: FileRecord) => FileRecord): Promise<void> {
  if (isPickedPath(key)) return
  const record = await recordFor(key) ?? {}
  holdingWrites(() => { setRecord(identity(key), { ...patch(record), birthtimeMs: record.birthtimeMs ?? stat.mtimeMs, ctimeMs: Date.now() }) })
}

/** Whether something is kept at the name `key`, of the file there or of one that was. */
export const recordAt = (key: string): boolean => !isPickedPath(key) && mayHaveRecord(identity(key))

/** Whether what is kept of the folder `key` leaves the way through it as it is: nothing, or a record that was read and lets its owner pass. */
export function passable (key: string): boolean {
  if (!recordAt(key)) return true
  const record = recordOf(identity(key))
  return record !== undefined && ((record.mode ?? 0o100) & 0o100) !== 0
}

/** A file or folder just made has nothing kept of an older one of its name. */
export function newAt (key: string): void {
  if (recordAt(key)) setRecord(identity(key), null)
}

/** The mode of a file or folder just made, which `made` describes: its birth time is the time the store gave it, as on Linux. */
export async function keepCreated (key: string, mode: number, made: (() => Promise<FileStat>) | undefined): Promise<void> {
  if (isPickedPath(key)) return
  const guess = Date.now()
  holdingWrites(() => { setRecord(identity(key), { mode, birthtimeMs: guess }) })
  // The time the store gave comes with an answer nobody waits for: whoever looks at the file asks after this, and is answered after it.
  made?.().then(({ mtimeMs }) => {
    const at = identity(key)
    const record = recordOf(at)
    if (record?.birthtimeMs === guess) holdingWrites(() => { setRecord(at, { ...record, birthtimeMs: mtimeMs }) })
  }).catch(() => {})
}

/** Sets a file's times; an undefined one stays what it is. */
export async function keepSiteTimes (key: string, stat: FileStat, atimeNs: bigint | undefined, mtimeNs: bigint | undefined, changedNs?: bigint): Promise<void> {
  await recordFor(key)
  holdingWrites(() => { keepTimesNs(identity(key), stat, atimeNs, mtimeNs, changedNs) })
}

/** The fields of a stat the record answers, for a file the host describes as `stat`. */
export async function recordedFields (key: string, stat: StatWithMode): Promise<Partial<FullFilestat>> {
  const came = modeSaid(stat)
  // Nothing a program kept of an earlier file of that name says anything of one the site ships.
  if (stat.uid === 0) return came
  const record = await recordFor(key)
  if (record === undefined) return came
  const times = keptTimes(identity(key), stat)
  if (times === undefined) return came
  return {
    ...(record.mode === undefined ? came : { mode: record.mode }),
    atimNs: times.atimeNs ?? msToNs(times.atimeMs),
    mtimNs: times.mtimeNs ?? msToNs(times.mtimeMs),
    ctimNs: msToNs(times.ctimeMs),
    btimNs: msToNs(times.birthtimeMs)
  }
}
