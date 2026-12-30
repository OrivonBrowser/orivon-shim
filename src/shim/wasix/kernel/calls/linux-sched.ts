// Priorities, scheduling and processors. Nothing here schedules: what is set is kept and read back, and what an ordinary
// user may not set is refused.

import { machineOf } from '../vfs/made/machine.js'
import { E, fail } from '../errno.js'
import type { KernelProcess, KernelThread } from '../process.js'
import { absent, jobOf, living, parentPidOf, processNamed } from '../jobs/groups.js'
import type { Call } from '../types.js'
import type { LinuxCalls } from './linux.js'

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

/** What the first thread's `pthread_self` is, which the C library passes as its number. */
const FIRST_THREAD = 0x3fffffff
const OTHER = 0
const FIFO = 1
const RR = 2
const BATCH = 3
const IDLE = 5
/** A policy with a range of its own and no priority in it; a program cannot take it here. */
const DEADLINE = 6
const RESET_ON_FORK = 0x40000000
const POLICIES: ReadonlySet<number> = new Set([OTHER, FIFO, RR, BATCH, IDLE])
const realTime = (policy: number): boolean => policy === FIFO || policy === RR

export const processorsOf = (call: Call): number => machineOf(call.kernel).processors

const target = (call: Call, pid: number): KernelProcess => {
  // A thread's number names its process.
  if (pid === FIRST_THREAD || call.process.threads.has(pid)) return call.process as KernelProcess
  if (pid !== 0 && !call.kernel.processes.has(pid)) throw fail(E[absent(pid)])
  return processNamed(call.kernel, call.process, pid) as KernelProcess
}

/** The thread other than the first that a processor mask is asked of, if it is one: 0 is the caller. */
const ownMask = (call: Call, pid: number): KernelThread | undefined => {
  const found = (pid === 0 ? call.thread : call.process.threads.get(pid)) as KernelThread | undefined
  return found === undefined || found.tid === call.process.pid ? undefined : found
}

/** A thread's processors, or a process's: what its first thread has. */
export const affinityOf = (call: Call, pid: number): ReadonlySet<number> | undefined => {
  const process = target(call, pid)
  const thread = ownMask(call, pid)
  return thread?.affinity === undefined ? process.attributes.affinity : thread.affinity.set
}

/** The first program's parent, which is no process of the family: its scheduling can be read, and is the usual one. */
const outsideParent = (call: Call, pid: number): boolean => pid !== 0 && pid === parentPidOf(call.kernel, call.process) && !call.kernel.processes.has(pid)

/** The processes `getpriority` and `setpriority` name: a process, a group, or a user (all of the family). */
function named (call: Call, which: number, who: number): KernelProcess[] | number {
  if (which < 0 || which > 2) return -E.INVAL
  const all = living(call.kernel) as KernelProcess[]
  let found: KernelProcess[]
  if (which === 0) found = who === 0 || call.process.threads.has(who) ? [call.process as KernelProcess] : all.filter((process) => process.pid === who)
  else if (which === 1) {
    const pgid = who === 0 ? jobOf(call.process).pgid : who
    found = all.filter((process) => jobOf(process).pgid === pgid)
  } else found = who === 0 || who === call.process.credentials.uid ? all : []
  return found.length === 0 ? -E.SRCH : found
}

/** Linux's own answer is 20 less the nice value, so that it is never negative; the C library takes it back. */
function getpriority (call: Call, which: number, who: number): number {
  const found = named(call, which, who)
  return typeof found === 'number' ? found : 20 - Math.min(...found.map((process) => process.attributes.nice))
}

function setpriority (call: Call, which: number, who: number, value: number): number {
  const found = named(call, which, who)
  if (typeof found === 'number') return found
  const nice = Math.min(19, Math.max(-20, value))
  if (found.some((process) => nice < process.attributes.nice)) return -E.ACCES
  for (const process of found) process.attributes.nice = nice
  return 0
}

/** `struct sched_param` starts with the priority. */
function setScheduler (call: Call, pid: number, policy: number, paramPtr: number): number {
  if (pid < 0 || paramPtr === 0 || (policy !== -1 && !POLICIES.has(policy & ~RESET_ON_FORK))) return -E.INVAL
  // The parameter before the program it is for, as Linux reads them.
  const priority = call.memory.readU32(paramPtr) | 0
  const process = target(call, pid)
  const wanted = policy === -1 ? process.attributes.policy : policy & ~RESET_ON_FORK
  if (realTime(wanted) ? priority < 1 || priority > 99 : priority !== 0) return -E.INVAL
  if (realTime(wanted)) return -E.PERM
  // Leaving SCHED_IDLE is a raise, which needs a right.
  if (process.attributes.policy === IDLE && wanted !== IDLE) return -E.PERM
  process.attributes.policy = wanted
  return 0
}

function getParam (call: Call, pid: number, paramPtr: number): number {
  if (pid < 0 || paramPtr === 0) return -E.INVAL
  if (!outsideParent(call, pid)) target(call, pid)
  call.memory.u32(paramPtr, 0)
  return 0
}

function setAffinity (call: Call, pid: number, size: number, maskPtr: number): number {
  const process = target(call, pid)
  const count = processorsOf(call)
  const bytes = call.memory.bytes(maskPtr, Math.min(size, 128))
  const chosen = new Set<number>()
  for (let cpu = 0; cpu < count && cpu >> 3 < bytes.length; cpu++) if ((bytes[cpu >> 3]! & (1 << (cpu & 7))) !== 0) chosen.add(cpu)
  if (chosen.size === 0) return -E.INVAL
  const thread = ownMask(call, pid)
  const set = chosen.size === count ? undefined : chosen
  if (thread === undefined) process.attributes.affinity = set
  else thread.affinity = { set }
  return 0
}

function getAffinity (call: Call, pid: number, size: number, maskPtr: number): number {
  const affinity = affinityOf(call, pid)
  const count = processorsOf(call)
  const length = Math.ceil(count / 64) * 8
  if (size < length || size % 4 !== 0) return -E.INVAL
  const out = call.memory.bytes(maskPtr, length)
  out.fill(0)
  for (let cpu = 0; cpu < count; cpu++) {
    if (affinity?.has(cpu) !== false) out[cpu >> 3] = out[cpu >> 3]! | (1 << (cpu & 7))
  }
  return length
}

function getcpu (call: Call, cpuPtr: number, nodePtr: number): number {
  const affinity = affinityOf(call, 0)
  if (cpuPtr !== 0) call.memory.u32(cpuPtr, affinity === undefined ? 0 : Math.min(...affinity))
  if (nodePtr !== 0) call.memory.u32(nodePtr, 0)
  return 0
}

/** `struct timespec`: a 64-bit seconds and a 32-bit nanoseconds in 8 bytes; Linux's usual slice. */
function interval (call: Call, pid: number, at: number): number {
  if (pid < 0) return -E.INVAL
  target(call, pid)
  call.memory.u64(at, 0n)
  call.memory.u64(at + 8, 4_000_000n)
  return 0
}

function ioprio (call: Call, which: number, who: number): KernelProcess[] | number {
  if (which < 1 || which > 3) return -E.INVAL
  return named(call, which - 1, who)
}

/** `struct sched_attr`: size, policy, u64 flags at 8, s32 nice at 16, priority at 20, then three u64 of `SCHED_DEADLINE`. */
const ATTR = { SIZE: 0, POLICY: 4, FLAGS: 8, NICE: 16, PRIORITY: 20, FIRST: 48, KERNEL: 56 } as const
const PAGE = 65536
const KEEP_POLICY = 0x08n
const KEEP_PARAMS = 0x10n
const KNOWN_FLAGS = 0x7fn

function getAttributes (call: Call, pid: number, at: number, size: number, flags: number): number {
  if (at === 0 || pid < 0 || size < ATTR.FIRST || size > PAGE || flags !== 0) return -E.INVAL
  const usual = outsideParent(call, pid) ? undefined : target(call, pid).attributes
  const length = Math.min(size, ATTR.KERNEL)
  call.memory.bytes(at, length).fill(0)
  call.memory.u32(at + ATTR.SIZE, length)
  call.memory.u32(at + ATTR.POLICY, usual?.policy ?? OTHER)
  call.memory.u32(at + ATTR.NICE, usual?.nice ?? 0)
  return 0
}

function setAttributes (call: Call, pid: number, at: number, flags: number): number {
  if (at === 0 || pid < 0 || flags !== 0) return -E.INVAL
  const size = call.memory.readU32(at) || ATTR.FIRST
  // What is longer than what is known may only be zeros.
  const tooBig = size < ATTR.FIRST || size > PAGE || (size > ATTR.KERNEL && call.memory.bytes(at + ATTR.KERNEL, size - ATTR.KERNEL).some((byte) => byte !== 0))
  if (tooBig) { call.memory.u32(at, ATTR.KERNEL); return -E['2BIG'] }
  const process = target(call, pid)
  const attrFlags = call.memory.readU64(at + ATTR.FLAGS)
  const asked = call.memory.readU32(at + ATTR.POLICY) | 0
  if (asked < 0 || (attrFlags & ~KNOWN_FLAGS) !== 0n) return -E.INVAL
  const policy = (attrFlags & KEEP_POLICY) !== 0n ? process.attributes.policy : asked
  if (policy !== DEADLINE && !POLICIES.has(policy)) return -E.INVAL
  if ((attrFlags & KEEP_PARAMS) !== 0n) { process.attributes.policy = policy; return 0 }
  const priority = call.memory.readU32(at + ATTR.PRIORITY) | 0
  if (realTime(policy) ? priority < 1 || priority > 99 : priority !== 0) return -E.INVAL
  if (realTime(policy) || policy === DEADLINE) return -E.PERM
  if (process.attributes.policy === IDLE && policy !== IDLE) return -E.PERM
  const nice = Math.min(19, Math.max(-20, call.memory.readU32(at + ATTR.NICE) | 0))
  if (policy !== IDLE && nice < process.attributes.nice) return -E.PERM
  if (policy !== IDLE) process.attributes.nice = nice
  process.attributes.policy = policy
  return 0
}

export const linuxSchedCalls: LinuxCalls = {
  274: (call, pid, at, flags) => setAttributes(call, int(pid), pointer(at), pointer(flags)),
  275: (call, pid, at, size, flags) => getAttributes(call, int(pid), pointer(at), pointer(size), pointer(flags)),
  30: (call, which, who, value) => {
    const found = ioprio(call, int(which), int(who))
    if (typeof found === 'number') return found
    const priority = int(value)
    const group = priority >> 13
    if (priority < 0 || group > 3 || (group === 0 && (priority & 7) !== 0)) return -E.INVAL
    if (group === 1) return -E.PERM
    for (const process of found) process.attributes.ioPriority = priority
    return 0
  },
  31: (call, which, who) => {
    const found = ioprio(call, int(which), int(who))
    if (typeof found === 'number') return found
    // A process answers what was set for it. A group or a user answers the most urgent of its processes, where one that
    // set nothing counts as best effort at the level its niceness gives.
    if (int(which) === 1) return found[0]!.attributes.ioPriority
    return Math.min(...found.map(({ attributes }) => attributes.ioPriority >> 13 !== 0 ? attributes.ioPriority : (2 << 13) | Math.floor((attributes.nice + 20) / 5)))
  },
  118: (call, pid, param) => setScheduler(call, int(pid), -1, pointer(param)),
  119: (call, pid, policy, param) => setScheduler(call, int(pid), int(policy), pointer(param)),
  120: (call, pid) => int(pid) < 0 ? -E.INVAL : outsideParent(call, int(pid)) ? OTHER : target(call, int(pid)).attributes.policy,
  121: (call, pid, param) => getParam(call, int(pid), pointer(param)),
  122: (call, pid, size, mask) => setAffinity(call, int(pid), pointer(size), pointer(mask)),
  123: (call, pid, size, mask) => getAffinity(call, int(pid), pointer(size), pointer(mask)),
  124: () => 0,
  125: (_call, policy) => int(policy) === DEADLINE ? 0 : !POLICIES.has(int(policy)) ? -E.INVAL : realTime(int(policy)) ? 99 : 0,
  126: (_call, policy) => int(policy) === DEADLINE ? 0 : !POLICIES.has(int(policy)) ? -E.INVAL : realTime(int(policy)) ? 1 : 0,
  127: (call, pid, at) => interval(call, int(pid), pointer(at)),
  140: (call, which, who, value) => setpriority(call, int(which), int(who), int(value)),
  141: (call, which, who) => getpriority(call, int(which), int(who)),
  168: (call, cpu, node) => getcpu(call, pointer(cpu), pointer(node))
}
