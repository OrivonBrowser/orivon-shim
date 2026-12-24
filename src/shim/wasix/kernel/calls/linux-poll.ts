// `ppoll` (73). `struct pollfd` is fd, events and revents at 0, 4 and 6 of 8 bytes, with the C library's bits
// (`poll.h`); the timeout is a relative `struct timespec`, none for no end. The C library swaps the signal mask itself.

import { E, refuse } from '../errno.js'
import { bitsOf, EPOLL } from '../waiting/epoll.js'
import type { Call, OpenFile } from '../types.js'
import { pointer } from './linux-files.js'
import type { LinuxCalls } from './linux.js'

const SIZE = 8
const BITS = [
  [0x1, EPOLL.IN], [0x2, EPOLL.OUT], [0x4, EPOLL.PRI], [0x8, EPOLL.RDHUP], [0x1000, EPOLL.ERR], [0x2000, EPOLL.HUP]
] as const
const INVALID = 0x4000
/** Provisional: as `poll_oneoff`'s most. */
const MOST = 1 << 16

interface Entry { readonly fd: number, readonly events: number, readonly file: OpenFile | undefined }

const hex = (value: number): string => `0x${value.toString(16)}`
const toEpoll = (events: number): number => BITS.reduce((all, [poll, epoll]) => (events & poll) !== 0 ? all | epoll : all, 0)
const toPoll = (events: number): number => BITS.reduce((all, [poll, epoll]) => (events & epoll) !== 0 ? all | poll : all, 0)

function read (call: Call, ptr: number, count: number): Entry[] {
  return Array.from({ length: count }, (_, index) => {
    const at = ptr + index * SIZE
    const fd = call.memory.readU32(at) | 0
    return { fd, events: call.memory.readU16(at + 4), file: fd < 0 ? undefined : call.fds.get(fd)?.file }
  })
}

function reported ({ fd, events, file }: Entry): number {
  if (fd < 0) return 0
  if (file === undefined) return INVALID
  return toPoll(bitsOf({ events: toEpoll(events), file }, file.readiness()))
}

function deadline (call: Call, ptr: number): number | undefined {
  if (ptr === 0) return undefined
  const seconds = BigInt.asIntN(64, call.memory.readU64(ptr))
  const nanoseconds = call.memory.readU32(ptr + 8) | 0
  if (seconds < 0n || nanoseconds < 0 || nanoseconds >= 1_000_000_000) refuse(E.INVAL)
  return performance.now() + Number(seconds) * 1000 + nanoseconds / 1e6
}

export const linuxPoll: LinuxCalls = {
  73: async (call, fdsPtr, countArg, timePtr) => {
    const count = Number(BigInt.asUintN(32, countArg))
    if (count > MOST) return -E.INVAL
    const at = pointer(fdsPtr)
    call.memory.bytes(at, count * SIZE)
    const entries = read(call, at, count)
    const until = deadline(call, pointer(timePtr))
    const look = (): number[] | undefined => {
      const events = entries.map(reported)
      return events.some((found) => found !== 0) ? events : undefined
    }
    const sources = new Set(entries.flatMap(({ file }) => file ?? []))
    const describe = (): string[] => entries.map((entry) => `fd ${entry.fd} for ${hex(entry.events)}${reported(entry) === 0 ? '' : `: COULD GO ON, it has ${hex(reported(entry))}`}`)
    const found = await call.wait(sources, look, until === undefined ? { describe } : { until, describe }) ?? look() ?? entries.map(() => 0)
    found.forEach((events, index) => { call.memory.u16(at + index * SIZE + 6, events) })
    return found.filter((events) => events !== 0).length
  }
}
