// `ioctl`, number 29: first what the open file itself answers (`OpenFile.ioctl`), then what every file has, by the
// asm-generic requests. Anything else is ENOTTY.

import { E } from '../errno.js'
import { FDFLAG_NONBLOCK } from '../stream.js'
import type { Call, Descriptor, OpenFile } from '../types.js'
import { asyncChanged, O_ASYNC } from '../events/sigio.js'
import { Positioned } from '../vfs/positioned.js'
import { getOwner, ownerOf, present, setOwner } from './linux-fcntl.js'
import type { LinuxCalls } from './linux.js'

const FIONREAD = 0x541b
const FIONBIO = 0x5421
const FIONCLEX = 0x5450
const FIOCLEX = 0x5451
const FIOASYNC = 0x5452
/** `FIOSETOWN` and `SIOCSPGRP`, then the two that read: who hears SIGIO, a group as a negative number. */
const SET_OWNER: ReadonlySet<number> = new Set([0x8901, 0x8902])
const GET_OWNER: ReadonlySet<number> = new Set([0x8903, 0x8904])
const OWNERLESS: ReadonlySet<OpenFile['kind']> = new Set(['file', 'directory', 'pipe', 'device'])
/** A file's extents, which no file here can tell. */
const FS_IOC_FIEMAP = 0xc020660b

/** The kinds that say how many bytes wait. */
const COUNTED: ReadonlySet<OpenFile['kind']> = new Set(['stream', 'pipe', 'socket', 'terminal'])

const flag = (call: Call, argument: number): boolean => call.memory.readU32(argument) !== 0

async function waiting (call: Call, file: OpenFile, argument: number): Promise<number> {
  let count: number
  if (file instanceof Positioned && file.kind === 'file') count = await file.unread()
  else if (COUNTED.has(file.kind)) count = file.readiness().available
  else return -E.NOTTY
  call.memory.u32(argument, Math.min(count, 0x7fffffff))
  return 0
}

async function everyFile (call: Call, descriptor: Descriptor, request: number, argument: number, fd: number): Promise<number> {
  const { file } = descriptor
  // The four are a socket's own requests: Linux knows none of them on a file, a pipe or a device.
  if ((SET_OWNER.has(request) || GET_OWNER.has(request)) && OWNERLESS.has(file.kind)) return -E.NOTTY
  if (SET_OWNER.has(request)) {
    const { type, id } = ownerOf(call.memory.readU32(argument) | 0)
    present(call.kernel, type, id)
    setOwner(file, type, id)
    return 0
  }
  if (GET_OWNER.has(request)) {
    call.memory.u32(argument, getOwner(file))
    return 0
  }
  switch (request) {
    case FIONREAD: return await waiting(call, file, argument)
    case FIONBIO:
      file.flags = flag(call, argument) ? file.flags | FDFLAG_NONBLOCK : file.flags & ~FDFLAG_NONBLOCK
      return 0
    case FIOCLEX: descriptor.closeOnExec = true; return 0
    case FIONCLEX: descriptor.closeOnExec = false; return 0
    case FIOASYNC:
      file.flags = flag(call, argument) ? file.flags | O_ASYNC : file.flags & ~O_ASYNC
      asyncChanged(call.kernel, file, fd)
      return 0
    case FS_IOC_FIEMAP: return file instanceof Positioned ? -E.NOTSUP : -E.NOTTY
    default: return -E.NOTTY
  }
}

export const linuxIoctl: LinuxCalls = {
  29: async (call, fd, request, argument) => {
    const descriptor = call.fds.need(Number(BigInt.asIntN(32, fd)))
    const asked = Number(BigInt.asUintN(32, request))
    const at = Number(BigInt.asUintN(32, argument))
    if (descriptor.file.pathOnly === true) return -E.BADF
    return await descriptor.file.ioctl?.(call, asked, at) ?? await everyFile(call, descriptor, asked, at, Number(BigInt.asIntN(32, fd)))
  }
}
