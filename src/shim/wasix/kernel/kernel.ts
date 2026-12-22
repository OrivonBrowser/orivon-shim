// The kernel of one family of programs: it starts and ends their processes and threads, reads each call a thread writes
// in its channel, hands it to the function that answers it, and stores the answer. It never blocks: many calls are open
// at once. A program's end is a flag its threads see, a call answered, and a Worker given back or terminated.

import { toErrno } from '../../wasi/host.js'
import { createWarnOnce } from '../../warn-once.js'
import { canWaitAsync, createChannel, Flag, KernelChannel, type PendingCall } from '../channel.js'
import type { Entry, FromGuest } from '../messages.js'
import { Gone, waitFor } from './call.js'
import { callTable } from './calls/index.js'
import { Descriptors } from './descriptors.js'
import { E, fail } from './errno.js'
import { LEAVE_MS, LIMITS, REWAKE_MS } from './limits.js'
import { createMemory, KernelProcess, KernelThread } from './process.js'
import { findProgram } from './programs/index.js'
import { familyNet } from './sockets/family.js'
import { providers } from './providers.js'
import { Reclaimer } from './reclaim.js'
import { answered } from './vfs/fresh.js'
import { vfsFor } from './vfs/index.js'
import { deliver, SIGABRT, SIGCHLD, SIGKILL } from './signals.js'
import { InputStream, OutputStream } from './stream.js'
import { WorkerPool } from './workers.js'
import { NEVER, type Call, type CallFunction, type ExitStatus, type Kernel, type KernelOptions, type NewProcess, type OpenFile, type Process, type Program, type Thread } from './types.js'

/** A kernel as whoever started it holds it. */
export interface RunningKernel extends Kernel {
  /** Resolves once the first program has ended: what it wrote is with the site by then, taken or not. */
  readonly ended: Promise<ExitStatus>
  /** Starts the first program, with the site's input and output as its descriptors 0 to 2 and the folders after them. */
  run (program: Program, args: readonly string[], env: readonly string[], cwd: string): Process
  /** Ends every program now, as if the first one had been killed. */
  close (): void
}

/** The most times a thread's next call is taken without giving other work a turn. */
const CALLS_BEFORE_A_TURN = 16

/** A thread whose end has been told and whose Worker has not yet said that it left. */
interface Leaving {
  readonly timer: ReturnType<typeof setTimeout>
  readonly rewake: ReturnType<typeof setInterval>
}

class FamilyKernel implements RunningKernel {
  readonly options: KernelOptions
  readonly processes = new Map<number, Process>()
  readonly ended: Promise<ExitStatus>
  readonly #calls: ReadonlyMap<string, CallFunction> = callTable()
  readonly #pool: WorkerPool
  readonly #reclaimer = new Reclaimer()
  /** Stands for the memory of an ended process that still has to be waited for. */
  #empty: WebAssembly.Memory | undefined
  readonly #warnOnce = createWarnOnce('orivon WASIX host')
  readonly #leaving = new Map<KernelThread, Leaving>()
  /** The files of ended processes, still being closed. */
  readonly #closing = new Set<Promise<void>>()
  readonly #outputs: OpenFile[] = []
  #settle: (status: ExitStatus) => void = () => {}
  /** True where each thread's bell is waited on; a message is what rings elsewhere. */
  readonly #waits = canWaitAsync()
  readonly #turns: Array<() => void> = []
  #turn: MessageChannel | undefined
  #nextId: number
  #first: Process | undefined
  #threadCount = 0
  #over = false

  constructor (options: KernelOptions) {
    this.options = options
    this.#nextId = Number.isInteger(options.pid) && options.pid > 0 ? options.pid : 1
    this.ended = new Promise((resolve) => { this.#settle = resolve })
    this.#pool = new WorkerPool(options.createWorker)
  }

  run (program: Program, args: readonly string[], env: readonly string[], cwd: string): Process {
    const standard = providers.standardFiles?.(this) ?? {
      input: new InputStream(this.options.input),
      output: new OutputStream(this.options.output),
      error: new OutputStream(this.options.errors)
    }
    const fds = new Descriptors()
    for (const file of [standard.input, standard.output, standard.error]) fds.add(file)
    this.#outputs.push(standard.output, standard.error)
    for (const { name, file } of providers.preopens?.(this, cwd) ?? []) fds.add(file, { preopenName: name })
    return this.startProcess({ program, args, env, cwd, fds, parent: undefined })
  }

  startProcess (start: NewProcess): Process {
    if (this.#over || start.parent?.status !== undefined) throw new Gone()
    let memory: WebAssembly.Memory
    try {
      if (this.processes.size >= LIMITS.processes || this.#threadCount >= LIMITS.threads) throw fail(E.AGAIN)
      memory = start.memory ?? createMemory(start.program, this.options.wasm)
    } catch (error) {
      // A child that never starts holds none of its maker's files: a pipe end kept here would never be seen closed.
      void start.fds.closeAll()
      throw error
    }
    const process = new KernelProcess(this.#nextId++, start, memory)
    this.processes.set(process.pid, process)
    this.#first ??= process
    start.parent?.children.add(process)
    if (start.threadless !== true) {
      try {
        this.#addThread(process, start.entry ?? { kind: 'main' }, process.pid)
      } catch (error) {
        this.processes.delete(process.pid)
        start.parent?.children.delete(process)
        if (this.#first === process) this.#first = undefined
        void start.fds.closeAll()
        throw error
      }
    }
    return process
  }

  startThread (process: Process, entry: Entry): Thread {
    if (process.status !== undefined) throw new Gone()
    if (this.#threadCount >= LIMITS.threads) throw fail(E.AGAIN)
    return this.#addThread(process, entry, this.#nextId++)
  }

  #addThread (process: Process, entry: Entry, tid: number): KernelThread {
    let buffer: SharedArrayBuffer
    let thread!: KernelThread
    let worker: ReturnType<WorkerPool['take']>
    try {
      buffer = createChannel()
      worker = this.#pool.take((message) => { this.#hear(thread, message) }, (message) => { this.#crashed(thread, message, '') })
    } catch {
      // No memory or no Worker for another thread.
      throw fail(E.AGAIN)
    }
    thread = new KernelThread(tid, process, new KernelChannel(buffer), worker, entry)
    process.threads.set(tid, thread)
    this.#threadCount++
    this.#reclaimer.ran(thread.raw, worker)
    worker.postMessage({
      type: 'run',
      module: process.program.module,
      info: process.program.info,
      memory: process.rawMemory,
      channel: buffer,
      pid: process.pid,
      tid,
      entry,
      libraries: process.libraries,
      clockOffsets: (process as KernelProcess).clockOffsets,
      startedAt: (process as KernelProcess).startedAt,
      ...(this.#waits ? {} : { ringByMessage: true })
    })
    if (this.#waits) this.#listen(thread)
    return thread
  }

  /** Serves each call the thread writes, until the thread ends. */
  #listen (thread: KernelThread): void {
    let served = 0
    const next = (): void => {
      for (let taken = 0; !thread.ended; taken++) {
        const { bell } = thread.channel
        if (bell !== served) {
          served = bell
          this.#serve(thread)
          if (thread.ended) return
        }
        const rung = thread.channel.nextBell(served)
        if (rung !== undefined) { void rung.then(next); return }
        if (taken >= CALLS_BEFORE_A_TURN) { this.#later(next); return }
      }
    }
    next()
  }

  /** Runs `work` after what waits now has had its turn. */
  #later (work: () => void): void {
    if (this.#turn === undefined) {
      this.#turn = new MessageChannel()
      this.#turn.port1.onmessage = () => { this.#turns.shift()?.() }
    }
    this.#turns.push(work)
    this.#turn.port2.postMessage(0)
  }

  #hear (thread: KernelThread, message: FromGuest): void {
    if (message.type === 'call') { this.#serve(thread); return }
    if (message.type !== 'idle') return
    if (!thread.ended) {
      if (message.trap !== undefined) { this.#crashed(thread, message.trap.message, message.trap.stack); return }
      // Left on purpose with nothing to tell, so the thread is over.
      this.endThread(thread)
    }
    const leaving = this.#leaving.get(thread)
    if (leaving === undefined) return
    this.#stopWaking(thread, leaving)
    this.#pool.give(thread.worker)
  }

  /** A trap, or a Worker that failed: the program ends as one that aborted, saying why on its stderr. */
  #crashed (thread: KernelThread, message: string, stack: string): void {
    const { process } = thread
    if (process.status !== undefined) return
    const error = process.fds.get(2)?.file
    const text = new TextEncoder().encode(`${stack === '' ? message : stack}\n`)
    // The program ends here, so no thread of it waits for the site to take this.
    if (error?.post !== undefined) void error.post(text)
    else if (error !== undefined) error.write(this.#callOf(thread), text).catch(() => {})
    else void Promise.resolve(this.options.errors(text)).catch(() => {})
    this.endProcess(process, { signal: SIGABRT })
  }

  #callOf (thread: KernelThread): Call {
    return {
      kernel: this,
      // A thread borrowed by a child that has not yet left it (vfork) answers as that child, in the memory they share.
      process: thread.borrowed ?? thread.process,
      fds: (thread.borrowed ?? thread.process).fds,
      thread,
      memory: thread.process.memory,
      wait: async (sources, check, options) => await waitFor(thread, sources, check, options)
    }
  }

  #serve (thread: KernelThread): void {
    const pending = thread.channel.read()
    if (pending === undefined) return
    if (thread.ended) { thread.channel.answer(E.INTR); return }
    const answerer = this.#calls.get(pending.name)
    const settle = (result: number | typeof NEVER): void => {
      this.options.trace?.(describe(thread, pending, result))
      // A thread that ended meanwhile has been answered by its end.
      if (result !== NEVER && !thread.ended) {
        answered(vfsFor(this).fresh, this.#callOf(thread), pending.name, pending.args, result)
        thread.channel.answer(result)
      }
    }
    if (answerer === undefined) {
      this.#warnOnce(pending.name, 'nothing here answers it, so it fails with ENOSYS')
      settle(E.NOSYS)
      return
    }
    try {
      const result = answerer(this.#callOf(thread), ...pending.args as never[])
      if (result instanceof Promise) result.then(settle, (error) => { settle(this.#errnoOf(error)) })
      else settle(result)
    } catch (error) {
      settle(this.#errnoOf(error))
    }
  }

  #errnoOf (error: unknown): number | typeof NEVER {
    if (error instanceof Gone) return NEVER
    // A pointer or length that leaves the program's memory.
    if (error instanceof RangeError) return E.MEMVIOLATION
    try {
      return toErrno(error)
    } catch {
      console.error('orivon WASIX host: a call failed with no errno', error)
      return E.IO
    }
  }

  endThread (thread: Thread): void {
    const own = thread as KernelThread
    if (own.ended) return
    this.#stop(own)
    own.changed()
    if (own.process.threads.size === 0) this.endProcess(own.process, { code: 0 })
  }

  /** Tells a thread it is over and takes it from its process; its Worker comes back when it says it has left. */
  #stop (thread: KernelThread): void {
    thread.ended = true
    thread.process.threads.delete(thread.tid)
    thread.channel.raiseFlag(Flag.END)
    thread.channel.stopListening()
    for (const abort of [...thread.waits]) abort(new Gone())
    if (thread.channel.read() !== undefined) thread.channel.answer(E.INTR)
    const memory = thread.process.rawMemory
    const wake = (): void => {
      const address = thread.channel.futex
      if (address !== undefined && address % 4 === 0 && address < memory.buffer.byteLength) Atomics.notify(new Int32Array(memory.buffer), address / 4)
    }
    wake()
    this.#leaving.set(thread, {
      rewake: setInterval(wake, REWAKE_MS),
      // A thread that only computes never asks: its Worker is ended.
      timer: setTimeout(() => {
        const leaving = this.#leaving.get(thread)
        if (leaving !== undefined) this.#stopWaking(thread, leaving)
        this.#pool.drop(thread.worker)
      }, LEAVE_MS)
    })
  }

  #stopWaking (thread: KernelThread, leaving: Leaving): void {
    clearTimeout(leaving.timer)
    clearInterval(leaving.rewake)
    this.#leaving.delete(thread)
    // Counted until its Worker is given back or ended, so that a program cannot pile up Workers that are still leaving.
    this.#threadCount--
    this.#release(thread.raw)
  }

  /** Gives a memory back once no thread is on it and no program that goes on has it. */
  #release (memory: WebAssembly.Memory): void {
    for (const thread of this.#leaving.keys()) if (thread.raw === memory) return
    for (const process of this.processes.values()) if (process.status === undefined && process.rawMemory === memory) return
    // One that has ended and not been waited for would hold it.
    for (const process of this.processes.values()) {
      if (process.rawMemory === memory) process.rawMemory = this.#empty ??= new this.options.wasm.Memory({ initial: 0, maximum: 0, shared: true })
    }
    this.#reclaimer.ended(memory)
  }

  endProcess (process: Process, status: ExitStatus): void {
    const own = process as KernelProcess
    if (own.status !== undefined) return
    own.status = status
    const threads = [...own.threads.values()] as KernelThread[]
    for (const thread of threads) this.#stop(thread)
    this.#runCleanups(own)
    const closing = own.fds.closeAll()
    this.#closing.add(closing)
    void closing.finally(() => { this.#closing.delete(closing) })
    for (const child of own.children) {
      child.parent = undefined
      if (child.status !== undefined) this.processes.delete(child.pid)
    }
    own.children.clear()
    if (own.parent === undefined) this.processes.delete(own.pid)
    for (const thread of threads) thread.changed()
    own.changed()
    const parent = own.parent as KernelProcess | undefined
    parent?.changed()
    // After the waits have heard: a parent in waitpid takes the child rather than the signal's EINTR.
    if (parent !== undefined) this.sendSignal(parent, SIGCHLD)
    if (own === this.#first) void this.#finish(status)
  }

  collect (process: Process): void {
    if (process.status === undefined) return
    process.parent?.children.delete(process)
    this.processes.delete(process.pid)
    // Another thread waiting for the same child learns that it is gone.
    ;(process.parent as KernelProcess | undefined)?.changed()
  }

  #runCleanups (process: Process): void {
    const cleanups = [...process.cleanups]
    process.cleanups.clear()
    for (const cleanup of cleanups) {
      try { cleanup() } catch (error) { console.error('orivon WASIX host: a cleanup failed', error) }
    }
  }

  async #finish (status: ExitStatus): Promise<void> {
    this.#over = true
    for (const process of [...this.processes.values()]) this.endProcess(process, { signal: SIGKILL })
    await Promise.allSettled(this.#closing)
    // The end is told only once the sockets' bytes are out: whoever hears it closes their handles.
    await familyNet(this).flushed()
    for (const file of this.#outputs) file.flush?.()
    for (const [thread, leaving] of this.#leaving) this.#stopWaking(thread, leaving)
    this.#pool.close()
    this.#turn?.port1.close()
    this.#settle(status)
  }

  close (): void {
    if (this.#first === undefined) {
      this.#pool.close()
      return
    }
    this.endProcess(this.#first, { signal: SIGKILL })
  }

  async replaceProgram (process: Process, program: Program, args: readonly string[], env: readonly string[]): Promise<void> {
    const own = process as KernelProcess
    if (own.status !== undefined) throw new Gone()
    const memory = createMemory(program, this.options.wasm)
    // A signal stays pending across exec, and one that comes now meets the default action, which is what the new
    // program starts with: so what no thread took is sent again to it.
    const pending = new Set<number>()
    for (const thread of [...own.threads.values()] as KernelThread[]) {
      for (const signal of thread.channel.untakenSignals()) pending.add(signal)
      this.#stop(thread)
    }
    own.signals.handled = false
    this.#runCleanups(own)
    // The new program gets a table of its own: a call of the old one still under way holds the old, which closes for good.
    const before = own.fds
    own.fds = before.copy()
    void before.closeAll()
    await own.fds.closeForExec()
    if (own.status !== undefined) return
    const old = own.rawMemory
    own.program = program
    own.args = args
    own.env = env
    own.libraries = []
    own.rawMemory = memory
    own.startedAt = Date.now()
    this.#release(old)
    try {
      this.#addThread(own, { kind: 'main' }, own.pid)
    } catch {
      // The old program is gone and the new one has no thread: the process cannot go on.
      this.endProcess(own, { signal: SIGKILL })
    }
    for (const signal of pending) this.sendSignal(own, signal)
  }

  sendSignal (process: Process, signal: number, thread?: Thread): void {
    // A signal is news a program may act on without asking for anything.
    vfsFor(this).fresh.heard()
    deliver(this, process, signal, thread)
  }

  async loadProgram (name: string, options: { readonly cwd: string, readonly searchPath?: string | undefined, readonly args: readonly string[], readonly call?: Call | undefined }): ReturnType<Kernel['loadProgram']> {
    return await findProgram(this, name, options)
  }
}

function describe (thread: KernelThread, pending: PendingCall, result: number | typeof NEVER): string {
  return `[${thread.process.pid}:${thread.tid}] ${pending.name}(${pending.args.map(String).join(', ')}) = ${result === NEVER ? 'never' : String(result)}`
}

export function createKernel (options: KernelOptions): RunningKernel {
  return new FamilyKernel(options)
}
