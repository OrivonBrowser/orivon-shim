// A process and its threads, as the kernel holds them.

import { GuestMemory } from '../../wasi/memory.js'
import type { KernelChannel } from '../channel.js'
import type { Entry, GuestWorker, PlacedLibrary } from '../messages.js'
import { Changes } from './changes.js'
import type { Waiter } from './call.js'
import { E, fail } from './errno.js'
import { notAProgram } from './programs/compile.js'
import type { DescriptorTable, ExitStatus, NewProcess, Process, ProcessSignals, Program, Thread } from './types.js'

export class KernelProcess extends Changes implements Process {
  readonly pid: number
  parent: Process | undefined
  readonly children = new Set<Process>()
  program: Program
  args: readonly string[]
  env: readonly string[]
  cwd: string
  fds: DescriptorTable
  /** A new one for each program the process runs: a call keeps the one it began with. */
  memory!: GuestMemory
  #raw!: WebAssembly.Memory
  readonly threads = new Map<number, Thread>()
  libraries: PlacedLibrary[] = []
  readonly signals: ProcessSignals
  status: ExitStatus | undefined = undefined
  readonly cleanups = new Set<() => void>()
  startedAt = Date.now()
  /** What `clock_time_set` added to each clock; a child starts with its parent's. */
  readonly clockOffsets = new SharedArrayBuffer(4 * BigInt64Array.BYTES_PER_ELEMENT)

  constructor (pid: number, start: NewProcess, memory: WebAssembly.Memory) {
    super()
    this.pid = pid
    this.parent = start.parent
    this.program = start.program
    this.args = start.args
    this.env = start.env
    this.cwd = start.cwd
    this.fds = start.fds
    this.rawMemory = memory
    if (start.parent instanceof KernelProcess) new Uint8Array(this.clockOffsets).set(new Uint8Array(start.parent.clockOffsets))
    this.signals = { handled: false, ignored: new Set(start.ignoredSignals) }
  }

  get rawMemory (): WebAssembly.Memory { return this.#raw }
  set rawMemory (memory: WebAssembly.Memory) {
    this.#raw = memory
    this.memory = new GuestMemory()
    this.memory.bind(memory)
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
  borrowed: Process | undefined = undefined
  readonly waits = new Set<(reason: Error) => void>()

  constructor (tid: number, process: Process, channel: KernelChannel, worker: GuestWorker, entry: Entry) {
    super()
    this.tid = tid
    this.process = process
    this.channel = channel
    this.worker = worker
    this.entry = entry
    this.raw = process.rawMemory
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

/** The memory a program imports (compile.ts makes one it defines into an import), made to its limits. */
export function createMemory (program: Program, wasm: typeof WebAssembly): WebAssembly.Memory {
  const imported = program.info.imports.find((entry) => entry.kind === 'memory')
  if (imported === undefined || imported.kind !== 'memory' || !imported.limits.shared) throw notAProgram('the program has no memory for its calls to read')
  const { minimum, maximum } = imported.limits
  try {
    return new wasm.Memory({ initial: minimum, maximum: maximum ?? 65536, shared: true })
  } catch {
    throw fail(E.NOMEM)
  }
}
