// Pipes, joined sockets and event counters: open files that live in the kernel.

import { budgetOf } from '../budget.js'
import { addBoth } from '../descriptors.js'
import { E, fail } from '../errno.js'
import { credentialsOf } from '../sockets/ancillary.js'
import type { Call, CallFamily, OpenFile } from '../types.js'
import { EventCounter } from '../waiting/event-counter.js'
import { createPipe } from '../waiting/pipe.js'
import { createSocketPair } from '../sockets/unix.js'

const STREAM = 1
const DGRAM = 2
const SEQPACKET = 4
const TCP = 6
const UDP = 17

/** Opens both at once, or neither: a full table leaves nothing behind. */
async function openBoth (call: Call, files: readonly [OpenFile, OpenFile], firstPtr: number, secondPtr: number): Promise<number> {
  call.memory.bytes(firstPtr, 4)
  call.memory.bytes(secondPtr, 4)
  const [first, second] = await addBoth(call.fds, files)
  call.memory.u32(firstPtr, first)
  call.memory.u32(secondPtr, second)
  return E.SUCCESS
}

export const pipesCalls: CallFamily = {
  fd_pipe: async (call, readPtr: number, writePtr: number) => await openBoth(call, createPipe(budgetOf(call.kernel)), readPtr, writePtr),
  // Any family: the pair never leaves the kernel.
  sock_pair: async (call, _family: number, type: number, protocol: number, firstPtr: number, secondPtr: number) => {
    if ((protocol === TCP && type !== STREAM) || (protocol === UDP && type !== DGRAM)) throw fail(E.NOTSUP)
    const kind = type === DGRAM ? 'dgram' : type === SEQPACKET ? 'seqpacket' : 'stream'
    return await openBoth(call, createSocketPair(kind, budgetOf(call.kernel), credentialsOf(call.process)), firstPtr, secondPtr)
  },
  fd_event: (call, initial: bigint, flags: number, resultPtr: number) => {
    call.memory.bytes(resultPtr, 4)
    call.memory.u32(resultPtr, call.fds.add(new EventCounter(BigInt.asUintN(64, initial), flags)))
    return E.SUCCESS
  }
}
