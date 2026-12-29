// What `prctl`, `setpriority`, `sched_*`, `personality` and the limits keep for a process. A child starts with its
// parent's, and `exec` keeps what Linux keeps.

import { LIMITS } from '../limits.js'

export const UNLIMITED = 0xffff_ffff_ffff_ffffn
export const RLIMIT = { CPU: 0, FSIZE: 1, DATA: 2, STACK: 3, CORE: 4, RSS: 5, NPROC: 6, NOFILE: 7, MEMLOCK: 8, AS: 9, LOCKS: 10, SIGPENDING: 11, MSGQUEUE: 12, NICE: 13, RTPRIO: 14, RTTIME: 15, COUNT: 16 } as const

/**
 * The stack a program is told it has where the kernel's options name none, as in a page. Linux says 8 MiB and a program
 * here has that much memory for its frames, but in a page the engine's stack for calls is about 1 MiB and each call uses
 * far more of that than of the memory. A program that measures its recursion against this limit then stops itself before
 * the engine does. PostgreSQL takes it less 512 KiB: its 100 levels of nested functions need more than 288 KiB.
 */
const STACK_SOFT = 864n << 10n

/**
 * RLIMIT_AS: all that a program of 32 bits can address, less a page: many keep it in a size of 32 bits, where 4 GiB is 0.
 * `sysinfo` tells the computer's memory, which may be more, and a program that plans its heap as a share of that asks here
 * how much of it is its own.
 */
const ADDRESSES = (1n << 32n) - (1n << 16n)

export interface Limit { readonly soft: bigint, readonly hard: bigint }

export const NPROC_CEILING = 4096n

function defaults (): Limit[] {
  const all: Limit[] = Array.from({ length: RLIMIT.COUNT }, () => ({ soft: UNLIMITED, hard: UNLIMITED }))
  const set = (which: number, soft: bigint, hard = soft): void => { all[which] = { soft, hard } }
  set(RLIMIT.STACK, STACK_SOFT, UNLIMITED)
  set(RLIMIT.CORE, 0n, UNLIMITED)
  set(RLIMIT.AS, ADDRESSES, UNLIMITED)
  // The ceiling is as high as a program asks for, as Linux's is; the family holds what it was granted whatever it says.
  set(RLIMIT.NPROC, BigInt(LIMITS.processes), NPROC_CEILING)
  set(RLIMIT.NOFILE, BigInt(LIMITS.descriptors), BigInt(LIMITS.descriptorsHard))
  set(RLIMIT.MEMLOCK, 8n << 20n)
  set(RLIMIT.SIGPENDING, 1024n)
  set(RLIMIT.MSGQUEUE, 819_200n)
  set(RLIMIT.NICE, 0n)
  set(RLIMIT.RTPRIO, 0n)
  return all
}

export interface Attributes {
  /** The name `prctl(PR_SET_NAME)` of the first thread set, or the program's file name. */
  name: string
  parentDeathSignal: number
  subreaper: boolean
  dumpable: number
  keepCapabilities: number
  noNewPrivileges: number
  timerSlack: number
  hugePagesOff: number
  nice: number
  policy: number
  /** The processors it may run on; undefined for all of them. */
  affinity: ReadonlySet<number> | undefined
  ioPriority: number
  persona: number
  limits: Limit[]
  /** Milliseconds of processor time (`../../cpu-time.ts`), as last read; final once the process has ended. */
  cpuMs: number
  /** What ended children that were waited for spent, and the largest memory of one. */
  childCpuMs: number
  childMaxKb: number
  /** Seconds of processor time past the soft limit at which SIGXCPU was last sent. */
  cpuWarned: number
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).slice(0, 15)

/** `parent` is what is inherited; `name` stays the parent's after a fork alone, a program started anew taking its own. */
export function createAttributes (path: string, parent: Attributes | undefined, forked: boolean): Attributes {
  return {
    name: (forked ? parent?.name : undefined) ?? nameOf(path),
    parentDeathSignal: 0,
    subreaper: false,
    dumpable: parent?.dumpable ?? 1,
    keepCapabilities: parent?.keepCapabilities ?? 0,
    noNewPrivileges: parent?.noNewPrivileges ?? 0,
    timerSlack: parent?.timerSlack ?? 50_000,
    hugePagesOff: parent?.hugePagesOff ?? 0,
    nice: parent?.nice ?? 0,
    policy: parent?.policy ?? 0,
    affinity: parent?.affinity,
    ioPriority: parent?.ioPriority ?? 0,
    persona: parent?.persona ?? 0,
    limits: parent?.limits.slice() ?? defaults(),
    cpuMs: 0,
    childCpuMs: 0,
    childMaxKb: 0,
    cpuWarned: -1
  }
}

export function attributesForExec (attributes: Attributes, path: string): void {
  attributes.name = nameOf(path)
  attributes.dumpable = 1
  attributes.keepCapabilities = 0
}
