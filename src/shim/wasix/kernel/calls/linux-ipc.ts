// System V semaphores and message queues (186 to 193). The structures are the C library's: `struct ipc_perm` is nine
// 32-bit words (key 0, uid 4, gid 8, cuid 12, cgid 16, mode 20, seq 24), and `semid_ds` and `msqid_ds` follow it with
// 64-bit times from 40.

import { E, refuse } from '../errno.js'
import { MESSAGE_MOST, MessageQueue, MSG_COPY, MSG_EXCEPT, MSG_NOERROR, QUEUE_BYTES, QUEUES_MOST, type Message } from '../ipc-objects/messages.js'
import { need, needOwner, READ, WRITE } from '../ipc-objects/permissions.js'
import { IPC_NOWAIT, OPS_MOST, PER_SET_MOST, SEMAPHORES_MOST, SemaphoreSet, SETS_MOST, VALUE_MOST, type Operation } from '../ipc-objects/semaphores.js'
import { ipcState } from '../ipc-objects/state.js'
import { now, type IpcObject, type IpcTable } from '../ipc-objects/table.js'
import type { Call } from '../types.js'
import { int, pointer } from './linux-files.js'
import type { LinuxCalls } from './linux.js'

const IPC_RMID = 0
const IPC_SET = 1
const IPC_STAT = 2
const IPC_INFO = 3
/** What musl adds to every command for the 64-bit structures. */
const IPC_64 = 0x100
const GETPID = 11
const GETVAL = 12
const GETALL = 13
const GETNCNT = 14
const GETZCNT = 15
const SETVAL = 16
const SETALL = 17
const SEM_STAT = 18
const SEM_INFO = 19
const SEM_STAT_ANY = 20
const MSG_STAT = 11
const MSG_INFO = 12
const MSG_STAT_ANY = 13
const PERM_SIZE = 36
const SEMID_SIZE = 72
const MSQID_SIZE = 96

function writePerm (call: Call, at: number, object: IpcObject): void {
  const { uid, gid, cuid, cgid, mode } = object.perm
  const words = [object.key, uid, gid, cuid, cgid, mode, Math.floor(object.id / 32768), 0, 0]
  words.forEach((word, index) => { call.memory.u32(at + index * 4, word >>> 0) })
}

/** `IPC_SET` takes the owner and the mode, from the same places `IPC_STAT` puts them. */
function setPerm (call: Call, at: number, object: IpcObject): void {
  object.perm.uid = call.memory.readU32(at + 4)
  object.perm.gid = call.memory.readU32(at + 8)
  object.perm.mode = call.memory.readU32(at + 20) & 0o777
  object.ctime = now()
  object.changed()
}

function clear (call: Call, at: number, size: number): void {
  call.memory.bytes(at, size).fill(0)
}

function writeSemaphoreSet (call: Call, at: number, set: SemaphoreSet): void {
  clear(call, at, SEMID_SIZE)
  writePerm(call, at, set)
  call.memory.u64(at + PERM_SIZE + 4, BigInt(set.otime))
  call.memory.u64(at + 48, BigInt(set.ctime))
  call.memory.u16(at + 56, set.count)
}

function writeQueue (call: Call, at: number, queue: MessageQueue): void {
  clear(call, at, MSQID_SIZE)
  writePerm(call, at, queue)
  call.memory.u64(at + 40, BigInt(queue.stime))
  call.memory.u64(at + 48, BigInt(queue.rtime))
  call.memory.u64(at + 56, BigInt(queue.ctime))
  call.memory.u32(at + 64, queue.bytes)
  call.memory.u32(at + 68, queue.messages.length)
  call.memory.u32(at + 72, queue.limit)
  call.memory.u32(at + 76, queue.lastSender)
  call.memory.u32(at + 80, queue.lastReceiver)
}

/** `IPC_STAT`, `SEM_STAT` and `SEM_STAT_ANY` and their message twins: the last two name the object by its slot. */
function stat<T extends IpcObject> (call: Call, table: IpcTable<T>, id: number, bySlot: boolean, any: boolean, at: number, write: (call: Call, at: number, object: T) => void): number {
  const object = bySlot ? table.at(id) : table.find(id)
  if (!any) need(call.process, object.perm, READ)
  if (at === 0) refuse(E.FAULT)
  write(call, at, object)
  return bySlot ? object.id : 0
}

/** `struct seminfo`, ten ints: Linux's defaults, with what is in use where `SEM_INFO` asks. */
function semaphoreInfo (call: Call, at: number, table: IpcTable<SemaphoreSet>, used: boolean): number {
  const sets = table.all()
  const words = [1024000000, SETS_MOST, SEMAPHORES_MOST, 1024000000, PER_SET_MOST, OPS_MOST, OPS_MOST,
    used ? sets.length : 20, VALUE_MOST, used ? sets.reduce((all, set) => all + set.count, 0) : VALUE_MOST]
  words.forEach((word, index) => { call.memory.u32(at + index * 4, word) })
  return table.highest()
}

/** `struct msginfo`: seven ints and a short. */
function queueInfo (call: Call, at: number, table: IpcTable<MessageQueue>, used: boolean): number {
  const queues = table.all()
  const words = used
    ? [queues.length, queues.reduce((all, queue) => all + queue.messages.length, 0), MESSAGE_MOST, QUEUE_BYTES, QUEUES_MOST, 16, queues.reduce((all, queue) => all + queue.bytes, 0)]
    : [QUEUES_MOST * QUEUE_BYTES / 1024, QUEUE_BYTES, MESSAGE_MOST, QUEUE_BYTES, QUEUES_MOST, 16, QUEUE_BYTES]
  words.forEach((word, index) => { call.memory.u32(at + index * 4, word) })
  call.memory.u16(at + 28, 0xffff)
  return table.highest()
}

/** `struct sembuf`: three shorts. */
function readOperations (call: Call, at: number, count: number): Operation[] {
  call.memory.bytes(at, count * 6)
  return Array.from({ length: count }, (_, index) => ({
    num: call.memory.readU16(at + index * 6),
    op: call.memory.readU16(at + index * 6 + 2) << 16 >> 16,
    flags: call.memory.readU16(at + index * 6 + 4)
  }))
}

async function operate (call: Call, id: number, at: number, count: number, until: number | undefined): Promise<number> {
  if (count < 1) return -E.INVAL
  if (count > OPS_MOST) return -E['2BIG']
  const set = ipcState(call.kernel).semaphores.find(id)
  if (at === 0) return -E.FAULT
  const operations = readOperations(call, at, count)
  if (operations.some(({ num }) => num >= set.count)) return -E.FBIG
  need(call.process, set.perm, operations.some(({ op }) => op !== 0) ? WRITE : READ)
  let counted: { list: Int32Array, num: number } | undefined
  const uncount = (): void => {
    if (counted !== undefined) counted.list[counted.num] = (counted.list[counted.num] as number) - 1
    counted = undefined
  }
  const attempt = (): boolean | undefined => {
    if (set.removed) refuse(E.IDRM)
    uncount()
    const blocked = set.apply(call.process, operations)
    if (blocked === undefined) return true
    if ((blocked.flags & IPC_NOWAIT) !== 0) refuse(E.AGAIN)
    const list = blocked.op === 0 ? set.zero : set.rising
    list[blocked.num] = (list[blocked.num] as number) + 1
    counted = { list, num: blocked.num }
    return undefined
  }
  try {
    const done = await call.wait([set], attempt, until === undefined ? {} : { until })
    return done === undefined ? -E.AGAIN : 0
  } finally {
    uncount()
  }
}

async function send (call: Call, id: number, at: number, size: number, flags: number): Promise<number> {
  if (size < 0 || size > MESSAGE_MOST) return -E.INVAL
  if (at === 0) return -E.FAULT
  const type = call.memory.readU32(at) | 0
  if (type < 1) return -E.INVAL
  const queue = ipcState(call.kernel).queues.find(id)
  const data = call.memory.bytes(at + 4, size).slice()
  need(call.process, queue.perm, WRITE)
  await call.wait([queue], () => {
    if (queue.removed) refuse(E.IDRM)
    if (!queue.room(size)) {
      if ((flags & IPC_NOWAIT) !== 0) refuse(E.AGAIN)
      return undefined
    }
    queue.messages.push({ type, data })
    queue.bytes += size
    queue.stime = now()
    queue.lastSender = call.process.pid
    queue.changed()
    return true
  })
  return 0
}

async function receive (call: Call, id: number, at: number, size: number, type: number, flags: number): Promise<number> {
  if (size < 0) return -E.INVAL
  if ((flags & MSG_COPY) !== 0 && ((flags & MSG_EXCEPT) !== 0 || (flags & IPC_NOWAIT) === 0)) return -E.INVAL
  const queue = ipcState(call.kernel).queues.find(id)
  need(call.process, queue.perm, READ)
  if (at === 0) return -E.FAULT
  const message = await call.wait([queue], (): Message | undefined => {
    if (queue.removed) refuse(E.IDRM)
    const index = queue.pick(type, flags)
    if (index < 0) {
      if ((flags & IPC_NOWAIT) !== 0) refuse(E.NOMSG)
      return undefined
    }
    const found = queue.messages[index] as Message
    if (found.data.length > size && (flags & MSG_NOERROR) === 0) refuse(E['2BIG'])
    // A copy is never cut to fit.
    if (found.data.length > size && (flags & MSG_COPY) !== 0) refuse(E.INVAL)
    // The memory is checked before the message leaves the queue, so that a bad pointer loses none.
    call.memory.bytes(at, 4 + Math.min(size, found.data.length))
    if ((flags & MSG_COPY) === 0) {
      queue.messages.splice(index, 1)
      queue.bytes -= found.data.length
      queue.rtime = now()
      queue.lastReceiver = call.process.pid
      queue.changed()
    }
    return found
  }) as Message
  const length = Math.min(size, message.data.length)
  call.memory.u32(at, message.type >>> 0)
  call.memory.bytes(at + 4, length).set(message.data.subarray(0, length))
  return length
}

/** A relative `struct timespec`, as `semtimedop` takes one. */
function relative (call: Call, at: number): number | undefined {
  if (at === 0) return undefined
  const seconds = BigInt.asIntN(64, call.memory.readU64(at))
  const nanoseconds = call.memory.readU32(at + 8) | 0
  if (seconds < 0n || nanoseconds < 0 || nanoseconds >= 1_000_000_000) refuse(E.INVAL)
  return performance.now() + Number(seconds) * 1000 + nanoseconds / 1e6
}

export const linuxIpc: LinuxCalls = {
  186: (call, key, flags) => {
    const table = ipcState(call.kernel).queues
    return table.get(call.process, int(key), int(flags), () => {}, (mode) => new MessageQueue(call.process, mode))
  },
  187: (call, idArg, cmdArg, bufArg) => {
    const table = ipcState(call.kernel).queues
    const id = int(idArg)
    const cmd = int(cmdArg) & ~IPC_64
    const at = pointer(bufArg)
    if (cmd === IPC_STAT) return stat(call, table, id, false, false, at, writeQueue)
    if (cmd === MSG_STAT || cmd === MSG_STAT_ANY) return stat(call, table, id, true, cmd === MSG_STAT_ANY, at, writeQueue)
    if (cmd === IPC_INFO || cmd === MSG_INFO) return queueInfo(call, at, table, cmd === MSG_INFO)
    if (cmd !== IPC_SET && cmd !== IPC_RMID) return -E.INVAL
    const queue = table.find(id)
    needOwner(call.process, queue.perm)
    if (cmd === IPC_RMID) {
      table.remove(queue)
      return 0
    }
    if (at === 0) return -E.FAULT
    const limit = call.memory.readU32(at + 72)
    // Raising a queue past the default is for a privileged program.
    if (limit > QUEUE_BYTES && call.process.credentials.euid !== 0) return -E.PERM
    queue.limit = limit
    setPerm(call, at, queue)
    return 0
  },
  188: (call, id, at, size, type, flags) => receive(call, int(id), pointer(at), int(size), int(type), int(flags)),
  189: (call, id, at, size, flags) => send(call, int(id), pointer(at), int(size), int(flags)),
  190: (call, key, countArg, flags) => {
    const table = ipcState(call.kernel).semaphores
    const count = int(countArg)
    if (count < 0 || count > PER_SET_MOST) return -E.INVAL
    return table.get(call.process, int(key), int(flags), (set) => { if (count > set.count) refuse(E.INVAL) }, (mode) => {
      if (count === 0) refuse(E.INVAL)
      if (table.all().reduce((all, set) => all + set.count, count) > SEMAPHORES_MOST) refuse(E.NOSPC)
      return new SemaphoreSet(call.process, mode, count)
    })
  },
  191: (call, idArg, numArg, cmdArg, argument) => {
    const table = ipcState(call.kernel).semaphores
    const id = int(idArg)
    const num = int(numArg)
    const cmd = int(cmdArg) & ~IPC_64
    const at = pointer(argument)
    if (cmd === IPC_STAT) return stat(call, table, id, false, false, at, writeSemaphoreSet)
    if (cmd === SEM_STAT || cmd === SEM_STAT_ANY) return stat(call, table, id, true, cmd === SEM_STAT_ANY, at, writeSemaphoreSet)
    if (cmd === IPC_INFO || cmd === SEM_INFO) return semaphoreInfo(call, at, table, cmd === SEM_INFO)
    const set = table.find(id)
    if (cmd === IPC_RMID || cmd === IPC_SET) {
      needOwner(call.process, set.perm)
      if (cmd === IPC_RMID) table.remove(set)
      else {
        if (at === 0) return -E.FAULT
        setPerm(call, at, set)
      }
      return 0
    }
    if (cmd === GETALL || cmd === SETALL) {
      need(call.process, set.perm, cmd === GETALL ? READ : WRITE)
      if (at === 0) return -E.FAULT
      call.memory.bytes(at, set.count * 2)
      if (cmd === GETALL) set.values.forEach((value, index) => { call.memory.u16(at + index * 2, value) })
      else {
        const values = Array.from({ length: set.count }, (_, index) => call.memory.readU16(at + index * 2))
        if (values.some((value) => value > VALUE_MOST)) return -E.RANGE
        set.setAll(call.process, values)
      }
      return 0
    }
    if (cmd !== GETVAL && cmd !== SETVAL && cmd !== GETPID && cmd !== GETNCNT && cmd !== GETZCNT) return -E.INVAL
    need(call.process, set.perm, cmd === SETVAL ? WRITE : READ)
    // Linux looks at the value before it looks for the semaphore.
    if (cmd === SETVAL && (int(argument) < 0 || int(argument) > VALUE_MOST)) return -E.RANGE
    if (num < 0 || num >= set.count) return -E.INVAL
    if (cmd === SETVAL) {
      const value = int(argument)
      set.set(call.process, num, value)
      return 0
    }
    const list = cmd === GETVAL ? set.values : cmd === GETPID ? set.pids : cmd === GETNCNT ? set.rising : set.zero
    return list[num] as number
  },
  192: (call, id, at, count, time) => operate(call, int(id), pointer(at), pointer(count), relative(call, pointer(time))),
  193: (call, id, at, count) => operate(call, int(id), pointer(at), pointer(count), undefined)
}
