// What changes the machine or reaches into another program: answered as Linux answers an ordinary user. The C library
// answers the x86 ones (iopl, ioperm, arch_prctl) itself, since asm-generic has no numbers for them.

import { E } from '../errno.js'
import type { KernelProcess } from '../process.js'
import type { Call } from '../types.js'
import { iovecsOf } from './files-args.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

const refused = (): number => -E.PERM
/** Refused, after the question Linux asks first: whether there is such a program at all. */
const exists = (call: Call, pid: bigint): boolean => call.kernel.processes.has(int(pid))
const PERSONALITY_QUERY = 0xffff_ffff
/** CLONE_FS, CLONE_FILES, CLONE_SYSVSEM: what a process alone may give up sharing. */
const UNSHARE_FREE = 0x200 | 0x400 | 0x40000
/** The namespaces, which need a right. */
const UNSHARE_PRIVILEGED = 0x20000 | 0x2000000 | 0x4000000 | 0x8000000 | 0x10000000 | 0x20000000 | 0x40000000

function personality (call: Call, wanted: number): number {
  const { attributes } = call.process as KernelProcess
  const before = attributes.persona
  if (wanted !== PERSONALITY_QUERY) attributes.persona = wanted
  return before
}

/** ADJ_ADJTIME marks `adjtime`'s form of the modes, which is only valid single shot and may be read by anybody. */
const ADJ_SINGLESHOT = 0x0001
const ADJ_READONLY = 0x2000
const ADJ_ADJTIME = 0x8000

const TIMEX_SIZE = 144
/** The clocks Linux knows and cannot adjust answer EOPNOTSUPP, any other number EINVAL. */
const CLOCKS = 12

/** `struct timex`: reading answers a clock that is not disciplined; setting is refused. */
function adjtime (call: Call, at: number): number {
  const modes = call.memory.readU32(at)
  if ((modes & ADJ_ADJTIME) !== 0 && (modes & ADJ_SINGLESHOT) === 0) return -E.INVAL
  if (modes !== 0 && ((modes & ADJ_ADJTIME) === 0 || (modes & ADJ_READONLY) === 0)) return -E.PERM
  // `struct timex` of this C library: the reading of an undisciplined clock, as Linux fills it (`STA_UNSYNC`).
  const now = BigInt(Date.now())
  call.memory.bytes(at + 4, TIMEX_SIZE - 4).fill(0)
  for (const [offset, value] of [[12, 16_000_000], [16, 16_000_000], [20, 0x40], [24, 2], [28, 1], [32, 32_768_000], [56, 10_000]] as const) call.memory.u32(at + offset, value)
  call.memory.u64(at + 40, now / 1000n)
  call.memory.u64(at + 48, now % 1000n * 1000n)
  // TIME_ERROR, which is what an unsynchronised clock answers.
  return 5
}

/**
 * `process_vm_readv` and `writev` of the program's own memory, which unwinders and crash handlers use to probe an address.
 * Another program's memory is refused, as where tracing is.
 */
const ownMemory = (writing: boolean): LinuxHandler => (call, pid, local, localCount, remote, remoteCount, flags) => {
  if (int(flags) !== 0) return -E.INVAL
  // With nothing to copy, nothing about the other program is asked.
  if (pointer(localCount) === 0 || pointer(remoteCount) === 0) return 0
  if (int(pid) !== call.process.pid) return exists(call, pid) ? -E.PERM : -E.SRCH
  const here = iovecsOf(call.memory, pointer(local), pointer(localCount))
  const there = iovecsOf(call.memory, pointer(remote), pointer(remoteCount))
  const data = call.memory.gather(writing ? here : there).slice(0, (writing ? there : here).reduce((sum, one) => sum + one.len, 0))
  return call.memory.scatter(writing ? there : here, data)
}

export const linuxOtherCalls: LinuxCalls = {
  58: refused,
  97: (_call, flags) => {
    const wanted = pointer(flags)
    if ((wanted & ~(UNSHARE_FREE | UNSHARE_PRIVILEGED)) !== 0) return -E.INVAL
    return (wanted & UNSHARE_PRIVILEGED) !== 0 ? -E.PERM : 0
  },
  105: refused,
  106: refused,
  116: refused,
  // PTRACE_TRACEME names no program.
  117: (call, request, pid) => int(request) === 0 || exists(call, pid) ? -E.PERM : -E.SRCH,
  142: refused,
  161: refused,
  162: refused,
  // `struct timeval` is two 64-bit numbers; a time that is none is told before the refusal, as on Linux.
  170: (call, at) => {
    const tv = pointer(at)
    if (tv === 0) return -E.PERM
    const seconds = BigInt.asIntN(64, call.memory.readU64(tv))
    const microseconds = BigInt.asIntN(64, call.memory.readU64(tv + 8))
    return seconds < 0n || microseconds < 0n || microseconds >= 1_000_000n ? -E.INVAL : -E.PERM
  },
  92: (call, persona) => personality(call, pointer(persona)),
  171: (call, at) => adjtime(call, pointer(at)),
  266: (call, clock, at) => int(clock) === 0 ? adjtime(call, pointer(at)) : int(clock) > 0 && int(clock) < CLOCKS ? -E.NOTSUP : -E.INVAL,
  268: (call, fd) => { call.fds.need(int(fd)); return -E.INVAL },
  270: ownMemory(false),
  271: ownMemory(true),
  272: (call, one, two) => exists(call, one) && exists(call, two) ? -E.PERM : -E.SRCH,
  277: () => -E.INVAL,
  280: refused,
  283: (_call, command, flags) => int(command) === 0 && int(flags) === 0 ? 0 : -E.INVAL,
  293: () => -E.NOSYS,
  444: () => -E.NOSYS,
  445: () => -E.NOSYS,
  446: () => -E.NOSYS
}
