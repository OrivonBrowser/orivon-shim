// Waiting on many things at once: poll and epoll.

import { unsigned } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import type { Call, CallFamily, OpenFile } from '../types.js'
import { type Ahead, aheadMessage, MOST_AHEAD } from '../../shared-reads.js'
import { Epoll, EPOLL, type EpollData, type EpollReport } from '../waiting/epoll.js'
import { poll } from '../waiting/poll.js'

const EVENT_SIZE = 32
/** Wasmer reads 0 and 1 as add (0 is an older encoding), then Linux's delete and modify. */
const DELETE = 2
const MODIFY = 3
const FOREVER = 0xffffffffffffffffn
/** Provisional: the most events one wait answers. */
const MOST_EVENTS = 4096

function epollOf (call: Call, fd: number): Epoll {
  const { file } = call.fds.need(fd)
  if (!(file instanceof Epoll)) throw fail(E.INVAL)
  return file
}

/** Whether any process of the family still has the file open, looking first where it was added. */
function holder (call: Call, fd: number, file: OpenFile): () => boolean {
  const { kernel, process } = call
  return () => {
    if (process.status === undefined && process.fds.get(fd)?.file === file) return true
    for (const other of kernel.processes.values()) {
      for (const [, descriptor] of other.fds.entries()) if (descriptor.file === file) return true
    }
    return false
  }
}

function readEvent (call: Call, ptr: number): { events: number, data: EpollData } {
  if (unsigned(ptr) === 0) throw fail(E.INVAL)
  const { memory } = call
  const at = unsigned(ptr)
  memory.bytes(at, EVENT_SIZE)
  return {
    events: memory.readU32(at),
    data: { ptr: memory.readU32(at + 8), fd: memory.readU32(at + 12), data1: memory.readU32(at + 16), data2: memory.readU64(at + 24) }
  }
}

/** Sends what there is to read of the files an epoll names with its answer, where a program reads next. Not to a vfork child, whose descriptors are not its thread's. */
function offerInput (call: Call, reports: readonly EpollReport[]): void {
  const { reads } = call.fds
  if (reads === undefined || call.thread.borrowed !== undefined) return
  const ahead: Ahead[] = []
  let room = MOST_AHEAD
  for (const { events, file } of reports) {
    // An end or an error is the kernel's to tell.
    const offered = events === EPOLL.IN || events === (EPOLL.IN | EPOLL.OUT) ? file.ahead?.(reads, room) : undefined
    if (offered === undefined) continue
    ahead.push(offered)
    room -= offered.data.length
  }
  if (ahead.length > 0) call.thread.channel.carry(aheadMessage(ahead))
}

export const waitingCalls: CallFamily = {
  poll_oneoff: async (call, inPtr: number, outPtr: number, count: number, countPtr: number) => {
    await poll(call, inPtr, outPtr, count, countPtr)
    return E.SUCCESS
  },
  epoll_create: (call, resultPtr: number) => {
    call.memory.bytes(resultPtr, 4)
    call.memory.u32(resultPtr, call.fds.add(new Epoll()))
    return E.SUCCESS
  },
  epoll_ctl: (call, epfd: number, op: number, fd: number, eventPtr: number) => {
    const epoll = epollOf(call, epfd)
    const { file } = call.fds.need(fd)
    // Said before anything about what is watched, as Linux does.
    if (file === epoll) throw fail(E.INVAL)
    if (op === DELETE) {
      epoll.remove(fd, file)
      return E.SUCCESS
    }
    if (op !== 0 && op !== 1 && op !== MODIFY) throw fail(E.INVAL)
    const { events, data } = readEvent(call, eventPtr)
    // Wasmer answers with the watched descriptor, whatever the program wrote there.
    const answered = { ...data, fd: unsigned(fd) }
    if (op === MODIFY) epoll.modify(fd, file, events, answered)
    else epoll.add(fd, file, events, answered, holder(call, fd, file))
    return E.SUCCESS
  },
  epoll_wait: async (call, epfd: number, eventsPtr: number, most: number, timeout: bigint, countPtr: number) => {
    const epoll = epollOf(call, epfd)
    if (most <= 0) throw fail(E.INVAL)
    const room = Math.min(most, MOST_EVENTS)
    call.memory.bytes(eventsPtr, room * EVENT_SIZE)
    call.memory.bytes(countPtr, 4)
    const ns = BigInt.asUintN(64, timeout)
    const reports = await call.wait([epoll], () => {
      const found = epoll.take(room)
      return found.length > 0 ? found : undefined
    }, { describe: () => epoll.describe(), ...(ns === 0n ? { once: true } : ns === FOREVER ? {} : { until: performance.now() + Number(ns) / 1e6 }) }) ?? []
    reports.forEach(({ events, data }, index) => {
      const at = unsigned(eventsPtr) + index * EVENT_SIZE
      call.memory.bytes(at, EVENT_SIZE).fill(0)
      call.memory.u32(at, events)
      call.memory.u32(at + 8, data.ptr)
      call.memory.u32(at + 12, data.fd)
      call.memory.u32(at + 16, data.data1)
      call.memory.u64(at + 24, data.data2)
    })
    call.memory.u32(countPtr, reports.length)
    offerInput(call, reports)
    return E.SUCCESS
  }
}
