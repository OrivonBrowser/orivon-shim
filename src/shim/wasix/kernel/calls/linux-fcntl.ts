// `fcntl`, number 25. Record locks are linux-locks.ts's; here are the commands
// about signals, leases, folder notices, pipe sizes and write-life hints, with asm-generic's numbers.

import { E, refuse } from '../errno.js'
import { IN } from '../events/masks.js'
import { asyncOf, OWNER, signalOwner } from '../events/sigio.js'
import { leaseOf, setLease } from '../events/leases.js'
import type { Call, OpenFile } from '../types.js'
import { onReleased } from '../descriptors.js'
import { SIGNAL_MOST } from '../signals.js'
import { DirectoryFile } from '../vfs/directory.js'
import { vfsFor } from '../vfs/index.js'
import { eventPath, placeOf } from '../vfs/places.js'
import { PipeEnd } from '../waiting/pipe.js'
import { int, pointer } from './linux-files.js'
import { fcntl as lock } from './linux-locks.js'
import type { LinuxCalls } from './linux.js'

/** `DN_ACCESS` 1, `MODIFY` 2, `CREATE` 4, `DELETE` 8, `RENAME` 0x10, `ATTRIB` 0x20, as the events that set each off. */
const NOTIFY: ReadonlyArray<readonly [number, number]> = [
  [1, IN.ACCESS], [2, IN.MODIFY], [4, IN.CREATE | IN.MOVED_TO], [8, IN.DELETE | IN.MOVED_FROM], [0x10, IN.MOVED_FROM | IN.MOVED_TO], [0x20, IN.ATTRIB]
]
const DN_MULTISHOT = 0x80000000
/** The smallest pipe, and the most an ordinary user may ask for (`/proc/sys/fs/pipe-max-size`). */
const PAGE = 4096
const PIPE_MOST = 1 << 20

const notices = new WeakMap<OpenFile, () => void>()
/** The write-life hint of each open file. */
const hints = new WeakMap<OpenFile, bigint>()

/** The files whose notice is taken down with their last descriptor. */
const cleared = new WeakSet<OpenFile>()

function notify (call: Call, file: OpenFile, asked: number): void {
  if (!(file instanceof DirectoryFile)) refuse(E.NOTDIR)
  notices.get(file)?.()
  notices.delete(file)
  const mask = NOTIFY.reduce((all, [bit, events]) => (asked & bit) !== 0 ? all | events : all, 0)
  if (mask === 0) return
  const path = eventPath(placeOf((file as DirectoryFile).base()))
  if (path === undefined) refuse(E.INVAL)
  const state = asyncOf(file)
  if (state.owner.id === 0) state.owner = { type: OWNER.PID, id: call.process.pid }
  const { kernel } = call
  const stop = vfsFor(kernel).events.folder(path as string, (event) => {
    if ((event & mask) === 0) return
    if ((asked & DN_MULTISHOT) === 0) { notices.get(file)?.(); notices.delete(file) }
    signalOwner(kernel, file)
  })
  notices.set(file, stop)
  // Once for each file: a one-shot notice is asked for again after each event.
  if (!cleared.has(file)) {
    cleared.add(file)
    onReleased(file, () => { notices.get(file)?.() })
  }
}

export function setOwner (file: OpenFile, type: number, id: number): void {
  asyncOf(file).owner = { type, id }
}

/** A positive number names a process, a negative one a group. */
export function ownerOf (value: number): { type: number, id: number } {
  return value < 0 ? { type: OWNER.PGRP, id: -value } : { type: OWNER.PID, id: value }
}

export function getOwner (file: OpenFile): number {
  const { type, id } = asyncOf(file).owner
  return type === OWNER.PGRP ? -id : id
}

function resizePipe (file: OpenFile, asked: number): number {
  if (!(file instanceof PipeEnd)) refuse(E.BADF)
  if (asked > 2 ** 31) refuse(E.INVAL)
  if (asked > PIPE_MOST) refuse(E.PERM)
  let size = PAGE
  while (size < asked) size *= 2
  const pipe = file as PipeEnd
  pipe.resize(size)
  return size
}

function extendedOwner (call: Call, file: OpenFile, at: number, set: boolean): number {
  call.memory.bytes(at, 8)
  if (!set) {
    const { type, id } = asyncOf(file).owner
    call.memory.u32(at, type)
    call.memory.u32(at + 4, id)
    return 0
  }
  const type = call.memory.readU32(at)
  if (type > OWNER.PGRP) refuse(E.INVAL)
  setOwner(file, type, call.memory.readU32(at + 4) | 0)
  return 0
}

const COMMANDS: Readonly<Record<number, (call: Call, file: OpenFile, argument: bigint) => number>> = {
  8: (_call, file, argument) => { const { type, id } = ownerOf(int(argument)); setOwner(file, type, id); return 0 },
  9: (_call, file) => getOwner(file),
  10: (_call, file, argument) => {
    const signal = int(argument)
    if (signal < 0 || signal > SIGNAL_MOST) refuse(E.INVAL)
    asyncOf(file).signal = signal
    return 0
  },
  11: (_call, file) => asyncOf(file).signal,
  15: (call, file, argument) => extendedOwner(call, file, pointer(argument), true),
  16: (call, file, argument) => extendedOwner(call, file, pointer(argument), false),
  1024: (call, file, argument) => { setLease(call.kernel, file, int(argument), call.process.pid); return 0 },
  1025: (call, file) => leaseOf(call.kernel, file),
  1026: (call, file, argument) => { notify(call, file, Number(BigInt.asUintN(32, argument))); return 0 },
  1031: (_call, file, argument) => resizePipe(file, Number(BigInt.asUintN(32, argument))),
  1032: (_call, file) => file instanceof PipeEnd ? file.capacity : refuse(E.BADF),
  // The hint of the file's data and that of this open file, which Linux keeps apart and no store here reads.
  1035: (call, file, argument) => { call.memory.u64(pointer(argument), hints.get(file) ?? 0n); return 0 },
  1036: (call, file, argument) => {
    const hint = call.memory.readU64(pointer(argument))
    if (hint > 5n) refuse(E.INVAL)
    hints.set(file, hint)
    return 0
  }
}

export const linuxFcntl: LinuxCalls = {
  25: async (call, fd, command, argument) => {
    const own = COMMANDS[int(command)]
    if (own === undefined) return await lock(call, int(fd), int(command), pointer(argument))
    return own(call, call.fds.need(int(fd)).file, argument)
  }
}
