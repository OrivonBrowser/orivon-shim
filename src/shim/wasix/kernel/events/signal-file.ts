// signalfd: a descriptor that reads the queued signals of its set. A program blocks the set first, as Linux requires, so
// that a signal waits in the queue (../signal-state.ts) instead of running a handler.

import { Filetype } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import { callerSignals, dequeue, processSignals, queuedSet, threadSignals, type SignalInfo } from '../signal-state.js'
import type { Call, Kernel, Process, Readiness } from '../types.js'
import { IDLE, KernelFile, NONBLOCK, RIGHT } from '../waiting/open-file.js'

/** `struct signalfd_siginfo`, 128 bytes. */
const INFO = 128
const SIGCHLD = 17

const files = new WeakMap<Kernel, Set<SignalFile>>()

const queuedFor = (process: Process): bigint => queuedSet(processSignals(process).queue, ...[...process.threads.values()].map((thread) => threadSignals(thread).queue))

const holds = (process: Process, file: SignalFile): boolean => [...process.fds.entries()].some(([, descriptor]) => descriptor.file === file)

export class SignalFile extends KernelFile {
  readonly kind = 'event' as const
  readonly seeksNowhere = true
  readonly filetype = Filetype.UNKNOWN
  #edge = 0

  constructor (private readonly kernel: Kernel, private readonly maker: Process, public mask: bigint, nonBlocking: boolean) {
    super(RIGHT.FD_READ | RIGHT.FD_WRITE | RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS, nonBlocking ? NONBLOCK : 0)
    let all = files.get(kernel)
    if (all === undefined) files.set(kernel, all = new Set())
    all.add(this)
  }

  wants (signal: number): boolean {
    return (this.mask >> BigInt(signal - 1) & 1n) !== 0n
  }

  stir (): void {
    this.#edge++
    this.changed()
  }

  /** Of whoever made it, or of any process that holds it now. */
  readiness (): Readiness {
    const readable = [...this.kernel.processes.values()].some((process) => (queuedFor(process) & this.mask) !== 0n && (process === this.maker || holds(process, this)))
    return { ...IDLE, readable, available: readable ? INFO : 0, inputEdge: this.#edge }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max < INFO) throw fail(E.INVAL)
    return await call.wait([this], () => {
      const own = callerSignals(call.thread).queue
      const shared = processSignals(call.process).queue
      const taken: SignalInfo[] = []
      while (taken.length < Math.floor(max / INFO)) {
        const next = dequeue(own, this.mask) ?? dequeue(shared, this.mask)
        if (next === undefined) break
        taken.push(next)
      }
      if (taken.length === 0) {
        if (this.nonBlocking) throw fail(E.AGAIN)
        return undefined
      }
      const bytes = new Uint8Array(taken.length * INFO)
      const view = new DataView(bytes.buffer)
      taken.forEach((info, index) => {
        const at = index * INFO
        view.setUint32(at, info.signal, true)
        view.setInt32(at + 8, info.code, true)
        view.setUint32(at + 12, info.pid ?? 0, true)
        view.setUint32(at + 16, info.uid ?? 0, true)
        view.setInt32(at + 20, info.fd ?? 0, true)
        view.setUint32(at + 24, info.timer ?? 0, true)
        view.setUint32(at + 28, info.band ?? 0, true)
        view.setUint32(at + 32, info.overrun ?? 0, true)
        // SIGCHLD's value is `ssi_status`; a queued signal's is `ssi_int` and `ssi_ptr`.
        if (info.signal === SIGCHLD) view.setInt32(at + 40, info.value ?? 0, true)
        else {
          view.setInt32(at + 44, info.value ?? 0, true)
          view.setUint32(at + 48, (info.value ?? 0) >>> 0, true)
        }
      })
      return bytes
    }) as Uint8Array
  }

  async write (): Promise<number> {
    throw fail(E.INVAL)
  }

  override release (): void {
    files.get(this.kernel)?.delete(this)
  }
}

/** Has the descriptors that read `signal` look again. */
export function stirSignalFiles (kernel: Kernel, signal: number): void {
  for (const file of files.get(kernel) ?? []) if (file.wants(signal)) file.stir()
}
