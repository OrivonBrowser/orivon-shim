// POSIX message queues (180 to 185) and the private call a thread notification waits in. `struct mq_attr` is eight longs
// (flags 0, maxmsg 4, msgsize 8, curmsgs 12) and `struct sigevent` begins with the value (0), the signal (4) and the
// kind (8). The open flags are the C library's (`fcntl.h`).

import { untilRealtime } from '../clock.js'
import { onClosing, type Closing } from '../closing.js'
import { E, refuse } from '../errno.js'
import { NOTIFY_SIGNAL, NOTIFY_THREAD, PRIORITY_MOST, type PosixQueue, type Queued } from '../ipc-objects/posix-queues.js'
import { READ, WRITE } from '../ipc-objects/permissions.js'
import { QueueFile } from '../ipc-objects/queue-file.js'
import { ipcState } from '../ipc-objects/state.js'
import type { Call } from '../types.js'
import { vfsFor } from '../vfs/index.js'
import { NONBLOCK } from '../waiting/open-file.js'
import { int, pathAt, pointer } from './linux-files.js'
import type { LinuxCalls } from './linux.js'

const O_CREAT = 0x1000
const O_EXCL = 0x4000
const O_RDONLY = 0x04000000
const O_WRONLY = 0x10000000
const ATTR_SIZE = 32
/** `si_code` of a message queue's signal. */
const SI_MESGQ = -3
export const MQ_WAIT = 0x4f28

function fileAt (call: Call, fd: bigint): QueueFile {
  const { file } = call.fds.need(int(fd))
  if (!(file instanceof QueueFile)) refuse(E.BADF)
  return file as QueueFile
}

function writeAttributes (call: Call, at: number, file: QueueFile): void {
  call.memory.bytes(at, ATTR_SIZE).fill(0)
  const words = [file.flags & NONBLOCK, file.queue.maxmsg, file.queue.msgsize, file.queue.messages.length]
  words.forEach((word, index) => { call.memory.u32(at + index * 4, word) })
}

/** An absolute `CLOCK_REALTIME` deadline, refused before anything is done if it is not a time. */
export function deadline (call: Call, at: number): (() => number) | undefined {
  if (at === 0) return undefined
  const seconds = BigInt.asIntN(64, call.memory.readU64(at))
  const nanoseconds = call.memory.readU32(at + 8) | 0
  if (seconds < 0n || nanoseconds < 0 || nanoseconds >= 1_000_000_000) refuse(E.INVAL)
  return untilRealtime(seconds * 1_000_000_000n + BigInt(nanoseconds), call.process.clockOffsets)
}

/** A message came to an empty queue nobody was receiving from: whoever asked is told, once. */
function tell (call: Call, queue: PosixQueue): void {
  const { notification } = queue
  if (notification === undefined) return
  queue.notification = undefined
  notification.end('fired')
  if (notification.how !== NOTIFY_SIGNAL || notification.signal === 0) return
  const { pid, credentials } = call.process
  call.kernel.sendSignal(notification.process, notification.signal, undefined,
    { signal: notification.signal, code: SI_MESGQ, pid, uid: credentials.uid, value: notification.value })
}

const forget: Closing = (process, file) => {
  if (file instanceof QueueFile && file.notified.has(process)) file.queue.forget(process)
}

/** Whether the `struct sigevent` at `at` names a way to tell that there is; no structure takes a registration back. */
function asks (call: Call, at: number): boolean {
  if (at === 0) return true
  const signal = call.memory.readU32(at + 4) | 0
  const how = call.memory.readU32(at + 8) | 0
  return how >= NOTIFY_SIGNAL && how <= NOTIFY_THREAD && (how !== NOTIFY_SIGNAL || (signal >= 0 && signal <= 64))
}

function register (call: Call, file: QueueFile, at: number): number {
  const { queue } = file
  if (at === 0) {
    queue.forget(call.process)
    return 0
  }
  const value = call.memory.readU32(at)
  const signal = call.memory.readU32(at + 4) | 0
  const how = call.memory.readU32(at + 8) | 0
  if (queue.notification !== undefined) return -E.BUSY
  const made = ipcState(call.kernel).posix.notification(call.process, how, signal, value)
  queue.notification = made
  const { process, fds } = call
  if (!file.notified.has(process)) {
    file.notified.add(process)
    process.cleanups.add(() => { file.notified.delete(process); queue.forget(process) })
  }
  // Closing any descriptor of the queue takes the registration back, not only the last one.
  onClosing(process, fds, forget)
  return how === NOTIFY_THREAD ? made.ticket : 0
}

export const linuxMqueue: LinuxCalls = {
  180: (call, nameAt, flagsArg, mode, attrArg) => {
    const flags = int(flagsArg)
    const reads = (flags & O_RDONLY) !== 0
    const writes = (flags & O_WRONLY) !== 0
    const create = (flags & O_CREAT) !== 0
    const at = pointer(attrArg)
    const attributes = create && at !== 0 ? { maxmsg: call.memory.readU32(at + 4) | 0, msgsize: call.memory.readU32(at + 8) | 0 } : undefined
    const access = (reads ? READ : 0) | (writes ? WRITE : 0)
    const { posix } = ipcState(call.kernel)
    vfsFor(call.kernel).queues ??= posix
    const queue = posix.open(call.process, pathAt(call, nameAt), create, (flags & O_EXCL) !== 0, int(mode), attributes, access)
    return call.fds.add(new QueueFile(queue, reads, writes, flags & NONBLOCK), { closeOnExec: true })
  },
  181: (call, nameAt) => {
    ipcState(call.kernel).posix.unlink(call.process, pathAt(call, nameAt))
    return 0
  },
  182: async (call, fd, textArg, lengthArg, priorityArg, timeArg) => {
    const priority = pointer(priorityArg)
    if (priority >= PRIORITY_MOST) return -E.INVAL
    const until = deadline(call, pointer(timeArg))
    const file = fileAt(call, fd)
    if (!file.writes) return -E.BADF
    const { queue } = file
    const length = pointer(lengthArg)
    if (length > queue.msgsize) return -E.MSGSIZE
    const data = call.memory.bytes(pointer(textArg), length).slice()
    let woke = false
    const sent = await call.wait([queue], () => {
      if (queue.messages.length >= queue.maxmsg) {
        if ((file.flags & NONBLOCK) !== 0) refuse(E.AGAIN)
        return undefined
      }
      const wasEmpty = queue.messages.length === 0
      queue.put({ priority, data })
      woke = wasEmpty && queue.receivers === 0
      queue.changed()
      return true
    }, until === undefined ? {} : { until })
    // After the wait: a signal the sender sends itself would otherwise end its own call with EINTR.
    if (woke) tell(call, queue)
    return sent === undefined ? -E.TIMEDOUT : 0
  },
  183: async (call, fd, textArg, lengthArg, priorityArg, timeArg) => {
    const until = deadline(call, pointer(timeArg))
    const file = fileAt(call, fd)
    if (!file.reads) return -E.BADF
    const { queue } = file
    if (pointer(lengthArg) < queue.msgsize) return -E.MSGSIZE
    const at = pointer(textArg)
    let waiting = false
    let message: Queued | undefined
    try {
      message = await call.wait([queue], (): Queued | undefined => {
        if (queue.messages.length === 0) {
          if ((file.flags & NONBLOCK) !== 0) refuse(E.AGAIN)
          if (!waiting) { waiting = true; queue.receivers++ }
          return undefined
        }
        call.memory.bytes(at, (queue.messages[0] as Queued).data.length)
        const next = queue.take()
        queue.changed()
        return next
      }, until === undefined ? {} : { until })
    } finally {
      if (waiting) queue.receivers--
    }
    if (message === undefined) return -E.TIMEDOUT
    call.memory.bytes(at, message.data.length).set(message.data)
    if (pointer(priorityArg) !== 0) call.memory.u32(pointer(priorityArg), message.priority)
    return message.data.length
  },
  // Linux reads what it is asked before it looks at the descriptor.
  184: (call, fd, event) => asks(call, pointer(event)) ? register(call, fileAt(call, fd), pointer(event)) : -E.INVAL,
  185: (call, fd, newArg, oldArg) => {
    const file = fileAt(call, fd)
    const wanted = pointer(newArg) === 0 ? undefined : call.memory.readU32(pointer(newArg))
    if (wanted !== undefined && (wanted & ~NONBLOCK) !== 0) return -E.INVAL
    if (pointer(oldArg) !== 0) writeAttributes(call, pointer(oldArg), file)
    if (wanted !== undefined) file.flags = (file.flags & ~NONBLOCK) | wanted
    return 0
  },
  [MQ_WAIT]: async (call, ticketArg) => {
    const { tickets } = ipcState(call.kernel).posix
    const ticket = int(ticketArg)
    const notification = tickets.get(ticket)
    if (notification === undefined || notification.process !== call.process) return -E.INVAL
    const outcome = await call.wait([notification], () => notification.outcome)
    tickets.delete(ticket)
    return outcome === 'fired' ? 1 : 0
  }
}
