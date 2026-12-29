// Node's ChildProcess, over a Worker (../worker/). Output a program writes
// reaches `stdout`/`stderr` as Buffers; the Worker sends its next chunk only
// once the page has taken this one, so an unread stream pauses the program.
// `kill()` ends the child: a WASIX program by SIGKILL through its own kernel,
// any other by terminating its Worker. Every handle it held is closed.

import { Buffer } from 'buffer'
import { EventEmitter } from 'events'
import { Readable, Writable } from 'stream'
import { codedError } from '../node-errors.js'
import { doubtNames } from '../fs/name-lists.js'
import { ChildInput } from './child-input.js'
import { lineSink } from '../wasi/stdio.js'
import { holdPipe, holdProcess, type ChildHandle } from './child-hold.js'
import { registerChild, releaseChild } from './pids.js'
import { IGNORED_SIGNALS, signalName, signalNumber } from './signals.js'
import { HandleChannel, sendArguments } from './send-handle.js'
import { PipeEnd } from './extra-pipe.js'
import { Socket } from '../net/socket.js'
import { handleClass } from '../net/passable.js'
import { CHILD_PIPE, holdFile, readFrom, releaseFile, writeTo, type Redirect, type Stdio } from './stdio.js'
import { isSignalReport, signalMessage, HANDLED_SIGNALS, type SignalReport } from '../child-signals.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'
import { handleFrame, type HandleFrame } from '../async-context/handle-frame.js'
import { createPickedServer, type PickedServer } from './picked-serve.js'
import { endLater } from '../worker/end-later.js'
import type { OrivonServer } from '../worker/orivon-server.js'
import { isInternalMessage, type FromWorker, type StreamName, type ToWorker, type WorkerLike } from '../worker/protocol.js'

export type StdioMode = 'pipe' | 'ignore' | 'inherit'

/** `Symbol.dispose` where the realm has it, else the symbol Node's polyfills use. */
const DISPOSE: typeof Symbol.dispose = (Symbol.dispose ?? Symbol.for('nodejs.dispose')) as typeof Symbol.dispose

export interface ChildOptions {
  readonly spawnfile: string
  readonly spawnargs: readonly string[]
  readonly stdio: readonly [StdioMode, StdioMode, StdioMode]
  readonly ipc: boolean
  /** `'message'` carries what the Worker posts although the child has no channel of Node's: an Electron utility process. */
  readonly hears?: boolean
  /** The descriptors past stderr (stdio.ts). */
  readonly extra?: Stdio['extra']
  readonly stdioLength?: number
  /** A descriptor or a stream a standard stream is wired to (stdio.ts); the matching mode is then `'ignore'`. */
  readonly redirects?: readonly [Redirect | undefined, Redirect | undefined, Redirect | undefined]
  readonly serialization: 'json' | 'advanced'
  /** The address of a script of the site the child's Worker loads, where it loads one: a start the browser refuses with no reason names it. */
  readonly script?: string
  /** A `worker_threads` thread: part of the process that started it, so it takes no pid and `process.kill` and the pending-resource list never see it as a child. */
  readonly thread?: boolean
}

/**
 * The sentence of a Worker that failed before it ran the child. The browser gives the `error` event no message when it
 * refuses a Worker's script before running it, and gives no cause for that: then the sentence says it gave none, and
 * where the Worker loads a script of the site, names it and the two things a porter can check.
 */
function failedStart (message: unknown, script: string | undefined): string {
  if (typeof message === 'string' && message !== '') return `the child's Worker failed to start: ${message}`
  const unexplained = "the child's Worker failed to start and the browser gave no reason"
  return script === undefined ? unexplained : `${unexplained}: check that the host serves ${script}, and the headers it sends`
}

class OutputStream extends Readable {
  readonly [CHILD_PIPE] = true
  #ack: (() => void) | undefined
  /** The pipe's hold on the realm that started the child (child-hold.ts). */
  hold: ChildHandle | undefined

  ref (): this { this.hold?.set(true); return this }
  unref (): this { this.hold?.set(false); return this }

  constructor () {
    super({ autoDestroy: true, emitClose: true })
  }

  deliver (data: Uint8Array, ack: () => void): void {
    // One nobody reads any more holds nothing back.
    if (this.destroyed || this.push(Buffer.from(data))) ack()
    else this.#ack = ack
  }

  override _read (): void {
    const ack = this.#ack
    this.#ack = undefined
    ack?.()
  }

  override _destroy (error: Error | null, callback: (error?: Error | null) => void): void {
    this._read()
    callback(error)
  }
}

/** How long a killed WASIX program has to say it ended before its Worker is terminated. */
const KILL_GRACE_MS = 1000

export class ChildProcess extends EventEmitter {
  pid: number | undefined
  readonly spawnfile: string
  readonly spawnargs: readonly string[]
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  readonly stdio: Array<Readable | Writable | null>
  exitCode: number | null = null
  signalCode: string | null = null
  killed = false
  connected: boolean
  /** Node's handle of the IPC channel: an object while it is open, `null` after, absent for a child made with none. */
  channel?: { ref (): void, unref (): void, refCounted (): void, unrefCounted (): void } | null
  readonly #options: ChildOptions
  readonly #frame: HandleFrame
  #worker: WorkerLike | undefined
  /** What the child reads on descriptor 0: the launch says how it gets there (spawn.ts). */
  readonly input: ChildInput
  #server: OrivonServer | undefined
  /** What the child asked of the person's picks (picked-serve.ts). */
  #picks: PickedServer | undefined
  #queued: ToWorker[] = []
  #ended = false
  readonly #pipes = new Map<number, PipeEnd>()
  /** Output streams and pipes that have closed: one that did before the end must not be waited for. */
  readonly #shut = new WeakSet<Readable>()
  readonly #passing = new HandleChannel(
    (message) => { if (this.connected) this.#post({ type: 'ipc', message }) },
    (message) => { if (this.connected) this.#post({ type: 'ipc-shim', message }) })
  #killing = false
  #killTimer: ReturnType<typeof setTimeout> | undefined
  /** The ended child's Worker stays for the children it left running. */
  #lingering = false
  #started = false
  /** The signals the running child says it listens for: they are delivered to it, not forced on it. */
  readonly #handled = new Set<string>()
  /** Set for a program that hears every signal but SIGKILL, and takes a new terminal size (a WASIX one). */
  #takesSignals = false
  /** Whether the child's runtime takes and reports signals on this package's own messages. */
  #ownSignals = false
  /** Output still being written into a descriptor or a stream: 'exit' waits for it. */
  #writing: Promise<unknown> = Promise.resolve()
  readonly #inherit: Record<StreamName, ReturnType<typeof lineSink>>
  /** What holds the realm that started this child until it closes (child-hold.ts); a thread is held by its Worker. */
  readonly #handles: { process: ChildHandle, channel: ChildHandle | undefined, pipes: ChildHandle[] } | undefined

  constructor (options: ChildOptions) {
    super()
    this.#options = {
      ...options,
      ...(options.redirects === undefined ? {} : { redirects: [holdFile(options.redirects[0]), holdFile(options.redirects[1]), holdFile(options.redirects[2])] as const }),
      ...(options.extra === undefined ? {} : { extra: options.extra.map((pipe) => pipe.redirect === undefined ? pipe : { fd: pipe.fd, redirect: holdFile(pipe.redirect) }) })
    }
    this.#frame = handleFrame(options.thread === true ? 'WORKER' : 'PROCESSWRAP', this)
    this.spawnfile = options.spawnfile
    this.spawnargs = options.spawnargs
    this.connected = options.ipc
    if (options.ipc) this.channel = { ref: () => { this.#handles?.channel?.set(true) }, unref: () => { this.#handles?.channel?.set(false) }, refCounted: () => {}, unrefCounted: () => {} }
    const [stdinMode, stdoutMode, stderrMode] = options.stdio
    const source = this.#options.redirects?.[0]
    this.input = new ChildInput((message) => { this.#post(message) }, { inherit: stdinMode === 'inherit' && source === undefined, messages: options.thread === true })
    this.stdin = stdinMode === 'pipe' ? this.#stdinStream() : null
    this.stdout = stdoutMode === 'pipe' ? new OutputStream() : null
    this.stderr = stderrMode === 'pipe' ? new OutputStream() : null
    this.stdio = [this.stdin, this.stdout, this.stderr]
    while (this.stdio.length < (options.stdioLength ?? 3)) this.stdio.push(null)
    for (const { fd, redirect } of this.#options.extra ?? []) this.#openPipe(fd, redirect)
    for (const stream of this.#outputStreams()) stream.once('close', () => { this.#shut.add(stream) })
    this.#inherit = { stdout: lineSink((line) => console.log(line)), stderr: lineSink((line) => console.error(line)) }
    // Node's own spawn/fork assign `pid` synchronously, before either ever
    // returns (measured; shim finding 9) -- `attach()` used to be where this
    // happened, which was fine while launching was itself synchronous, but a
    // host-routed child's own `attach()` now runs at least a microtask (and,
    // on a slow first connection, much longer) after `spawn()`/`fork()`
    // already handed the caller this object with `pid` still unset.
    this.pid = options.thread === true ? undefined : registerChild(this)
    if (options.thread !== true) {
      const pipes = [this.stdout, this.stderr].filter((stream) => stream !== null).map((stream) => ((stream as OutputStream).hold = holdPipe()))
      this.#handles = { process: holdProcess(this), channel: options.ipc ? holdPipe() : undefined, pipes }
    }
    // A child with no input of its own reads an end; one wired to a descriptor or a stream reads that.
    if (source !== undefined) readFrom(source, (data, taken) => { this.input.write(data, taken) }, () => { this.input.end() })
    else if (stdinMode !== 'pipe' && !this.input.inherited) this.input.end()
  }

  /** A pipe past stderr: a stream of the parent's in `stdio`, or wired to what was named there. */
  #openPipe (fd: number, redirect: Redirect | undefined): void {
    const pipe = new PipeEnd({
      data: (data) => { this.#post(data === undefined ? { type: 'pipe', fd } : { type: 'pipe', fd, data }) },
      ack: (bytes) => { this.#post({ type: 'pipe-ack', fd, bytes }) },
      closed: () => { this.#post({ type: 'pipe-closed', fd }) }
    })
    this.#pipes.set(fd, pipe)
    if (redirect === undefined) {
      this.stdio[fd] = handleClass('net.Socket', Socket).fromAccepted(pipe.socketHandle())
      return
    }
    this.stdio[fd] = null
    readFrom(redirect, (data, taken) => { void pipe.write(data).catch(() => {}).then(taken) }, () => { pipe.end() })
    void (async () => {
      for (;;) {
        const bytes = await pipe.read()
        if (bytes.length === 0) { releaseFile(redirect); return }
        const written = writeTo(redirect, bytes)
        this.#writing = Promise.all([this.#writing, written])
        await written
      }
    })()
  }

  /** What 'close' waits for: the streams the child writes, its pipes past stderr included. */
  #outputStreams (): Readable[] {
    return [this.stdout, this.stderr, ...this.stdio.slice(3)].filter((stream): stream is Readable => stream != null)
  }

  /** The Worker is running the child: flush what was written before it existed. */
  attach (worker: WorkerLike, server: OrivonServer): void {
    this.#worker = worker
    this.#server = server
    worker.onmessage = (event: MessageEvent<FromWorker>) => { this.#frame.call(() => { this.#receive(event.data) }) }
    worker.onerror = (event) => {
      event.preventDefault()
      // Before 'started', the Worker never ran the child: a spawn failure, with its reason.
      this.#frame.call(() => {
        if (!this.#started) {
          this.#neverStarted(Object.assign(new Error(failedStart(event.message, this.#options.script)), { code: 'ENOEXEC' }), -8)
        } else this.#finish(null, 'SIGABRT')
      })
    }
    for (const message of this.#queued) worker.postMessage(message)
    this.#queued = []
  }

  /** Node's order for a child that never started: the exit code, then 'error', then 'close'. A listener of 'error' that asks whether the child is over finds that it is. */
  #neverStarted (error: Error, code: number): void {
    this.exitCode = code
    this.emit('error', error)
    this.#finish(code, null, false)
  }

  /** The child never started. */
  fail (error: Error): void {
    queueFromEventLoop(() => {
      this.#frame.run(() => {
        if (this.#ended) return
        this.#neverStarted(error, (error as { errno?: number }).errno ?? -1)
      })
    })
  }

  /** Stops the child now; 'exit' follows asynchronously, as it does in Node. */
  kill (signal?: string | number): boolean {
    if (signal === 0) return !this.#ended && !this.#killing
    const name = signalName(signal)
    if (this.#ended || this.#killing) return false
    // The program may handle the signal and go on, so the child ends only when it says so, with a code or by the signal.
    if (this.#takesSignals && name !== 'SIGKILL') {
      this.killed = true
      this.#post({ type: 'signal', signal: signalNumber(name) })
      return true
    }
    if (this.#started && this.#handled.has(name)) {
      this.killed = true
      this.#post({ type: this.#ownSignals ? 'ipc-shim' : 'ipc', message: signalMessage(name) })
      return true
    }
    if (IGNORED_SIGNALS.has(name)) {
      this.killed = true
      return true
    }
    this.#killing = true
    this.killed = true
    // A WASIX program's kernel ends its processes and lets every thread's Worker go, which a Worker ended from outside
    // does late. One that computes on the kernel's own thread cannot answer, so it is terminated.
    if (this.#takesSignals) {
      this.#post({ type: 'signal', signal: signalNumber(name) })
      this.#killTimer = setTimeout(() => { this.#terminate(name) }, KILL_GRACE_MS)
    } else this.#terminate(name)
    return true
  }

  #terminate (signal: string): void {
    this.#worker?.terminate()
    queueFromEventLoop(() => {
      this.#frame.run(() => {
        // Node tells of the spawn before the exit, also of a child killed before it ran anything.
        if (!this.#started && !this.#ended && this.#options.thread !== true) this.emit('spawn')
        this.#finish(null, signal)
      })
    })
  }

  /** `process.kill(-pid)` of a child that leads a group: every process of it hears the signal. */
  killGroup (signal?: string | number): boolean {
    const name = signal === 0 ? undefined : signalName(signal)
    if (name === undefined || name === 'SIGKILL' || !this.#takesSignals || this.#ended || this.#killing) return this.kill(signal)
    this.#post({ type: 'signal', signal: signalNumber(name), group: true })
    return true
  }

  /** `using child = spawn(...)`: ends it as `kill()` does. */
  [DISPOSE] (): void { this.kill() }

  /** Not Node's: the terminal of a program spawned with `terminal` has a new size, which it hears as SIGWINCH. */
  resize (columns: number, rows: number): void {
    if (this.#takesSignals && !this.#ended) this.#post({ type: 'resize', columns, rows })
  }

  /** True once the child has ended or is being killed: nothing more should start it. */
  get stopped (): boolean { return this.#ended || this.#killing }

  send (message: unknown, handle?: unknown, options?: unknown, done?: unknown): boolean {
    const callback = [handle, options, done].find((arg): arg is (error: Error | null) => void => typeof arg === 'function')
    if (!this.#options.ipc) throw codedError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed')
    if (!this.connected) {
      const error = codedError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed')
      queueFromEventLoop(() => { if (callback === undefined) this.emit('error', error); else callback(error) })
      return false
    }
    const sent = sendArguments(message, handle, options, done)
    if (this.#takesSignals && typeof handle === 'object' && handle !== null) {
      // A WASIX program reads JSON lines: there is no descriptor to hand it.
      const error = Object.assign(new Error('a handle cannot be sent to a WASIX program'), { code: 'ENOSYS' })
      queueFromEventLoop(() => { if (callback === undefined) this.emit('error', error); else callback(error) })
      return false
    }
    const payload = this.#options.serialization === 'json' ? JSON.parse(JSON.stringify(message) ?? 'null') as unknown : message
    return this.#passing.send(payload, sent)
  }

  disconnect (): void {
    if (!this.connected) throw codedError(Error, 'ERR_IPC_DISCONNECTED', 'IPC channel is already disconnected')
    this.#passing.flush()
    this.#closeChannel()
    this.#post({ type: 'disconnect' })
    queueFromEventLoop(() => { this.emit('disconnect') })
  }

  ref (): void { this.#handles?.process.set(true) }
  unref (): void { this.#handles?.process.set(false) }

  #closeChannel (): void {
    this.connected = false
    this.#handles?.channel?.release()
    if (this.channel !== undefined) this.channel = null
  }

  #post (message: ToWorker): void {
    if (this.#worker === undefined) this.#queued.push(message)
    else this.#worker.postMessage(message)
  }

  #stdinStream (): Writable {
    const stream = new Writable({
      autoDestroy: true,
      emitClose: true,
      write: (chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk
        this.input.write(new Uint8Array(bytes), () => { callback() })
      },
      final: (callback: (error?: Error | null) => void) => { this.input.end(() => { callback() }) }
    })
    return Object.assign(stream, { [CHILD_PIPE]: true })
  }

  #receive (message: FromWorker): void {
    // Served to the end: a daemon the program left goes on using what was picked.
    if (message.type === 'kernel-pick') {
      this.#picks ??= createPickedServer((reply) => { this.#post(reply) })
      this.#picks.receive(message)
      return
    }
    // Of what a program left running too. Not Node's: 'listening', 'unlistening' and 'refused'.
    if (message.type === 'net-news') { this.emit(message.news.event, message.news.event === 'refused' ? message.news.what : message.news.at); return }
    if (message.type === 'gone') { this.#lingering = false; this.#release(); void this.#writing.then(() => { this.#releaseFiles() }); return }
    if (this.#ended) {
      // A daemon of a WASIX program waits for what it writes to be taken, as any program does.
      if (!this.#lingering || !this.#takesSignals) return
      if (message.type === 'output') this.#output(message.stream, message.data)
      else if (message.type === 'pipe' && message.data !== undefined) this.#post({ type: 'pipe-ack', fd: message.fd, bytes: message.data.length })
      return
    }
    if (message.type === 'exit' && message.orphans === true) this.#lingering = true
    if (message.type === 'started') { this.#started = true; this.#takesSignals = message.takesSignals === true; this.#ownSignals = message.ownSignals === true; this.emit('spawn') }
    else if (message.type === 'output') this.#output(message.stream, message.data)
    else if (message.type === 'stdin-ack') this.input.acked(message.bytes)
    else if (message.type === 'pipe') this.#pipes.get(message.fd)?.receive(message.data)
    else if (message.type === 'pipe-ack') this.#pipes.get(message.fd)?.acked(message.bytes)
    else if (message.type === 'pipe-closed') this.#pipes.get(message.fd)?.broken()
    else if (message.type === 'ipc-shim') {
      const own = message.message
      if (!this.#passing.receive(own, (msg, handle) => { this.emit('message', msg, handle) }) && isSignalReport(own)) this.#heard(own)
    } else if (message.type === 'ipc') {
      const report = message.message
      // A runtime with no signals of its own has them sent through `process.send` (../child-signals-install.ts).
      if (!this.#ownSignals && isSignalReport(report)) this.#heard(report)
      // A child made without a channel may still have `process.send` in its Worker: nobody here hears it.
      else if (isInternalMessage(report)) this.emit('internalMessage', report)
      else if (this.#options.ipc || this.#options.hears === true) this.emit('message', report)
    }
    // No child_process listener names this: it exists so worker_threads.Worker (thread.ts), which wraps a ChildProcess, can relay an uncaught error as its own 'error' event.
    else if (message.type === 'crash') this.emit('crash', message.error)
    else if (message.type === 'disconnect' && this.connected) { this.#closeChannel(); this.emit('disconnect') }
    else if (message.type === 'failed') {
      const err = message.error
      // Shim finding 14: a host-routed spawn used to lose everything but
      // name/message/code/reason, so `catch (e) { e.errno }` and friends
      // read `undefined` where the local path (and Node) has the real
      // value, and every host-routed failure reported -8 even for one
      // Node (and the local path) report as ENOENT's -2.
      this.#neverStarted(Object.assign(
        new Error(err.message),
        { code: err.code ?? 'ENOEXEC' },
        err.reason === undefined ? {} : { reason: err.reason },
        err.orivonCode === undefined ? {} : { orivonCode: err.orivonCode },
        err.errno === undefined ? {} : { errno: err.errno },
        err.syscall === undefined ? {} : { syscall: err.syscall },
        err.path === undefined ? {} : { path: err.path },
        err.spawnargs === undefined ? {} : { spawnargs: err.spawnargs }
      ), err.errno ?? -8)
    } else if (message.type === 'exit') {
      // As 'crash': only worker_threads.Worker listens, which then waits for the thread's last message.
      if (message.endMarked === true) this.emit('endmarked')
      this.#finish(message.code, message.signal, true)
    }
  }

  // The guest writes this, so only a signal it may handle is taken: SIGKILL and SIGSTOP never are.
  #heard ({ signal, listening }: SignalReport): void {
    if (!listening) this.#handled.delete(signal); else if (HANDLED_SIGNALS.includes(signal)) this.#handled.add(signal)
  }

  #output (stream: StreamName, data: Uint8Array): void {
    const ack = (): void => { this.#post({ type: 'ack', stream }) }
    const target = stream === 'stdout' ? this.stdout : this.stderr
    const mode = this.#options.stdio[stream === 'stdout' ? 1 : 2]
    const redirect = this.#options.redirects?.[stream === 'stdout' ? 1 : 2]
    if (redirect !== undefined) {
      const written = writeTo(redirect, data).then(ack)
      this.#writing = Promise.all([this.#writing, written])
      return
    }
    if (target instanceof OutputStream && !this.#ended) { target.deliver(data, ack); return }
    if (mode === 'inherit') void this.#inherit[stream].sink(data)
    ack()
  }

  /** Ends the Worker and what served it. */
  #release (): void {
    const worker = this.#worker
    if (this.#takesSignals && this.#options.thread !== true) endLater(worker)
    else worker?.terminate()
    void this.#server?.dispose()
    this.#picks?.dispose()
  }

  #releaseFiles (): void {
    for (const redirect of this.#options.redirects ?? []) releaseFile(redirect)
  }

  /** Records the end once: 'exit', then 'close' when every stdio stream has closed. */
  #finish (code: number | null, signal: string | null, emitExit = true): void {
    if (this.#ended) return
    this.#ended = true
    doubtNames()
    clearTimeout(this.#killTimer)
    releaseChild(this.pid)
    this.input.close()
    this.#passing.peerGone()
    this.exitCode = code
    this.signalCode = signal
    const wasConnected = this.connected
    this.#closeChannel()
    if (!this.#lingering) this.#release()
    this.#inherit.stdout.flush()
    this.#inherit.stderr.flush()
    for (const pipe of this.#pipes.values()) pipe.close()
    const redirected = this.#options.redirects?.some((redirect, index) => index > 0 && redirect !== undefined) === true ||
      this.#options.extra?.some(({ redirect }) => redirect !== undefined) === true
    const announce = (): void => {
      // What a daemon the program left writes still goes where the program's did.
      if (!this.#lingering) this.#releaseFiles()
      this.#announceEnd(code, signal, emitExit, wasConnected)
    }
    if (redirected) void this.#writing.then(announce)
    else announce()
  }

  /** The events of a child that has ended, after its output has gone where it goes. */
  #announceEnd (code: number | null, signal: string | null, emitExit: boolean, wasConnected: boolean): void {
    // The channel closes with the process, and a listener hears so before it hears the exit, as in Node.
    if (wasConnected) fromEventLoop(() => { this.emit('disconnect') })
    // The process is gone at its exit; its pipes hold until they are read to their end.
    this.#handles?.process.release()
    if (emitExit) this.emit('exit', code, signal)
    // As Node's, 'close' waits for every pipe past stderr too.
    const outputs = this.#outputStreams().filter((stream) => !this.#shut.has(stream))
    let open = outputs.length
    const close = (enter: 'call' | 'run'): void => {
      this.#frame[enter](() => { this.emit('close', code, signal) })
      this.#frame.end()
      for (const pipe of this.#handles?.pipes ?? []) pipe.release()
    }
    const closed = (): void => { if (--open === 0) close('call') }
    if (open === 0) queueFromEventLoop(() => { close('run') })
    for (const stream of outputs) {
      stream.once('close', closed)
      // A pipe past stderr ends by its own end, which `close()` above gave it.
      if (stream === this.stdout || stream === this.stderr) stream.push(null)
      // As Node's flushStdio: a stream nobody reads is drained, so 'close' still fires.
      if (stream.listenerCount('data') === 0 && stream.listenerCount('readable') === 0) stream.resume()
    }
    this.stdin?.destroy()
  }
}
