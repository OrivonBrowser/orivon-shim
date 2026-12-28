// The inotify calls, by their asm-generic numbers (26 to 28). The flags of `inotify_init1` are the C library's
// `O_NONBLOCK` and `O_CLOEXEC`.

import { onReleased } from '../descriptors.js'
import { hearOutside } from '../events/outside.js'
import { watchPicked } from '../events/picked.js'
import { Inotify, type Watch } from '../events/inotify.js'
import { EVENTS, IN } from '../events/masks.js'
import { E, refuse } from '../errno.js'
import { LIMITS } from '../limits.js'
import type { Call, Kernel } from '../types.js'
import { Filetypes } from '../vfs/filestat.js'
import { vfsFor } from '../vfs/index.js'
import { eventPath } from '../vfs/places.js'
import { int, pathAt, pointer } from './linux-files.js'
import type { LinuxCalls } from './linux.js'

export const IN_NONBLOCK = 4
export const IN_CLOEXEC = 0x40000000

const instances = new WeakMap<Kernel, Set<Inotify>>()

function watchesOf (kernel: Kernel): number {
  return [...instances.get(kernel) ?? []].reduce((sum, instance) => sum + instance.watches.size, 0)
}

function init (call: Call, flags: number): number {
  if ((flags & ~(IN_NONBLOCK | IN_CLOEXEC)) !== 0) refuse(E.INVAL)
  const all = instances.get(call.kernel) ?? new Set<Inotify>()
  instances.set(call.kernel, all)
  if (all.size >= LIMITS.inotifyInstances) refuse(E.MFILE)
  const instance = new Inotify((flags & IN_NONBLOCK) !== 0)
  const fd = call.fds.add(instance, { closeOnExec: (flags & IN_CLOEXEC) !== 0 })
  all.add(instance)
  onReleased(instance, () => { all.delete(instance) })
  return fd
}

function instanceAt (call: Call, fd: number): Inotify {
  const { file } = call.fds.need(fd)
  if (!(file instanceof Inotify)) refuse(E.INVAL)
  return file as Inotify
}

async function addWatch (call: Call, fd: number, pathPtr: bigint, mask: number): Promise<number> {
  if ((mask & EVENTS) === 0) refuse(E.INVAL)
  if ((mask & IN.MASK_ADD) !== 0 && (mask & IN.MASK_CREATE) !== 0) refuse(E.INVAL)
  const instance = instanceAt(call, fd)
  if (pointer(pathPtr) === 0) refuse(E.FAULT)
  const path = pathAt(call, pathPtr)
  if (path === '') refuse(E.NOENT)
  const vfs = vfsFor(call.kernel)
  const follow = (mask & IN.DONT_FOLLOW) === 0
  const stat = await vfs.stat(call.process.cwd, path, follow, call)
  const isDirectory = stat.filetype === Filetypes.DIRECTORY
  if ((mask & IN.ONLYDIR) !== 0 && !isDirectory) refuse(E.NOTDIR)
  const { place, path: resolved } = await vfs.resolve(call.process.cwd, path, follow, call)
  // A device or a made-up file never changes, but Linux watches it without complaint.
  const name = eventPath(place) ?? `v${resolved}`
  if (call.fds.get(fd)?.file !== instance) refuse(E.BADF)
  hearOutside(call.kernel)
  const before = watchesOf(call.kernel)
  const made = vfs.events.watch(instance, name, isDirectory, mask)
  if (made === 'exists') return -E.EXIST
  if (made.added && before >= LIMITS.watches) {
    instance.watches.get(made.wd)?.detach()
    instance.watches.delete(made.wd)
    refuse(E.NOSPC)
  }
  if (made.added) await watchPicked(call.kernel, place, instance.watches.get(made.wd) as Watch)
  return made.wd
}

export const linuxInotify: LinuxCalls = {
  26: (call, flags) => init(call, int(flags)),
  27: async (call, fd, path, mask) => await addWatch(call, int(fd), path, Number(BigInt.asUintN(32, mask))),
  28: (call, fd, wd) => {
    const instance = instanceAt(call, int(fd))
    const watch = instance.watches.get(int(wd))
    if (watch === undefined) return -E.INVAL
    instance.drop(watch)
    return 0
  }
}
