// The two calls that set a file's times. orivon.fs sets none, so the shim keeps them (../../fs/times.ts), and a Node
// program and a WASI program of one site read the same ones.

import type { FileStat } from '../../../contracts/handles.js'
import type { HostContext } from '../context.js'
import { type Op, handleCall } from '../effects.js'
import { Errno } from '../errno.js'
import type { FdEntry } from '../fds.js'
import { keepPathTimes } from '../path-ops.js'
import { realtimeNs } from '../time.js'
import { Fstflags, Rights } from './flags.js'
import { denies } from './rights.js'

export interface Times {
  readonly atimeNs: bigint | undefined
  readonly mtimeNs: bigint | undefined
}

/** The times `fstFlags` names; a request for both a given time and now is INVAL, as on every runtime. */
export function timesOf (atim: bigint, mtim: bigint, fstFlags: number): Times | number {
  const has = (flag: number): boolean => (fstFlags & flag) !== 0
  if ((has(Fstflags.ATIM) && has(Fstflags.ATIM_NOW)) || (has(Fstflags.MTIM) && has(Fstflags.MTIM_NOW))) return Errno.INVAL
  const pick = (given: number, now: number, value: bigint): bigint | undefined =>
    has(given) ? BigInt.asUintN(64, value) : has(now) ? realtimeNs() : undefined
  return { atimeNs: pick(Fstflags.ATIM, Fstflags.ATIM_NOW, atim), mtimeNs: pick(Fstflags.MTIM, Fstflags.MTIM_NOW, mtim) }
}

export function * fdTimes (ctx: HostContext, entry: FdEntry | undefined, atim: bigint, mtim: bigint, fstFlags: number): Op<number> {
  if (entry === undefined) return Errno.BADF
  // Standard input and output have no file, so nothing to set, as on Wasmer.
  if ((entry.kind !== 'file' && entry.kind !== 'directory') || denies(entry, Rights.FD_FILESTAT_SET_TIMES)) return Errno.NOTCAPABLE
  const times = timesOf(atim, mtim, fstFlags)
  if (typeof times === 'number') return times
  const stat: FileStat = entry.kind === 'file' ? yield * handleCall<FileStat>(entry.handle, 'stat') : yield * ctx.stat(entry.path)
  yield * keepPathTimes(entry.path, stat, times.atimeNs, times.mtimeNs)
  return Errno.SUCCESS
}
