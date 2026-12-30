// Job control over the host call: sessions and groups, `wait4` and `waitid`, what the C library
// tells of the job signals, pidfds and `close_range`. Numbers are Linux's, but for two of the C library's own.

import { E } from '../errno.js'
import { baseOf } from './files-args.js'
import type { KernelProcess, KernelThread } from '../process.js'
import { discardPending, deliver, deliverHeld } from '../signals.js'
import { takenBack } from '../lend.js'
import { jobNumberOf, jobOf, processNamed, setpgid, setsid } from '../jobs/groups.js'
import { PidfdFile } from '../jobs/pidfd.js'
import { stop } from '../jobs/stop.js'
import { writeUsage } from '../jobs/usage.js'
import { type Report, waitForChild, WCONTINUED, WEXITED, WNOHANG, WNOWAIT, WUNTRACED, type Which } from '../jobs/wait.js'
import { CLD_DUMPED } from '../signal-state.js'
import type { Call, Process } from '../types.js'
import { sentInfo } from './linux-signals.js'
import type { LinuxCalls } from './linux.js'

/** The C library's own two: stop me by this signal's default action, and this is what I do with the job signals. */
const STOP_SELF = 10001
const JOB_SIGNALS = 10002
/** Where the next `posix_spawn` of this thread puts its child, and the mask the program started with. */
const SPAWN_ATTRIBUTES = 10005
const FIRST_MASK = 10006

const CLOSE_RANGE_UNSHARE = 2
const CLOSE_RANGE_CLOEXEC = 4
const CLD = { exited: 1, killed: 2, stopped: 5, continued: 6 } as const
/** The status's bit for a core dump. */
const CORE_FLAG = 0x80
const SIGCHLD = 17
/** `__WNOTHREAD`, `__WALL`, `__WCLONE`. */
const WAIT_OTHERS = 0xe0000000

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

const encodeStatus = ({ kind, value, dumped }: Report): number =>
  kind === 'exited' ? value << 8 : kind === 'killed' ? value | (dumped === true ? CORE_FLAG : 0) : kind === 'stopped' ? (value << 8) | 0x7f : 0xffff

function childrenNamed (call: Call, pid: number): Which {
  if (pid === -1) return () => true
  if (pid > 0) return (child) => child.pid === pid
  const pgid = pid === 0 ? jobOf(call.process).pgid : -pid
  return (child) => jobOf(child).pgid === pgid
}

async function wait4 (call: Call, pid: number, statusPtr: number, options: number, usagePtr: number): Promise<number> {
  if ((options & ~(WNOHANG | WUNTRACED | WCONTINUED | WAIT_OTHERS)) !== 0) return -E.INVAL
  // The one number with no group to stand for.
  if (pid === -0x80000000) return -E.SRCH
  const report = await waitForChild(call, childrenNamed(call, pid), options | WEXITED)
  if (report === undefined) return 0
  if (statusPtr !== 0) call.memory.u32(statusPtr, encodeStatus(report))
  if (usagePtr !== 0) writeUsage(call, usagePtr, report.child as KernelProcess)
  return report.child.pid
}

/** `siginfo_t`, 136 bytes: signo 0, errno 4, code 8, pid 16, uid 20, status 24; utime and stime stay 0. */
function writeInfo (call: Call, at: number, report: Report | undefined): void {
  // Linux takes a null `infop`: the wait is done and nothing is written.
  if (at === 0) return
  call.memory.bytes(at, 136).fill(0)
  if (report === undefined) return
  call.memory.u32(at, SIGCHLD)
  call.memory.u32(at + 8, report.dumped === true ? CLD_DUMPED : CLD[report.kind])
  call.memory.u32(at + 16, report.child.pid)
  call.memory.u32(at + 20, report.child.credentials.uid)
  call.memory.u32(at + 24, report.value)
}

async function waitid (call: Call, type: number, id: number, infoPtr: number, options: number, usagePtr: number): Promise<number> {
  const events = WEXITED | WUNTRACED | WCONTINUED
  if ((options & ~(events | WNOHANG | WNOWAIT | WAIT_OTHERS)) !== 0 || (options & events) === 0) return -E.INVAL
  let which: Which
  if (type === 0) which = () => true
  else if (type === 1) {
    if (id <= 0) return -E.INVAL
    which = (child) => child.pid === id
  } else if (type === 2) {
    if (id < 0) return -E.INVAL
    const pgid = id === 0 ? jobOf(call.process).pgid : id
    which = (child) => jobOf(child).pgid === pgid
  } else if (type === 3) {
    const file = call.fds.need(id).file
    if (!(file instanceof PidfdFile)) return -E.BADF
    which = (child) => child === file.process
  } else return -E.INVAL
  const report = await waitForChild(call, which, options)
  writeInfo(call, infoPtr, report)
  if (report !== undefined && usagePtr !== 0) writeUsage(call, usagePtr, report.child as KernelProcess)
  return 0
}

function jobSignals (call: Call, ignored: bigint, handled: bigint, blocked: bigint, flags: bigint): number {
  // What waits for a signal the program now ignores is dropped, as on Linux.
  const newly = Number(BigInt.asIntN(32, ignored)) & ~jobOf(call.process).signals.ignored
  if (newly !== 0) discardPending(call.process, (signal) => signal < 32 && (newly & 1 << (signal - 1)) !== 0)
  jobOf(call.process).signals = {
    ignored: Number(BigInt.asIntN(32, ignored)),
    handled: Number(BigInt.asIntN(32, handled)),
    blocked: Number(BigInt.asIntN(32, blocked)),
    noChildStop: (flags & 1n) !== 0n,
    told: true,
    saysAfterVfork: (flags & 2n) !== 0n,
    ownVforkActions: (flags & 4n) !== 0n
  }
  // The parent of a vfork, itself a vfork's child or not, says this once it has its own actions and mask back.
  takenBack(call.thread)
  deliverHeld(call.process)
  return 0
}

function pidfdOpen (call: Call, pid: number, flags: number): number {
  if ((flags & ~0x800) !== 0 || pid <= 0) return -E.INVAL
  const target = processNamed(call.kernel, call.process, pid)
  const file = new PidfdFile(target)
  file.flags = flags !== 0 ? 4 : 0
  return call.fds.add(file, { closeOnExec: true })
}

/**
 * The process a descriptor stands for: a pidfd, or its open folder under /proc, which Linux takes as one too. `'gone'` is
 * the folder of a process that is no longer there.
 */
function processOf (call: Call, fd: number): Process | 'gone' | undefined {
  const file = call.fds.need(fd).file
  if (file instanceof PidfdFile) return file.process
  let path: string
  try { path = baseOf(call, fd) } catch { return undefined }
  const named = /^\/proc\/(\d+)$/.exec(path)
  return named === null ? undefined : call.kernel.processes.get(Number(named[1])) ?? 'gone'
}

function pidfdSignal (call: Call, fd: number, signal: number, info: number, flags: number): number {
  const process = processOf(call, fd)
  if (process === undefined) return -E.BADF
  if (process === 'gone') return -E.SRCH
  if (flags !== 0 || signal < 0 || signal > 64) return -E.INVAL
  const sent = info === 0 || signal === 0 ? undefined : sentInfo(call, info, signal, process)
  if (process.status !== undefined && !call.kernel.processes.has(process.pid)) return -E.SRCH
  if (signal !== 0) deliver(call.kernel, process, signal, undefined, true, sent)
  return 0
}

/** `pidfd_getfd`: a copy of a descriptor of another program of the family, which its owner may always take. */
function pidfdGetfd (call: Call, fd: number, wanted: number, flags: number): number {
  const file = call.fds.need(fd).file
  if (!(file instanceof PidfdFile)) return -E.BADF
  if (flags !== 0) return -E.INVAL
  if (file.process.status !== undefined) return -E.SRCH
  return call.fds.add(file.process.fds.need(wanted).file, { closeOnExec: true })
}

async function closeRange (call: Call, first: number, last: number, flags: number): Promise<number> {
  if ((flags & ~(CLOSE_RANGE_UNSHARE | CLOSE_RANGE_CLOEXEC)) !== 0 || first > last) return -E.INVAL
  const chosen = [...call.fds.entries()].filter(([fd]) => fd >= first && fd <= last)
  for (const [fd, descriptor] of chosen) {
    if ((flags & CLOSE_RANGE_CLOEXEC) !== 0) descriptor.closeOnExec = true
    else if (descriptor.preopenName === undefined && call.fds.get(fd) !== undefined) await call.fds.close(fd)
  }
  return 0
}

export const linuxJobCalls: LinuxCalls = {
  95: async (call, type, id, info, options, usage) => await waitid(call, int(type), int(id), pointer(info), pointer(options), pointer(usage)),
  154: (call, pid, pgid) => { setpgid(call.kernel, call.process, int(pid), int(pgid)); return 0 },
  155: (call, pid) => jobNumberOf(call.kernel, call.process, int(pid), 'pgid'),
  156: (call, pid) => jobNumberOf(call.kernel, call.process, int(pid), 'sid'),
  157: (call) => setsid(call.kernel, call.process),
  260: async (call, pid, status, options, usage) => await wait4(call, int(pid), pointer(status), pointer(options), pointer(usage)),
  424: (call, fd, signal, info, flags) => pidfdSignal(call, int(fd), int(signal), pointer(info), int(flags)),
  434: (call, pid, flags) => pidfdOpen(call, int(pid), int(flags)),
  438: (call, fd, wanted, flags) => pidfdGetfd(call, int(fd), int(wanted), int(flags)),
  436: async (call, first, last, flags) => await closeRange(call, pointer(first), pointer(last), int(flags)),
  [STOP_SELF]: (call, signal) => { stop(call.kernel, call.process, int(signal)); return 0 },
  [JOB_SIGNALS]: (call, ignored, handled, blocked, flags) => jobSignals(call, ignored, handled, blocked, flags),
  [SPAWN_ATTRIBUTES]: (call, flags, pgroup, mask) => {
    (call.thread as KernelThread).spawn = { flags: int(flags), pgroup: int(pgroup), mask: int(mask) }
    return 0
  },
  [FIRST_MASK]: (call) => jobOf(call.process).signals.blocked >>> 0
}

