// `fcntl`'s record locks and `flock`, as numbers of the Linux call (linux.ts). `struct flock` is the sysroot's: l_type,
// l_whence, l_start, l_len and l_pid at 0, 2, 8, 16 and 24 of 32 bytes.

import { Databases } from '../database/index.js'
import { onClosing, type Closing } from '../closing.js'
import { onReleased } from '../descriptors.js'
import { E, refuse } from '../errno.js'
import { Lock, Locks, type LockRequest, type LockType, type Owner, type Target, TO_THE_END } from '../locks.js'
import type { Call, Descriptor, Kernel, OpenFile } from '../types.js'
import { DirectoryFile } from '../vfs/directory.js'
import { RegularFile } from '../vfs/file.js'
import { type Mappable, storesOf } from '../vfs/mapped.js'
import { MemoryFile } from '../vfs/memory.js'
import { placeOf } from '../vfs/places.js'
import { Positioned } from '../vfs/positioned.js'
import type { LinuxCalls } from './linux.js'

const FLOCK_BYTES = 32
const SEEK = { SET: 0, CUR: 1, END: 2 } as const
const LOCK_SH = 1
const LOCK_EX = 2
const LOCK_NB = 4
const LOCK_UN = 8
/** asm-generic's commands, whatever a C library's headers call them: it translates on the way out. */
const COMMANDS: Readonly<Record<number, { readonly ofd: boolean, readonly what: 'get' | 'set' | 'wait' }>> = {
  5: { ofd: false, what: 'get' },
  6: { ofd: false, what: 'set' },
  7: { ofd: false, what: 'wait' },
  36: { ofd: true, what: 'get' },
  37: { ofd: true, what: 'set' },
  38: { ofd: true, what: 'wait' }
}
const LAST_OFFSET = TO_THE_END - 1n

const families = new WeakMap<Kernel, Locks>()
const ofKernel = new WeakMap<Kernel, Databases>()

function locksOf (kernel: Kernel): Locks {
  let locks = families.get(kernel)
  if (locks === undefined) {
    const manager = (): LockManager | Pick<LockManager, 'request'> | undefined => kernel.options.locks ?? (globalThis.navigator as { locks?: LockManager } | undefined)?.locks
    locks = new Locks(manager)
    families.set(kernel, locks)
    const databases = new Databases(kernel, manager, locks)
    locks.released = (identity) => { databases.released(identity) }
    ofKernel.set(kernel, databases)
  }
  return locks
}

/** The locks the family holds, where it has taken one. */
export const heldLocks = (kernel: Kernel): ReturnType<Locks['held']> => families.get(kernel)?.held() ?? []

/** Folders have no object of their own that two opens share, so one is kept for each path. */
const folders = new WeakMap<Kernel, Map<string, object>>()

function targetOf (kernel: Kernel, file: OpenFile): Target {
  if (file instanceof RegularFile) return { identity: file.node, path: file.node.key }
  if (file instanceof MemoryFile) return { identity: file.node, path: undefined }
  if (!(file instanceof DirectoryFile)) return { identity: file, path: undefined }
  const { path } = file
  // A folder that has been removed is itself alone.
  if (path === undefined) return { identity: file, path: undefined }
  let kept = folders.get(kernel)
  if (kept === undefined) folders.set(kernel, kept = new Map())
  let identity = kept.get(path)
  if (identity === undefined) kept.set(path, identity = {})
  const place = placeOf(path)
  return { identity, path: place.kind === 'files' ? place.key : undefined }
}

const watched = new WeakSet<OpenFile>()

/** Has the locks an open file description owns go with its last descriptor. */
function releaseWithFile (kernel: Kernel, file: OpenFile): void {
  if (watched.has(file)) return
  watched.add(file)
  const target = targetOf(kernel, file)
  onReleased(file, () => { locksOf(kernel).release(target.identity, file) })
}

const releases = new WeakMap<Kernel, Closing>()

/** Has the calling process's record locks on a file go when it closes any descriptor of that file. */
function releaseWithDescriptors (call: Call): void {
  const { kernel, process, fds } = call
  let release = releases.get(kernel)
  if (release === undefined) releases.set(kernel, release = (process, file) => { locksOf(kernel).release(targetOf(kernel, file).identity, process) })
  onClosing(process, fds, release)
}

/** A file that several programs map each in a memory of its own: their stores meet where they take turns by a lock. */
async function storedShared (file: OpenFile): Promise<void> {
  const { node } = file as { node?: Mappable }
  if ((node?.copies?.length ?? 0) > 1) await storesOf(node)
}

interface Flock {
  readonly type: number
  readonly whence: number
  readonly start: bigint
  readonly length: bigint
  readonly pid: number
}

function viewOf (call: Call, at: number): DataView {
  const bytes = call.memory.bytes(at, FLOCK_BYTES)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function readFlock (call: Call, at: number): Flock {
  const view = viewOf(call, at)
  return { type: view.getInt16(0, true), whence: view.getInt16(2, true), start: view.getBigInt64(8, true), length: view.getBigInt64(16, true), pid: view.getInt32(24, true) }
}

/** The bytes a `struct flock` names, `end` past the last one. */
async function rangeOf (file: OpenFile, asked: Flock): Promise<{ start: bigint, end: bigint }> {
  let base: bigint
  if (asked.whence === SEEK.SET) base = 0n
  else if (asked.whence === SEEK.CUR) base = BigInt(file instanceof Positioned ? file.tell() : 0)
  else if (asked.whence === SEEK.END) base = BigInt(file instanceof Positioned ? await file.size() : 0)
  else refuse(E.INVAL)
  let start = base + asked.start
  if (start > LAST_OFFSET) refuse(E.OVERFLOW)
  let end = TO_THE_END
  if (asked.length > 0n) {
    end = start + asked.length
    if (end > TO_THE_END) refuse(E.OVERFLOW)
  } else if (asked.length < 0n) {
    end = start
    start += asked.length
  }
  if (start < 0n) refuse(E.INVAL)
  return { start, end }
}

const F_DUPFD_QUERY = 1027
const F_ADD_SEALS = 1033
const F_GET_SEALS = 1034
const ALL_SEALS = 31

/** `fcntl`'s commands that are not about locks, which arrive with a number as their third argument. */
function fileControl (call: Call, file: OpenFile, command: number, argument: number): number {
  if (command === F_DUPFD_QUERY) return call.fds.need(argument).file === file ? 1 : 0
  if (!(file instanceof MemoryFile) || file.seals === undefined) refuse(E.INVAL)
  if (command === F_GET_SEALS) return file.seals
  if ((argument & ~ALL_SEALS) !== 0) refuse(E.INVAL)
  file.addSeals(argument)
  return 0
}

export async function fcntl (call: Call, fd: number, command: number, at: number): Promise<number> {
  const descriptor: Descriptor = call.fds.need(fd)
  if (command === F_DUPFD_QUERY || command === F_ADD_SEALS || command === F_GET_SEALS) return fileControl(call, descriptor.file, command, at)
  const asked = COMMANDS[command]
  if (asked === undefined) refuse(E.INVAL)
  const { file } = descriptor
  const flock = readFlock(call, at)
  const type = flock.type as LockType
  if (type !== Lock.READ && type !== Lock.WRITE && (type !== Lock.NONE || asked.what === 'get')) refuse(E.INVAL)
  if (asked.ofd && flock.pid !== 0) refuse(E.INVAL)
  // A lock of a kind needs the descriptor to do that kind of thing.
  if (asked.what !== 'get' && type !== Lock.NONE && file instanceof Positioned && !(type === Lock.READ ? file.readable : file.writable)) refuse(E.BADF)
  const { start, end } = await rangeOf(file, flock)
  const open = (): boolean => call.fds.get(fd)?.file === file
  if (!open()) refuse(E.BADF)
  const owner: Owner = asked.ofd ? file : call.process
  const wanted: LockRequest = { owner, type, start, end }
  const locks = locksOf(call.kernel)
  const target = targetOf(call.kernel, file)
  if (asked.ofd) releaseWithFile(call.kernel, file)
  else releaseWithDescriptors(call)
  // What another program stored in memory it mapped of the file is there for whoever has the lock next.
  if (asked.what !== 'get') await storedShared(file)
  const beside = ofKernel.get(call.kernel)?.beside(file, wanted)
  if (asked.what !== 'get') {
    await locks.setRange(call, target, wanted, asked.what === 'wait', open, beside)
    return 0
  }
  const found = await locks.blocking(target, wanted, beside)
  const view = viewOf(call, at)
  if (found === undefined) {
    view.setInt16(0, Lock.NONE, true)
    return 0
  }
  view.setInt16(0, found.type, true)
  view.setInt16(2, SEEK.SET, true)
  view.setBigInt64(8, found.start, true)
  view.setBigInt64(16, found.end === TO_THE_END ? 0n : found.end - found.start, true)
  view.setInt32(24, found.owner !== undefined && 'pid' in found.owner ? found.owner.pid : -1, true)
  return 0
}

async function flock (call: Call, fd: number, operation: number): Promise<number> {
  const { file } = call.fds.need(fd)
  const kind = operation & ~LOCK_NB
  const type = kind === LOCK_SH ? Lock.READ : kind === LOCK_EX ? Lock.WRITE : kind === LOCK_UN ? Lock.NONE : refuse(E.INVAL)
  releaseWithFile(call.kernel, file)
  await storedShared(file)
  await locksOf(call.kernel).flock(call, targetOf(call.kernel, file), file, type, (operation & LOCK_NB) === 0, () => call.fds.get(fd)?.file === file)
  return 0
}

export const linuxLocks: LinuxCalls = {
  32: async (call, fd, operation) => await flock(call, Number(fd), Number(operation))
}
