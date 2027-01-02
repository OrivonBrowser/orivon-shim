// A process and its threads, as the kernel holds them.

import type { Sleep } from './call.js'
import type { Asked } from './stall/watch.js'
import { CLOCK_WORDS } from '../clock-words.js'
import { CpuTimes, createCpuTimes, sharedNow } from '../cpu-time.js'
import { GuestMemory } from '../../wasi/memory.js'
import { USER } from '../../user.js'
import { ARENA_IMPORT, OWN_PAGES } from '../arena/layout.js'
import type { KernelChannel } from '../channel.js'
import type { Entry, GuestWorker, PlacedLibrary } from '../messages.js'
import { stepsAhead } from '../memory-size.js'
import { Changes } from './changes.js'
import type { Waiter } from './call.js'
import { E, fail } from './errno.js'
import { withOwnPwd } from './pwd.js'
import { createAttributes, type Attributes } from './jobs/attributes.js'
import { createJob, type Job } from './jobs/state.js'
import type { Copies } from './shared/copies.js'
import type { Followed } from './shared/followed.js'
import { notAProgram } from './programs/compile.js'
import type { Credentials, DescriptorTable, ExitStatus, NewProcess, Process, ProcessSignals, Program, Thread } from './types.js'

function firstCredentials (): Credentials {
  const { uid, gid } = USER
  return { uid, euid: uid, suid: uid, gid, egid: gid, sgid: gid, groups: [gid] }
}

export interface SpawnAttributes { readonly flags: number, readonly pgroup: number, readonly mask: number }

/** Addresses in a program's memory, from its first byte to the one after its last. */
export interface TextBlock {
  readonly start: number
  readonly end: number
}

export class KernelProcess extends Changes implements Process {
  readonly pid: number
  parent: Process | undefined
  readonly children = new Set<Process>()
  program: Program
  args: readonly string[]
  env: readonly string[]
  cwd: string
  /** The folder removed while it was the working one: the process has none to name until it takes another. */
  cwdRemoved: string | undefined
  /** Where the program's library is to be told that its folder was renamed, as an address; it keeps the name itself. */
  cwdMoved: number | undefined
  /** What its reads and writes of open files were and moved, for `/proc/<pid>/io`. */
  readonly io = { reads: 0, readBytes: 0, writes: 0, writtenBytes: 0 }
  /** Where the program's arguments and environment were written, once it has asked for them: what it writes there is what `/proc` reads. */
  startText: { args?: TextBlock, env?: TextBlock } = {}
  fds: DescriptorTable
  readonly credentials: Credentials
  umask: number
  /** A new one for each program the process runs: a call keeps the one it began with. */
  memory!: GuestMemory
  #raw!: WebAssembly.Memory
  readonly threads = new Map<number, Thread>()
  /** The last trap of its own that it was given a signal for. */
  fault: string | undefined
  libraries: PlacedLibrary[] = []
  readonly signals: ProcessSignals
  status: ExitStatus | undefined = undefined
  /** The calls of its threads that are not done. A killed program's file calls still run, so its end is told after them. */
  readonly underway = new Set<Promise<unknown>>()
  /** It has ended and its parent is not to hear yet: `underway` is not empty. */
  settling = false
  readonly cleanups = new Set<() => void>()
  copies: Copies | undefined = undefined
  followed: Followed | undefined = undefined
  /** On the steady clock, as its age is asked for by that; `exec` leaves it as it is. */
  readonly startedAt = sharedNow()
  readonly job: Job
  readonly attributes: Attributes
  /** What `clock_time_set` added to each clock; a child starts with its parent's. */
  readonly clockOffsets = new SharedArrayBuffer(CLOCK_WORDS * BigInt64Array.BYTES_PER_ELEMENT)
  readonly cpuTable = createCpuTimes()
  readonly cpu = new CpuTimes(this.cpuTable)

  constructor (pid: number, start: NewProcess, memory: WebAssembly.Memory) {
    super()
    this.pid = pid
    this.parent = start.parent
    this.program = start.program
    this.args = start.args
    this.env = start.memory === undefined ? withOwnPwd(start.env, start.cwd) : start.env
    this.cwd = start.cwd
    this.fds = start.fds
    this.rawMemory = memory
    const parent = start.parent instanceof KernelProcess ? start.parent : undefined
    this.credentials = parent === undefined ? firstCredentials() : { ...parent.credentials }
    this.umask = parent?.umask ?? 0o022
    // A child of one whose working folder is gone has none either.
    if (parent?.cwdRemoved === start.cwd) this.cwdRemoved = start.cwd
    if (start.parent instanceof KernelProcess) new Uint8Array(this.clockOffsets).set(new Uint8Array(start.parent.clockOffsets))
    this.signals = { handled: false, ignored: new Set(start.ignoredSignals) }
    this.libraries = start.libraries ?? []
    this.job = createJob(pid, parent?.job)
    this.attributes = createAttributes(start.program.script ?? start.program.path, parent?.attributes, start.memory !== undefined || start.threadless === true)
  }

  get session (): number { return this.job.sid }
  get group (): number { return this.job.pgid }

  get rawMemory (): WebAssembly.Memory { return this.#raw }
  set rawMemory (memory: WebAssembly.Memory) {
    this.#raw = memory
    this.memory = new GuestMemory()
    this.memory.bind(memory)
    this.cwdMoved = undefined
    this.startText = {}
  }

  /** A rename took the working folder, or one above it, to another name: the process goes with it. */
  followFolder (moved: (path: string) => string): void {
    const next = moved(this.cwd)
    if (next === this.cwd) return
    if (this.cwdRemoved === this.cwd) this.cwdRemoved = next
    this.cwd = next
    if (this.cwdMoved !== undefined) this.memory.u32(this.cwdMoved, 1)
  }
}

export class KernelThread extends Changes implements Thread, Waiter {
  readonly tid: number
  readonly process: Process
  readonly channel: KernelChannel
  readonly worker: GuestWorker
  readonly entry: Entry
  /** The memory this thread was started over, which `exec` may since have replaced in its process. */
  readonly raw: WebAssembly.Memory
  ended = false
  /** How many of the lines it has said (channel.ts) the kernel has heard. */
  heard = 0
  /** What `posix_spawn` asked of the child the thread is about to start. */
  spawn: SpawnAttributes | undefined
  /** The processors a thread other than the first was given, each its own; the first thread's are its process's. */
  affinity: { readonly set: ReadonlySet<number> | undefined } | undefined
  /** What `prctl` or `pthread_setname_np` named it. */
  name: string | undefined
  /** Its row in the program's table of processor time. */
  readonly cpuSlot: number
  borrowed: Process | undefined = undefined
  readonly waits = new Set<(reason: Error) => void>()
  /** Kept only while a stall is watched for (stall/watch.ts). */
  sleeps: Set<Sleep> | undefined
  asked: Asked | undefined

  constructor (tid: number, process: Process, channel: KernelChannel, worker: GuestWorker, entry: Entry) {
    super()
    this.tid = tid
    this.process = process
    this.channel = channel
    this.worker = worker
    this.entry = entry
    this.raw = process.rawMemory
    this.cpuSlot = (process as KernelProcess).cpu.claim()
  }

  get waiting (): boolean {
    return this.waits.size > 0 || this.channel.futex !== undefined
  }

  interrupt (): boolean {
    const waiting = [...this.waits]
    for (const abort of waiting) abort(fail(E.INTR))
    return waiting.length > 0
  }
}

/**
 * The most pages of a program's memory: it stops below the arena where the program has it, or may come to have it at a
 * shared mapping (it can fork, so it has a stack to unwind).
 */
export function maximumFor (program: Program, declared: number | undefined): number {
  const shares = program.info.imports.some((entry) => entry.name === ARENA_IMPORT.name || entry.name === 'proc_fork')
  return Math.min(declared ?? 65536, shares ? OWN_PAGES : 65536)
}

/** The pages its memory begins with. */
export function pagesOf (program: Program): number {
  const imported = program.info.imports.find((entry) => entry.kind === 'memory')
  return imported?.kind === 'memory' ? imported.limits.minimum : 0
}

/** The memory a program imports (compile.ts makes one it defines into an import), made to its limits. */
export function createMemory (program: Program, wasm: typeof WebAssembly): WebAssembly.Memory {
  const imported = program.info.imports.find((entry) => entry.kind === 'memory')
  if (imported === undefined || imported.kind !== 'memory' || !imported.limits.shared) throw notAProgram('the program has no memory for its calls to read')
  const { minimum, maximum } = imported.limits
  try {
    const memory = new wasm.Memory({ initial: minimum, maximum: maximumFor(program, maximum), shared: true })
    stepsAhead(memory, program.info)
    return memory
  } catch {
    throw fail(E.NOMEM)
  }
}
