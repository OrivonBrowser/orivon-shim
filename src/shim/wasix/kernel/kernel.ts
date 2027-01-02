// The kernel of one family of programs: it starts and ends their processes and threads, reads each call a thread writes
// in its channel, hands it to the function that answers it, and stores the answer. It never blocks: many calls are open
// at once. A program's end is a flag its threads see, a call answered, and a Worker given back or terminated.

import { setStarted } from '../clock-words.js'
import { latestWords } from '../latest-time.js'
import { stallReport } from './stall/report.js'
import { stallWatch, type StallWatch } from './stall/watch.js'
import { NPROC_CEILING, RLIMIT, UNLIMITED } from './jobs/attributes.js'
import { toErrno } from '../../wasi/host.js'
import { NullPointer } from '../../wasi/memory.js'
import { createWarnOnce } from '../../warn-once.js'
import { canWaitAsync, createChannel, Flag, KernelChannel, type PendingCall, type PostedWrite } from '../channel.js'
import { programFoldersAnywhere } from './programs/served.js'
import type { Entry, FromGuest, RunMessage } from '../messages.js'
import { bytesHeld } from '../memory-size.js'
import { infoForThread } from '../module-info.js'
import { WASIX } from '../abi.js'
import { Gone, waitFor } from './call.js'
import { withOwnPwd } from './pwd.js'
import { Changes } from './changes.js'
import { callTable } from './calls/index.js'
import { recordFor } from './calls/libraries.js'
import { Departures } from './departures.js'
import { Descriptors, onReleased } from './descriptors.js'
import { ARENA } from '../arena/layout.js'
import { PostedWrites, SharedReads } from '../shared-reads.js'
import { wakeFutex } from './shared/futex.js'
import { arenaFor } from './shared/arena.js'
import { mappingsFor } from './shared/mappings.js'
import { usesArena } from './shared/program.js'
import { E, fail } from './errno.js'
import { FineClock } from './fine-clock.js'
import { IPC_FD } from '../ipc-descriptor.js'
import { createProgramIpc, type ProgramIpc } from './ipc.js'
import { LEAVE_MS, REWAKE_MS, TERMINATE_MS, type Resources, UNDECLARED } from './limits.js'
import { tellCeiling, tellResource, threadCeiling } from './family-resources.js'
import { createMemory, pagesOf, KernelProcess, KernelThread } from './process.js'
import { findProgram, nameProgram } from './programs/index.js'
import { keepUsed } from './jobs/usage.js'
import { holdOrigin } from './vfs/started-from.js'
import { familyNet } from './sockets/family.js'
import { providers } from './providers.js'
import { Reclaimer } from './reclaim.js'
import { Holdings } from './holdings.js'
import { TabShare } from '../tab-share.js'
import { answered, begins } from './vfs/fresh.js'
import { namesTurn } from './vfs/seen.js'
import { flushRecords } from '../../fs/records.js'
import { vfsFor, vfsOf } from './vfs/index.js'
import { stopTimers } from './posix-timers.js'
import { callerSignals, CLD_DUMPED, CLD_EXITED, CLD_KILLED, enqueue, processSignals, threadSignals, type SignalInfo, SI_USER } from './signal-state.js'
import { dumpsCore } from './jobs/wait.js'
import { signalName } from '../signal-names.js'
import { deliver, handOn, SIGABRT, SIGCHLD, SIGKILL, SIGPIPE, leftUntaken, nudge } from './signals.js'
import { readyAt, takeEarly } from './early-signals.js'
import { hasOthers, parentGone } from './jobs/lifetime.js'
import { heldWhileStopped, ignoredNow } from './jobs/stop.js'
import { chargeTime, watchTime } from './jobs/limits.js'
import { jobForExec } from './jobs/state.js'
import { attributesForExec } from './jobs/attributes.js'
import { Order } from './site-output.js'
import { InputStream, OutputStream } from './stream.js'
import { bootTime, machineOf } from './vfs/made/machine.js'
import { zoneFile } from './vfs/made/zoneinfo.js'
import { sparesFor, WorkerPool } from './workers.js'
import { NEVER, type Call, type CallFunction, type ExitStatus, type Kernel, type KernelOptions, type NewProcess, type OpenFile, type Process, type Program, type Thread } from './types.js'
import { ipcEnded, ipcForked } from './ipc-objects/state.js'

/** A kernel as whoever started it holds it. */
export interface RunningKernel extends Kernel {
  /** Resolves once the first program has ended: what it wrote is with the site by then, taken or not. */
  readonly ended: Promise<ExitStatus>
  /** Resolves with the first program's end where programs it left run on, before `ended` does; never otherwise. */
  readonly left: Promise<ExitStatus>
  /** Starts the first program, with the site's input and output as its descriptors 0 to 2 and the folders after them. */
  run (program: Program, args: readonly string[], env: readonly string[], cwd: string, fresh?: WebAssembly.Memory): Process
  /** What each process and thread is in and waits for: how a stalled program is looked into. */
  report (): string
  /** The site reads this stream of the programs no more. */
  breakOutput (stream: 'stdout' | 'stderr'): void
  /** Ends every program now, the ones the first left running too. */
  close (): void
  /** The page's end of the first program's descriptor 3, once `run` was called on a kernel made with `ipc`. */
  readonly ipc: ProgramIpc | undefined
  /** Takes what the site declares, for a kernel made before it was read. */
  allow (resources: Resources): void
}

/** The signals a trap is: SIGILL, SIGABRT, SIGBUS, SIGFPE and SIGSEGV. */
const CRASHES: ReadonlySet<number> = new Set([4, SIGABRT, 7, 8, 11])
/** The most times a thread's next call is taken without giving other work a turn. */
const CALLS_BEFORE_A_TURN = 16
/** Stands for the memory of an ended process that still has to be waited for. No real one: programs end where none can be had. */
const NO_MEMORY = { buffer: new ArrayBuffer(0), grow: () => 0 } as unknown as WebAssembly.Memory

/** A thread whose end has been told and whose Worker has not yet said that it left. */
interface Leaving {
  readonly timer: ReturnType<typeof setTimeout>
  readonly rewake: ReturnType<typeof setInterval>
}

/** The longest the end of a program waits for what its threads have said: a message comes behind a call, which goes by shared memory, and is lost with its Worker. */
const HEARD_MS = 2000
/** The longest an ended program's parent waits for the calls it had open. */
const SETTLE_MS = 2000

class FamilyKernel implements RunningKernel {
  readonly options: KernelOptions
  readonly #clockLatest = latestWords()
  /** The ended threads of which a line is still to come. */
  readonly #unheard = new Map<KernelThread, { readonly heard: Promise<void>, readonly tell: () => void }>()
  readonly processes = new Map<number, Process>()
  readonly progress = new Changes()
  readonly fineClock = new FineClock(() => {
    let waits = 0
    for (const { threads } of this.processes.values()) for (const { channel } of threads.values()) waits += channel.shortWaits
    return waits
  })
  readonly ended: Promise<ExitStatus>
  readonly left: Promise<ExitStatus>
  #tellLeft: (status: ExitStatus) => void = () => {}
  readonly group: number
  readonly #calls: ReadonlyMap<string, CallFunction> = callTable()
  readonly #pool: WorkerPool
  readonly #reclaimer = new Reclaimer(() => this.#pool.share)
  /** What the family's memories take of the page's. */
  readonly #holdings: Holdings
  readonly #departures = new Departures()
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
  #nextTurn: MessagePort | undefined
  #nextId: number
  #first: Process | undefined
  #ipc: ProgramIpc | undefined
  /** The writes the family's threads posted. */
  readonly #writes = new PostedWrites()
  #stall: StallWatch | undefined
  #threadCount = 0
  #over = false
  #firstEnd: ExitStatus | undefined
  #killing = false

  #resources: Resources
  #mostThreads: number

  constructor (options: KernelOptions) {
    this.options = options
    this.#resources = options.resources ?? UNDECLARED
    this.#mostThreads = Math.min(this.#resources.threads, threadCeiling())
    this.#nextId = Number.isInteger(options.pid) && options.pid > 0 ? options.pid : 1
    this.group = this.#nextId
    this.ended = new Promise((resolve) => { this.#settle = resolve })
    this.left = new Promise((resolve) => { this.#tellLeft = resolve })
    this.#pool = new WorkerPool(options.createWorker, (worker) => { this.#reclaimer.gone(worker) }, new TabShare(this.#resources.tab))
    this.#holdings = new Holdings(this, () => this.#pool.share)
  }

  get resources (): Resources {
    return this.#resources
  }

  allow (resources: Resources): void {
    const { tab } = this.#resources
    // One that was started before the page asked counts where it began to.
    this.#resources = tab === undefined ? resources : { ...resources, tab }
    this.#mostThreads = Math.min(resources.threads, threadCeiling())
    const first = this.#first as KernelProcess | undefined
    if (first !== undefined) first.attributes.limits[RLIMIT.NPROC] = { soft: BigInt(resources.programs), hard: BigInt(Math.max(Number(NPROC_CEILING), resources.programs)) }
  }

  get ipc (): ProgramIpc | undefined {
    return this.#ipc
  }

  run (program: Program, args: readonly string[], env: readonly string[], cwd: string, fresh?: WebAssembly.Memory): Process {
    nameProgram(this, args[0], cwd, program)
    const order = new Order()
    const terminal = providers.standardFiles?.(this)
    const standard = terminal ?? {
      input: new InputStream(this.options.input),
      output: new OutputStream(this.options.output, order),
      error: new OutputStream(this.options.errors, order)
    }
    const fds = new Descriptors()
    for (const file of [standard.input, standard.output, standard.error]) fds.add(file)
    this.#outputs.push(standard.output, standard.error)
    if (terminal === undefined) {
      onReleased(standard.input, () => { this.options.inputEnded?.() })
      onReleased(standard.output, () => { standard.output.flush?.(); this.options.outputEnded?.('stdout') })
      onReleased(standard.error, () => { standard.error.flush?.(); this.options.outputEnded?.('stderr') })
    }
    this.#stall ??= stallWatch(this, env, this.options.stalled)
    for (const { name, file } of providers.preopens?.(this, cwd) ?? []) fds.add(file, { preopenName: name })
    const process = this.startProcess({ program, args, env, cwd, fds, parent: undefined, ...(fresh === undefined ? {} : { fresh }) })
    if (this.options.ipc === true) {
      // Before the program has made a call. Put on its number after the folders are on theirs: the C library resolves
      // paths against those numbers, which stay the folders' whatever else is put there (descriptors.ts).
      const { file, page } = createProgramIpc(this, process)
      void fds.set(IPC_FD, file)
      this.#ipc = page
    }
    // A program's first `localtime` reads it, and the engine takes some 30 ms for its first question of zones: asked while the program's own Worker starts.
    setTimeout(() => { if (!this.#over) zoneFile(machineOf(this).timeZone) }, 0)
    return process
  }

  startProcess (start: NewProcess): Process {
    if (this.#over || start.parent?.status !== undefined) throw new Gone()
    let memory: WebAssembly.Memory
    try {
      if (this.processes.size >= this.#resources.programs) { tellResource('programs', this.#resources.programs, this.#resources.declarable === true); throw fail(E.AGAIN) }
      this.#holdsThreads()
      // RLIMIT_NPROC: the family is all of this user's processes there are.
      const parent = start.parent as KernelProcess | undefined
      if (parent !== undefined && BigInt(this.processes.size) >= parent.attributes.limits[RLIMIT.NPROC]!.soft) throw fail(E.AGAIN)
      memory = start.memory ?? start.fresh ?? createMemory(start.program, this.options.wasm)
    } catch (error) {
      // A child that never starts holds none of its maker's files: a pipe end kept here would never be seen closed.
      void start.fds.closeAll()
      throw error
    }
    const process = new KernelProcess(this.#nextId++, start, memory)
    setStarted(process.clockOffsets, bootTime(this))
    // A child without a thread of its own answers on its parent's, which asks the kernel for it.
    if (start.threadless !== true) process.fds.tellIn(this.#readsFor(process, start.parent === undefined))
    if (start.parent === undefined) {
      // A message to anybody comes after what the family wrote in files before it, so none is posted meanwhile.
      const late = vfsOf(this)?.late
      if (late === undefined) this.#writes.hold(true)
      else late.told = (pending) => { this.#writes.hold(pending) }
    }
    if (start.parent === undefined) process.attributes.limits[RLIMIT.NPROC] = { soft: BigInt(this.#resources.programs), hard: BigInt(Math.max(Number(NPROC_CEILING), this.#resources.programs)) }
    const { stackLimit } = this.options
    if (stackLimit !== undefined && !(start.parent instanceof KernelProcess)) process.attributes.limits[RLIMIT.STACK] = { soft: stackLimit, hard: UNLIMITED }
    holdOrigin(() => vfsFor(this).nodes, process)
    this.processes.set(process.pid, process)
    this.#holdings.begins()
    this.#first ??= process
    start.parent?.children.add(process)
    if (start.memory !== undefined && start.parent !== undefined) ipcForked(this, start.parent, process)
    if (start.threadless === true) start.prepare?.(process)
    else {
      try {
        this.#addThread(process, start.entry ?? { kind: 'main' }, process.pid, start.prepare)
      } catch (error) {
        this.processes.delete(process.pid)
        start.parent?.children.delete(process)
        if (this.#first === process) this.#first = undefined
        this.#runCleanups(process)
        this.#release(memory)
        void start.fds.closeAll()
        throw error
      }
    }
    watchTime(this, process)
    return process
  }

  /** What the program's threads read and write by themselves, counted as its calls are. */
  #readsFor (process: KernelProcess, ships: boolean): SharedReads {
    const reads = new SharedReads(undefined, true, this.#writes, ships)
    reads.onRead = (bytes) => {
      this.options.counted?.('fd_read, by the thread')
      process.io.reads++
      process.io.readBytes += bytes
    }
    return reads
  }

  #holdsThreads (): void {
    if (this.#threadCount < this.#mostThreads) return
    if (this.#mostThreads < this.#resources.threads) tellCeiling(this.#mostThreads)
    else tellResource('threads', this.#mostThreads, this.#resources.declarable === true)
    throw fail(E.AGAIN)
  }

  async withMemory (make: () => WebAssembly.Memory, pages: number): Promise<WebAssembly.Memory> {
    const { share } = this.#pool
    const worthIt = share.patience()
    for (;;) {
      const again = worthIt()
      try {
        return await this.#reclaimer.retrying(() => {
          if (!this.#holdings.admits(pages)) throw fail(E.NOMEM)
          return make()
        })
      } catch (error) {
        // What a program that has just ended held is there until its Workers are gone, seconds later where they computed.
        if (!this.#over && again) continue
        share.refused()
        throw error
      }
    }
  }

  get roomSoon (): boolean { return this.#pool.share.soon }

  startThread (process: Process, entry: Entry): Thread {
    if (process.status !== undefined) throw new Gone()
    this.#holdsThreads()
    return this.#addThread(process, entry, this.#nextId++)
  }

  #addThread (process: Process, entry: Entry, tid: number, prepare?: (process: Process) => void): KernelThread {
    let buffer: SharedArrayBuffer
    let thread!: KernelThread
    let worker: ReturnType<WorkerPool['take']>
    try {
      buffer = createChannel()
      worker = this.#pool.take((message) => { this.#hear(thread, message) }, (message) => { this.#crashed(thread, message, '') }, entry.kind === 'thread')
    } catch {
      // No memory or no Worker for another thread.
      throw fail(E.AGAIN)
    }
    thread = new KernelThread(tid, process, new KernelChannel(buffer), worker, entry)
    if (this.#stall !== undefined) thread.sleeps = new Set()
    process.threads.set(tid, thread)
    this.#threadCount++
    this.#reclaimer.ran(thread.raw, worker)
    // A program built against the WASIX C library expects a bad pointer to fail as on Linux.
    process.memory.nullFaults = WebAssembly.Module.imports(process.program.module).some((needed) => needed.module === WASIX)
    const arena = usesArena(process.program) ? arenaFor(this).memory : undefined
    if (arena !== undefined) process.memory.bindUpper(arena, ARENA)
    prepare?.(process)
    this.#reclaimer.running(worker, this.processes.size)
    this.#pool.want(Math.min(sparesFor(process.program.info), this.#mostThreads - this.#threadCount))
    worker.postMessage({
      type: 'run',
      module: process.program.module,
      info: infoForThread(process.program.info),
      memory: process.rawMemory,
      arena,
      channel: buffer,
      pid: process.pid,
      tid,
      entry,
      libraries: process.libraries.map((library) => ({ ...library, info: infoForThread(library.info) })),
      record: process.program.info.dynamic === undefined ? recordFor(process, thread) : [],
      clockOffsets: (process as KernelProcess).clockOffsets,
      clockLatest: this.#clockLatest,
      cpuTimes: (process as KernelProcess).cpuTable,
      cpuSlot: thread.cpuSlot,
      ...(this.#resources.tab === undefined ? {} : { tab: this.#resources.tab, stacks: this.#pool.stacksOf(worker) }),
      ...(process.fds.reads === undefined ? {} : { reads: process.fds.reads.buffer, writes: this.#writes.buffer, names: namesTurn.buffer, copies: process.fds.reads.copies }),
      ...(process.fds.reads?.ships === true ? { files: vfsOf(this)?.sharedFiles()?.files } : {}),
      ...this.#shippedFor(process),
      ...(this.#waits ? {} : { ringByMessage: true })
    })
    // Once the caller has given the thread its signals: the Worker may have written its first call already, and serving
    // it here would let what the thread sets be overwritten by what it inherits.
    if (this.#waits) queueMicrotask(() => { this.#listen(thread) })
    return thread
  }

  /** What a thread looks for names with, and reads the site's files from. */
  #shippedFor (process: Process): Pick<RunMessage, 'shipped' | 'programFolders' | 'files'> {
    const shared = vfsOf(this)?.sharedFiles()
    if (shared?.names === undefined) return {}
    return { files: shared.files, shipped: shared.names.shape, programFolders: programFoldersAnywhere(process) }
  }

  /** Serves each call the thread writes, until the thread ends. It writes none before the last is answered. */
  #listen (thread: KernelThread): void {
    const { channel } = thread
    let served = 0
    let taken = 0
    /** Between calls; a call is begun, and was answered meanwhile; or its answer is to come. Another thread's call may answer a write posted here. */
    let state: 'between' | 'begins' | 'answered' | 'waits' = 'between'
    const free = (): boolean => !this.#works()
    const next = (): void => {
      state = 'between'
      while (!thread.ended) {
        if (taken >= CALLS_BEFORE_A_TURN) { taken = 0; this.#later(next); return }
        if (!channel.ringsSoon(served, free)) {
          taken = 0
          const rung = channel.nextBell(served)
          if (rung !== undefined) { void rung.then(next); return }
        }
        served = channel.bell
        taken++
        state = 'begins'
        const began = this.#serve(thread)
        if (began && (state as string) === 'begins') { state = 'waits'; return }
        state = 'between'
      }
    }
    channel.answered = () => {
      if (this.progress.hasListeners) this.progress.changed()
      if (state === 'begins') state = 'answered'
      else if (state === 'waits') {
        state = 'between'
        // Not now: whoever answered may have more to do first.
        queueMicrotask(next)
      }
    }
    next()
  }

  /** Whether a call is under way that waits for no change but for the site: its answer may be here, and nobody else looks at it meanwhile. */
  #works (but?: Thread): boolean {
    for (const { threads } of this.processes.values()) {
      for (const thread of threads.values()) if (thread !== but && thread.channel.begun && (thread as KernelThread).waits.size === 0) return true
    }
    return false
  }

  owed (but: Thread): boolean {
    for (const { threads } of this.processes.values()) for (const thread of threads.values()) if (!thread.channel.running) return true
    return this.#works(but)
  }

  /**
   * Runs `work` after what waits now has had its turn. The two ports answer each other: Node takes up to a thousand messages that
   * come to one port before it looks at anything else.
   */
  #later (work: () => void): void {
    if (this.#turn === undefined) {
      const { port1, port2 } = this.#turn = new MessageChannel()
      this.#nextTurn = port1
      for (const port of [port1, port2]) {
        port.onmessage = () => {
          this.#nextTurn = port
          this.#turns.shift()?.()
        }
      }
    }
    this.#turns.push(work)
    this.#nextTurn?.postMessage(0)
  }

  /** Resolves once every line that the ended `thread`, or any, has said is heard. */
  async #heard (thread?: KernelThread): Promise<void> {
    if (thread === undefined ? this.#unheard.size === 0 : !this.#unheard.has(thread)) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const until = [...this.#unheard].flatMap(([each, { heard }]) => thread === undefined || each === thread ? [heard] : [])
    await Promise.race([Promise.all(until), new Promise((resolve) => { timer = setTimeout(resolve, HEARD_MS) })])
    clearTimeout(timer)
  }

  #hear (thread: KernelThread, message: FromGuest): void {
    if (message.type === 'call') { this.#serve(thread); return }
    if (message.type === 'note' || message.type === 'fault') {
      thread.heard++
      const unheard = this.#unheard.get(thread)
      if (unheard !== undefined && thread.heard >= thread.channel.said) {
        this.#unheard.delete(thread)
        // After the line is told, below.
        queueMicrotask(unheard.tell)
      }
    }
    if (message.type === 'note') { console.warn(message.text); return }
    if (message.type === 'fault') {
      const process = thread.process as KernelProcess
      process.fault = message.stack === '' ? message.message : message.stack
      if (process.status !== undefined) this.#sayFault(process)
      return
    }
    if (message.type !== 'idle') return
    if (!thread.ended) {
      if (message.trap !== undefined) { this.#crashed(thread, message.trap.message, message.trap.stack, message.trap.signal); return }
      // Left on purpose with nothing to tell, so the thread is over.
      this.endThread(thread)
    }
    const leaving = this.#leaving.get(thread)
    if (leaving === undefined) return
    this.#stopWaking(thread, leaving)
    this.#pool.give(thread.worker, message.unused === true)
  }

  /**
   * What Linux writes to the system's log of a program that crashed: a handler that ends its program by the same signal says
   * nothing of where that was, so the console does.
   */
  #sayFault (process: KernelProcess): void {
    const { status, fault } = process
    if (fault === undefined || status === undefined || !('signal' in status) || !CRASHES.has(status.signal)) return
    process.fault = undefined
    console.warn(`orivon WASIX host: ${process.args[0] ?? process.program.path} (process ${String(process.pid)}) ended by ${signalName(status.signal)} after: ${fault}`)
  }

  /** A trap, or a Worker that failed: the program ends as one that aborted, and the console says why: its own stderr has what it wrote and nothing else, as on Linux. */
  #crashed (thread: KernelThread, message: string, stack: string, signal = SIGABRT): void {
    const { process } = thread
    if (process.status !== undefined) return
    (process as KernelProcess).fault = stack === '' ? message : stack
    this.endProcess(process, { signal })
    // A thread that trapped, or whose Worker failed, runs nothing more.
    this.#departures.left(thread)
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

  /**
   * Does the writes that threads posted and went on from, in the order they were posted: before anything else, so that nobody finds
   * one undone. `found`: there is one, which its thread may be about to count.
   */
  #takePosted (found = false): void {
    if (!found && !this.#writes.underWay) return
    const { count } = this.#writes
    const posted: Array<{ readonly thread: Thread, readonly write: PostedWrite }> = []
    let busy = false
    for (const { threads } of this.processes.values()) {
      for (const thread of threads.values()) {
        const { channel } = thread
        const write = channel.posted()
        if (write !== undefined) posted.push({ thread, write })
        else busy ||= channel.read() === undefined && channel.futex === undefined
      }
    }
    posted.sort((a, b) => (a.write.write - b.write.write) | 0)
    for (const { thread } of posted) {
      const write = thread.channel.takePosted()
      if (write === undefined) continue
      this.options.counted?.('fd_write, posted')
      try {
        const taker = thread.process.fds.reads?.takerOf(write.place)
        if (taker !== undefined) {
          const { io } = thread.process as KernelProcess
          io.writes++
          io.writtenBytes += write.data.length
          taker.takePosted(write.data)
        }
      } catch (error) {
        console.error('orivon WASIX host: a posted write failed', error)
      }
      // As any call, it may be a child's first.
      if (!thread.ended) readyAt(this, thread, 'fd_write')
      this.options.trace?.(`[${thread.process.pid}:${thread.tid}] fd_write of ${write.data.length} bytes, posted = 0`)
      this.#writes.done()
      thread.channel.answer(E.SUCCESS)
    }
    // One that a thread was ended in is never found.
    if (posted.length === 0 && !busy) this.#writes.done(count)
  }

  /** Begins the call the thread has written; false where there is none, or it was answered already. */
  #serve (thread: KernelThread): boolean {
    if (thread.channel.posted() !== undefined && !thread.ended) {
      this.#takePosted(true)
      return true
    }
    const pending = thread.channel.take()
    if (pending === undefined) return false
    this.#answer(thread, pending)
    return true
  }

  #answer (thread: KernelThread, pending: PendingCall): void {
    if (thread.ended) { thread.channel.answer(E.INTR); return }
    this.#takePosted()
    this.options.counted?.(pending.name === 'syscall' ? `syscall ${String(pending.args[0])}` : pending.name)
    // A stopped process's calls are not even begun until it goes on.
    if (heldWhileStopped(thread.process, () => { this.#answer(thread, pending) })) return
    chargeTime(this, thread.process)
    if (thread.ended) return
    this.#stall?.asked(thread, pending)
    readyAt(this, thread, pending.name)
    if (thread.ended) return
    const answerer = this.#calls.get(pending.name)
    begins(pending.name, pending.args)
    const settle = (result: number | typeof NEVER): void => {
      this.options.trace?.(describe(thread, pending, result))
      // A thread that ended meanwhile has been answered by its end.
      if (result !== NEVER && !thread.ended && !heldWhileStopped(thread.process, () => { settle(result) })) {
        this.#stall?.answered(thread)
        answered(vfsFor(this).fresh, this.#callOf(thread), pending.name, pending.args, result)
        thread.channel.answer(result)
      }
    }
    if (answerer === undefined) {
      this.#warnOnce(pending.name, 'nothing here answers it, so it fails with ENOSYS')
      settle(E.NOSYS)
      return
    }
    const failed = (error: unknown): void => {
      // A vfork child a signal has ended still runs on its parent's thread: what it asks fails, so that it reaches its exit.
      if (error instanceof Gone && !thread.ended && thread.borrowed?.status !== undefined) settle(E.SRCH)
      else settle(this.#errnoOf(error))
    }
    try {
      const late = vfsOf(this)?.late
      const run = (): ReturnType<CallFunction> => answerer(this.#callOf(thread), ...pending.args as never[])
      // What the family wrote is in the store before anyone could learn that it went on (vfs/late-writes.ts).
      const result = late?.pending === true && late.holdsBack(pending.name, pending.args, (fd) => (thread.borrowed ?? thread.process).fds.get(fd)?.file.kind)
        ? late.flush().then(async () => { if (thread.ended) throw new Gone(); return await run() })
        : run()
      if (result instanceof Promise) {
        const { underway } = (thread.borrowed ?? thread.process) as KernelProcess
        const done = (): void => { underway.delete(result) }
        underway.add(result)
        void result.then(done, done)
        result.then(settle, failed)
      } else settle(result)
    } catch (error) {
      failed(error)
    }
  }

  #errnoOf (error: unknown): number | typeof NEVER {
    if (error instanceof Gone) return NEVER
    if (error instanceof NullPointer) return E.FAULT
    // A pointer or length that leaves the program's memory: what Linux answers, and every C program knows.
    if (error instanceof RangeError) return E.FAULT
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
    leftUntaken(this, own)
    own.changed()
    if (own.process.threads.size === 0) this.endProcess(own.process, { code: 0 })
  }

  /** Tells a thread it is over and takes it from its process; its Worker comes back when it says it has left. */
  #stop (thread: KernelThread): void {
    // What it wrote is written, however it ends.
    this.#takePosted()
    thread.ended = true
    if (thread.channel.said > thread.heard) {
      let tell = (): void => {}
      const heard = new Promise<void>((resolve) => { tell = resolve })
      this.#unheard.set(thread, { heard, tell })
    }
    const own = thread.process as KernelProcess
    own.cpu.retire(thread.cpuSlot)
    own.attributes.cpuMs = own.cpu.total()
    thread.process.threads.delete(thread.tid)
    thread.channel.raiseFlag(Flag.END)
    // A program built to look in its loops leaves by itself at the next one. Only one that computes: a thread in a call hears
    // the answer, and one that ends has freed the block its word is in.
    if (thread.channel.read() === undefined) nudge(thread)
    thread.channel.stopListening()
    for (const abort of [...thread.waits]) abort(new Gone())
    if (thread.channel.read() !== undefined) thread.channel.answer(E.INTR)
    else this.#departures.running(thread)
    const memory = thread.process.rawMemory
    const arena = thread.process.memory.upper
    const wake = (): void => { wakeFutex(memory, arena, thread.channel.futex) }
    wake()
    this.#leaving.set(thread, {
      rewake: setInterval(wake, REWAKE_MS),
      // A thread that only computes never asks: its Worker is ended.
      timer: setTimeout(() => {
        void this.#heard(thread).then(() => {
          // It may have left meanwhile, and its Worker run another.
          const leaving = this.#leaving.get(thread)
          if (leaving === undefined) return
          this.#pool.drop(thread.worker)
          this.#stopWaking(thread, leaving, true)
        })
      }, LEAVE_MS)
    })
  }

  /** `terminated`: the Worker was ended rather than left, and may go on for a while (TERMINATE_MS). */
  #stopWaking (thread: KernelThread, leaving: Leaving, terminated = false): void {
    clearTimeout(leaving.timer)
    clearInterval(leaving.rewake)
    this.#leaving.delete(thread)
    // Counted until its Worker is given back or ended, so that a program cannot pile up Workers that are still leaving.
    this.#threadCount--
    if (terminated && this.#departures.awaited(thread)) setTimeout(() => { this.#departures.left(thread) }, TERMINATE_MS)
    else this.#departures.left(thread)
    this.#release(thread.raw)
  }

  /** Gives a memory back once no thread is on it and no program that goes on has it. */
  #release (memory: WebAssembly.Memory): void {
    for (const thread of this.#leaving.keys()) if (thread.raw === memory) return
    for (const process of this.processes.values()) if (process.status === undefined && process.rawMemory === memory) return
    // One that has ended and not been waited for would hold it.
    for (const process of this.processes.values()) {
      if (process.rawMemory === memory) process.rawMemory = NO_MEMORY
    }
    this.#holdings.ended(memory)
    this.#reclaimer.ended(memory, this.processes.size)
  }

  /**
   * The thread goes on in another build of its own program over the same memory: what a first shared mapping does
   * (arena/layout.ts). It is the process's only thread.
   */
  rebuildThread (thread: Thread, program: Program, entry: Entry): void {
    const own = thread as KernelThread
    const process = own.process as KernelProcess
    process.program = program
    // The memory and its handlers go on, so every signal the thread has not taken is the next one's.
    const pending = own.channel.untakenSignals()
    const { blocked, queue, delivering } = threadSignals(own)
    this.#stop(own)
    let next: KernelThread
    try {
      next = this.#addThread(process, entry, own.tid)
    } catch {
      this.endProcess(process, { signal: SIGKILL })
      return
    }
    const signals = threadSignals(next)
    signals.blocked = blocked
    signals.queue.push(...queue)
    signals.delivering.push(...delivering)
    for (const signal of pending) handOn(this, next, signal)
  }

  whenStopped (process: Process, work: () => void): void {
    this.#departures.whenStopped(process, work)
  }

  endProcess (process: Process, status: ExitStatus): void {
    const own = process as KernelProcess
    if (own.status !== undefined) return
    own.status = status
    own.attributes.childMaxKb = Math.max(own.attributes.childMaxKb, Math.ceil(bytesHeld(own) / 1024))
    const threads = [...own.threads.values()] as KernelThread[]
    for (const thread of threads) this.#stop(thread)
    this.#sayFault(own)
    this.#runCleanups(own)
    ipcEnded(this, own)
    stopTimers(own, true)
    const closing = own.fds.closeAll()
    this.#closing.add(closing)
    void closing.finally(() => { this.#closing.delete(closing) })
    const orphans = parentGone(this, own)
    if (own.parent === undefined && this.processes.delete(own.pid)) keepUsed(this, own)
    for (const thread of threads) thread.changed()
    own.changed()
    const tell = (): void => {
      own.settling = false
      own.changed()
      const parent = own.parent as KernelProcess | undefined
      const reaped = parent !== undefined && processSignals(parent).reaps
      if (reaped) this.collect(own)
      parent?.changed()
      // After the waits have heard: a parent in waitpid takes the child rather than the signal's EINTR.
      if (parent !== undefined) {
        const killed = 'signal' in status
        this.sendSignal(parent, SIGCHLD, undefined,
          { signal: SIGCHLD, code: !killed ? CLD_EXITED : dumpsCore(own, status.signal) ? CLD_DUMPED : CLD_KILLED, pid: own.pid, uid: own.credentials.uid, value: killed ? status.signal : status.code & 0xff })
      }
    }
    // What a killed program had asked of the files happens before anyone hears that it is gone: on Linux no call of it
    // outlasts it. A call that does not come back is waited for no longer than SETTLE_MS.
    if (own.underway.size === 0) tell()
    else {
      own.settling = true
      let timer: ReturnType<typeof setTimeout> | undefined
      const settled = Promise.race([Promise.allSettled([...own.underway]), new Promise((resolve) => { timer = setTimeout(resolve, SETTLE_MS) })])
        .then(() => { clearTimeout(timer); tell() })
      this.#closing.add(settled)
      void settled.finally(() => { this.#closing.delete(settled) })
    }
    orphans()
    if (own === this.#first) this.#firstEnd = status
    this.#finishIfOver()
  }

  /** The family goes on past its first program for as long as any other runs, as on Linux. */
  #finishIfOver (): void {
    if (this.#over || this.#first === undefined || this.#firstEnd === undefined) return
    if (this.#killing || !hasOthers(this)) { void this.#finish(this.#firstEnd); return }
    for (const file of this.#outputs) file.flush?.()
    const status = this.#firstEnd
    void this.#heard().then(() => { this.#tellLeft(status) })
  }

  collect (process: Process): void {
    if (process.status === undefined) return
    process.parent?.children.delete(process)
    if (this.processes.delete(process.pid)) keepUsed(this, process as KernelProcess)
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
    await this.#heard()
    this.#pool.close()
    this.#stall?.stop()
    this.#holdings.stop()
    this.fineClock.close()
    for (const [thread, leaving] of this.#leaving) this.#stopWaking(thread, leaving)
    // A thread whose Worker was ended a moment ago is in no list above, and its program's pages wait for it.
    this.#departures.allLeft()
    // What a program left in a file it had mapped is down before anyone hears it is over.
    await mappingsFor(this).written()
    await flushRecords().catch((error: unknown) => { console.error('orivon WASIX host: what was set of a file was not kept', error) })
    vfsOf(this)?.release()
    this.#turn?.port1.close()
    this.#settle(status)
  }

  /** What every thread is in and waits for, as the stall watch writes it; without the watch, less of it. */
  report (): string {
    return stallReport(this)
  }

  breakOutput (stream: 'stdout' | 'stderr'): void {
    const file = this.#outputs[stream === 'stdout' ? 0 : 1]
    if (file instanceof OutputStream) file.breakOff()
  }

  close (): void {
    if (this.#first === undefined) {
      // Nothing begins here any more either.
      this.#over = true
      this.#holdings.stop()
      this.#pool.close()
      return
    }
    this.#killing = true
    this.endProcess(this.#first, { signal: SIGKILL })
    this.#finishIfOver()
  }

  async replaceProgram (process: Process, program: Program, args: readonly string[], env: readonly string[], caller?: Thread): Promise<void> {
    const own = process as KernelProcess
    if (own.status !== undefined) throw new Gone()
    const memory = await this.withMemory(() => createMemory(program, this.options.wasm), pagesOf(program))
    // Another of its threads may have exec'd meanwhile, which stopped this one: one exec wins. A vfork parent's thread is
    // none of this process's.
    if (own.status !== undefined || (caller?.process === own && caller.ended)) throw new Gone()
    // A signal stays pending across exec, and one that comes now meets the default action, which is what the new
    // program starts with: so what no thread took is sent again to it.
    const pending = new Set<number>()
    // What the thread that execs blocks and has queued is the new program's.
    const blocked = caller === undefined ? 0n : callerSignals(caller).blocked
    if (caller !== undefined) for (const info of callerSignals(caller).queue) enqueue(processSignals(own).queue, info)
    processSignals(own).execBlocked = blocked
    stopTimers(own, false)
    const early = takeEarly(own)
    for (const thread of [...own.threads.values()] as KernelThread[]) {
      for (const signal of thread.channel.untakenSignals()) pending.add(signal)
      this.#stop(thread)
    }
    own.signals.handled = false
    own.signals.ignored = ignoredNow(own)
    jobForExec(own.job)
    attributesForExec(own.attributes, program.script ?? program.path)
    this.#runCleanups(own)
    // The new program gets a table of its own: a call of the old one still under way holds the old, which closes for good.
    const before = own.fds
    own.fds = before.copy()
    void before.closeAll()
    await own.fds.closeForExec()
    if (own.status !== undefined) return
    own.fds.tellIn(this.#readsFor(own, false))
    const old = own.rawMemory
    own.program = program
    holdOrigin(() => vfsFor(this).nodes, own)
    own.args = args
    own.env = withOwnPwd(env, own.cwd)
    own.libraries = []
    own.rawMemory = memory
    this.#holdings.begins()
    this.#release(old)
    delete processSignals(own).execBlocked
    try {
      threadSignals(this.#addThread(own, { kind: 'main' }, own.pid)).blocked = blocked
    } catch {
      // The old program is gone and the new one has no thread: the process cannot go on.
      this.endProcess(own, { signal: SIGKILL })
      this.#release(memory)
    }
    for (const one of early) this.sendSignal(own, one.signal, undefined, one)
    for (const signal of pending) this.sendSignal(own, signal)
  }

  sendSignal (process: Process, signal: number, thread?: Thread, info?: SignalInfo): void {
    // A signal is news a program may act on without asking for anything.
    vfsFor(this).fresh.heard()
    // A broken pipe says the program that wrote sent it, as Linux does.
    const own = info ?? (signal === SIGPIPE ? { signal, code: SI_USER, pid: process.pid, uid: process.credentials.uid } : undefined)
    deliver(this, process, signal, thread, true, own)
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
