// What a process asks about itself and others of its family: `prctl`, limits, resource use and times.

import { E, fail } from '../errno.js'
import { LIMITS } from '../limits.js'
import type { KernelProcess, KernelThread } from '../process.js'
import { RLIMIT, UNLIMITED } from '../jobs/attributes.js'
import { processNamed } from '../jobs/groups.js'
import { cpuMsOf, memoryKb, writeUsageOf } from '../jobs/usage.js'
import { watchTime } from '../jobs/limits.js'
import type { Call } from '../types.js'
import type { LinuxCalls } from './linux.js'

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))
const own = (call: Call): KernelProcess => call.process as KernelProcess

/** The names by thread id that `prctl` or `pthread_setname_np` set; an unset one is the program's. */
const PR = {
  SET_PDEATHSIG: 1, GET_PDEATHSIG: 2, GET_DUMPABLE: 3, SET_DUMPABLE: 4, GET_KEEPCAPS: 7, SET_KEEPCAPS: 8, SET_NAME: 15, GET_NAME: 16,
  GET_SECCOMP: 21, SET_SECCOMP: 22, CAPBSET_READ: 23, CAPBSET_DROP: 24, GET_SECUREBITS: 27, SET_SECUREBITS: 28, SET_TIMERSLACK: 29, GET_TIMERSLACK: 30, SET_MM: 35,
  SET_CHILD_SUBREAPER: 36, GET_CHILD_SUBREAPER: 37, SET_NO_NEW_PRIVS: 38, GET_NO_NEW_PRIVS: 39, SET_THP_DISABLE: 41, GET_THP_DISABLE: 42
} as const
const CAPABILITIES = 41

function textAt (call: Call, at: number, most: number): string {
  const bytes: number[] = []
  for (let i = 0; i < most; i++) {
    const byte = call.memory.readU8(at + i)
    if (byte === 0) break
    bytes.push(byte)
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

function writeName (call: Call, at: number, name: string): void {
  const out = call.memory.bytes(at, 16)
  out.fill(0)
  out.set(new TextEncoder().encode(name).subarray(0, 15))
}

/** The thread a name is asked of, by id; ESRCH where the process has none. */
function threadNamed (call: Call, tid: number): KernelThread {
  // The first thread's `pthread_self` is this, whatever its number.
  const found = call.process.threads.get(tid === 0x3fffffff ? call.process.pid : tid)
  if (found === undefined) throw fail(E.SRCH)
  return found as KernelThread
}

const nameOfThread = (call: Call, thread: KernelThread): string => thread.name ?? own(call).attributes.name

function setName (call: Call, thread: KernelThread, at: number): void {
  thread.name = textAt(call, at, 15)
  if (thread.tid === call.process.pid) own(call).attributes.name = thread.name
}

function prctl (call: Call, option: number, two: bigint, three: bigint, four: bigint, five: bigint): number {
  const { attributes } = own(call)
  const value = int(two)
  const zeros = three === 0n && four === 0n && five === 0n
  switch (option) {
    case PR.SET_PDEATHSIG:
      if (value < 0 || value > 64) return -E.INVAL
      attributes.parentDeathSignal = value
      return 0
    case PR.GET_PDEATHSIG: call.memory.u32(pointer(two), attributes.parentDeathSignal); return 0
    case PR.GET_DUMPABLE: return attributes.dumpable
    case PR.SET_DUMPABLE:
      if (value !== 0 && value !== 1) return -E.INVAL
      attributes.dumpable = value
      return 0
    case PR.GET_KEEPCAPS: return attributes.keepCapabilities
    case PR.SET_KEEPCAPS:
      if (value !== 0 && value !== 1) return -E.INVAL
      attributes.keepCapabilities = value
      return 0
    case PR.SET_NAME: setName(call, call.thread as KernelThread, pointer(two)); return 0
    case PR.GET_NAME: writeName(call, pointer(two), nameOfThread(call, call.thread as KernelThread)); return 0
    case PR.GET_SECCOMP: return -E.INVAL
    case PR.CAPBSET_READ: return value >= 0 && value < CAPABILITIES ? 1 : -E.INVAL
    case PR.CAPBSET_DROP: case PR.SET_SECUREBITS: return -E.PERM
    case PR.GET_SECUREBITS: return 0
    case PR.SET_TIMERSLACK: attributes.timerSlack = value > 0 ? value : 50_000; return 0
    case PR.GET_TIMERSLACK: return attributes.timerSlack
    case PR.SET_MM: return -E.PERM
    case PR.SET_CHILD_SUBREAPER: attributes.subreaper = two !== 0n; return 0
    case PR.GET_CHILD_SUBREAPER: call.memory.u32(pointer(two), attributes.subreaper ? 1 : 0); return 0
    case PR.SET_NO_NEW_PRIVS:
      if (value !== 1 || !zeros) return -E.INVAL
      attributes.noNewPrivileges = 1
      return 0
    case PR.GET_NO_NEW_PRIVS: return value === 0 && zeros ? attributes.noNewPrivileges : -E.INVAL
    case PR.SET_THP_DISABLE:
      if (!zeros) return -E.INVAL
      attributes.hugePagesOff = value === 0 ? 0 : 1
      return 0
    case PR.GET_THP_DISABLE: return value === 0 && zeros ? attributes.hugePagesOff : -E.INVAL
    default: return -E.INVAL
  }
}

/** `struct rlimit` is two 64-bit numbers. */
const toldOfMemory = new WeakSet<Call['kernel']>()

/** A program that limits its memory to stop a runaway, as a judge of tests does, is told once that nothing will. */
function tellOfMemoryLimit (call: Call): void {
  if (toldOfMemory.has(call.kernel)) return
  toldOfMemory.add(call.kernel)
  console.warn('orivon WASIX host: RLIMIT_AS and RLIMIT_DATA are kept and answered but not enforced: no memory is refused for them')
}

function prlimit (call: Call, pid: number, which: number, newPtr: number, oldPtr: number): number {
  if (which < 0 || which >= RLIMIT.COUNT) return -E.INVAL
  const target = processNamed(call.kernel, call.process, pid) as KernelProcess
  const before = target.attributes.limits[which]!
  if (newPtr !== 0) {
    const soft = call.memory.readU64(newPtr)
    const hard = call.memory.readU64(newPtr + 8)
    if (soft > hard) return -E.INVAL
    // Raising a ceiling is root's, and no process may hold more descriptors than the host has room for.
    if (hard > before.hard) return -E.PERM
    if (which === RLIMIT.NOFILE && (hard === UNLIMITED || hard > BigInt(LIMITS.descriptorsHard))) return -E.PERM
    target.attributes.limits[which] = { soft, hard }
    if ((which === RLIMIT.AS || which === RLIMIT.DATA) && soft < before.soft) tellOfMemoryLimit(call)
    if (which === RLIMIT.NOFILE) target.fds.limit = Number(soft)
    if (which === RLIMIT.CPU) watchTime(call.kernel, target)
  }
  if (oldPtr !== 0) {
    call.memory.u64(oldPtr, before.soft)
    call.memory.u64(oldPtr + 8, before.hard)
  }
  return 0
}

function usage (call: Call, who: number, at: number): number {
  const { attributes } = own(call)
  // RUSAGE_SELF 1, RUSAGE_CHILDREN 2 and RUSAGE_THREAD 3 as the sysroot numbers them.
  if (who === 2) writeUsageOf(call, at, attributes.childCpuMs, attributes.childMaxKb)
  else if (who === 3) writeUsageOf(call, at, own(call).cpu.thread((call.thread as KernelThread).cpuSlot), memoryKb(own(call)))
  else if (who === 1 || who === 0) writeUsageOf(call, at, cpuMsOf(own(call)), memoryKb(own(call)))
  else return -E.INVAL
  return 0
}

/** `struct tms` is four 64-bit ticks of a hundredth of a second; the answer counts them since the program's start. */
function times (call: Call, at: number): number {
  const { attributes } = own(call)
  if (at !== 0) {
    call.memory.bytes(at, 32).fill(0)
    call.memory.u64(at, BigInt(Math.floor(cpuMsOf(own(call)) / 10)))
    call.memory.u64(at + 16, BigInt(Math.floor(attributes.childCpuMs / 10)))
  }
  return Math.floor(performance.now() / 10) & 0x7fffffff
}

const SET_THREAD_NAME = 10003
const GET_THREAD_NAME = 10004

export const linuxProcessCalls: LinuxCalls = {
  153: (call, at) => times(call, pointer(at)),
  163: (call, which, old) => prlimit(call, 0, int(which), 0, pointer(old)),
  164: (call, which, next) => prlimit(call, 0, int(which), pointer(next), 0),
  165: (call, who, at) => usage(call, int(who), pointer(at)),
  167: (call, option, two, three, four, five) => prctl(call, int(option), two, three, four, five),
  261: (call, pid, which, next, old) => prlimit(call, int(pid), int(which), pointer(next), pointer(old)),
  [SET_THREAD_NAME]: (call, tid, at) => { setName(call, threadNamed(call, int(tid)), pointer(at)); return 0 },
  [GET_THREAD_NAME]: (call, tid, at) => { writeName(call, pointer(at), nameOfThread(call, threadNamed(call, int(tid)))); return 0 }
}
