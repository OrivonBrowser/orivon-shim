// Node's ChildProcess, over a Worker (../worker/). Output a program writes
// reaches `stdout`/`stderr` as Buffers; the Worker sends its next chunk only
// once the page has taken this one, so an unread stream pauses the program.
// `kill()` terminates the Worker, which is a real kill, and closes every
// handle it held.

import { Buffer } from 'buffer'
import { EventEmitter } from 'events'
import { Readable, Writable } from 'stream'
import { codedError } from '../node-errors.js'
import { signalName as linuxSignalName, signalNumber } from '../wasix/signal-names.js'
import { lineSink } from '../wasi/stdio.js'
import { registerChild, releaseChild } from './pids.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'
import type { OrivonServer } from '../worker/orivon-server.js'
import { isInternalMessage, type FromWorker, type StreamName, type ToWorker, type WorkerLike } from '../worker/protocol.js'

export type StdioMode = 'pipe' | 'ignore' | 'inherit'

export interface ChildOptions {
  readonly spawnfile: string
  readonly spawnargs: readonly string[]
  readonly stdio: readonly [StdioMode, StdioMode, StdioMode]
  readonly ipc: boolean
  readonly serialization: 'json' | 'advanced'
  /** The address of a script of the site the child's Worker loads, where it loads one: a start the browser refuses with no reason names it. */
  readonly script?: string
  /** A `worker_threads` thread: part of the process that started it, so it takes no pid and `process.kill` and the pending-resource list never see it as a child. */
  readonly thread?: boolean
}

const SIGNALS: Readonly<Record<number, string>> = { 1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 6: 'SIGABRT', 9: 'SIGKILL', 15: 'SIGTERM' }

function signalName (signal: string | number | undefined): string {
  if (signal === undefined) return 'SIGTERM'
  if (typeof signal === 'number') {
    const name = SIGNALS[signal]
    if (name === undefined) throw codedError(TypeError, 'ERR_UNKNOWN_SIGNAL', `Unknown signal: ${signal}`)
    return name
  }
  if (!/^SIG[A-Z0-9]+$/.test(signal)) throw codedError(TypeError, 'ERR_UNKNOWN_SIGNAL', `Unknown signal: ${signal}`)
  return signal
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
  #ack: (() => void) | undefined

  constructor () {
    super({ autoDestroy: true, emitClose: true })
  }

  deliver (data: Uint8Array, ack: () => void): void {
    if (this.push(Buffer.from(data))) ack()
    else this.#ack = ack
  }

  override _read (): void {
    const ack = this.#ack
    this.#ack = undefined
    ack?.()
  }
}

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
  readonly #options: ChildOptions
  #worker: WorkerLike | undefined
  #server: OrivonServer | undefined
  #queued: ToWorker[] = []
  #ended = false
  #killing = false
  #started = false
  /** Set for a program that hears signals and takes a new terminal size (a WASIX one). */
  #takesSignals = false
  readonly #inherit: Record<StreamName, ReturnType<typeof lineSink>>

  constructor (options: ChildOptions) {
    super()
    this.#options = options
    this.spawnfile = options.spawnfile
    this.spawnargs = options.spawnargs
    this.connected = options.ipc
    const [stdinMode, stdoutMode, stderrMode] = options.stdio
    this.stdin = stdinMode === 'pipe' ? this.#stdinStream() : null
    this.stdout = stdoutMode === 'pipe' ? new OutputStream() : null
    this.stderr = stderrMode === 'pipe' ? new OutputStream() : null
    this.stdio = [this.stdin, this.stdout, this.stderr]
    this.#inherit = { stdout: lineSink((line) => console.log(line)), stderr: lineSink((line) => console.error(line)) }
    // Node's own spawn/fork assign `pid` synchronously, before either ever
    // returns (measured; shim finding 9) -- `attach()` used to be where this
    // happened, which was fine while launching was itself synchronous, but a
    // host-routed child's own `attach()` now runs at least a microtask (and,
    // on a slow first connection, much longer) after `spawn()`/`fork()`
    // already handed the caller this object with `pid` still unset.
    this.pid = options.thread === true ? undefined : registerChild(this)
  }

  /** The Worker is running the child: flush what was written before it existed. */
  attach (worker: WorkerLike, server: OrivonServer): void {
    this.#worker = worker
    this.#server = server
    worker.onmessage = (event: MessageEvent<FromWorker>) => { this.#receive(event.data) }
    worker.onerror = (event) => {
      event.preventDefault()
      // Before 'started', the Worker never ran the child: a spawn failure, with its reason.
      if (!this.#started) {
        this.emit('error', Object.assign(new Error(failedStart(event.message, this.#options.script)), { code: 'ENOEXEC' }))
        this.#finish(-8, null, false)
      } else this.#finish(null, 'SIGABRT')
    }
    for (const message of this.#queued) worker.postMessage(message)
    this.#queued = []
  }

  /** The child never started: Node's order is 'error', then 'close'. */
  fail (error: Error): void {
    queueFromEventLoop(() => {
      if (this.#ended) return
      this.emit('error', error)
      this.#finish((error as { errno?: number }).errno ?? -1, null, false)
    })
  }

  /** Stops the child now; 'exit' follows asynchronously, as it does in Node. */
  kill (signal?: string | number): boolean {
    if (signal === 0) return !this.#ended && !this.#killing
    if (this.#takesSignals) {
      const sent = this.#signalProgram(signal)
      if (sent !== undefined) return sent
    }
    const name = signalName(signal)
    if (this.#ended || this.#killing) return false
    this.#killing = true
    this.killed = true
    this.#worker?.terminate()
    queueFromEventLoop(() => { this.#finish(null, name) })
    return true
  }

  /**
   * Hands `signal` to a program that can take it: it may handle it and go on, so the child ends only when it says so, with
   * its own code or by the signal. Undefined for SIGKILL, which ends the child here and now.
   */
  #signalProgram (signal: string | number | undefined): boolean | undefined {
    const number = typeof signal === 'number' ? signal : signalNumber(signal ?? 'SIGTERM')
    if (number === undefined || signalNumber(linuxSignalName(number)) !== number) {
      throw codedError(TypeError, 'ERR_UNKNOWN_SIGNAL', `Unknown signal: ${String(signal)}`)
    }
    if (linuxSignalName(number) === 'SIGKILL') return undefined
    if (this.#ended || this.#killing) return false
    this.killed = true
    this.#post({ type: 'signal', signal: number })
    return true
  }

  /** Not Node's: the terminal of a program spawned with `terminal` has a new size, which it hears as SIGWINCH. */
  resize (columns: number, rows: number): void {
    if (this.#takesSignals && !this.#ended) this.#post({ type: 'resize', columns, rows })
  }

  /** True once the child has ended or is being killed: nothing more should start it. */
  get stopped (): boolean { return this.#ended || this.#killing }

  send (message: unknown, ...rest: unknown[]): boolean {
    const callback = rest.find((arg): arg is (error: Error | null) => void => typeof arg === 'function')
    if (!this.#options.ipc) throw codedError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed')
    if (!this.connected) {
      const error = codedError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed')
      queueFromEventLoop(() => { if (callback === undefined) this.emit('error', error); else callback(error) })
      return false
    }
    const payload = this.#options.serialization === 'json' ? JSON.parse(JSON.stringify(message) ?? 'null') as unknown : message
    this.#post({ type: 'ipc', message: payload })
    if (callback !== undefined) queueFromEventLoop(() => { callback(null) })
    return true
  }

  disconnect (): void {
    if (!this.connected) throw codedError(Error, 'ERR_IPC_DISCONNECTED', 'IPC channel is already disconnected')
    this.connected = false
    this.#post({ type: 'disconnect' })
    queueFromEventLoop(() => { this.emit('disconnect') })
  }

  ref (): void {}
  unref (): void {}

  #post (message: ToWorker): void {
    if (this.#worker === undefined) this.#queued.push(message)
    else this.#worker.postMessage(message)
  }

  #stdinStream (): Writable {
    return new Writable({
      autoDestroy: true,
      emitClose: true,
      write: (chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk
        this.#post({ type: 'stdin', data: new Uint8Array(bytes) })
        callback()
      },
      final: (callback: (error?: Error | null) => void) => { this.#post({ type: 'stdin-end' }); callback() }
    })
  }

  #receive (message: FromWorker): void {
    if (message.type === 'started') { this.#started = true; this.#takesSignals = message.takesSignals === true; this.emit('spawn') }
    else if (message.type === 'output') this.#output(message.stream, message.data)
    else if (message.type === 'ipc') this.emit(isInternalMessage(message.message) ? 'internalMessage' : 'message', message.message)
    // No child_process listener names this: it exists so worker_threads.Worker (thread.ts), which wraps a ChildProcess, can relay an uncaught error as its own 'error' event.
    else if (message.type === 'crash') this.emit('crash', message.error)
    else if (message.type === 'disconnect' && this.connected) { this.connected = false; this.emit('disconnect') }
    else if (message.type === 'failed') {
      const err = message.error
      // Shim finding 14: a host-routed spawn used to lose everything but
      // name/message/code/reason, so `catch (e) { e.errno }` and friends
      // read `undefined` where the local path (and Node) has the real
      // value, and every host-routed failure reported -8 even for one
      // Node (and the local path) report as ENOENT's -2.
      this.emit('error', Object.assign(
        new Error(err.message),
        { code: err.code ?? 'ENOEXEC' },
        err.reason === undefined ? {} : { reason: err.reason },
        err.errno === undefined ? {} : { errno: err.errno },
        err.syscall === undefined ? {} : { syscall: err.syscall },
        err.path === undefined ? {} : { path: err.path },
        err.spawnargs === undefined ? {} : { spawnargs: err.spawnargs }
      ))
      this.#finish(err.errno ?? -8, null, false)
    } else if (message.type === 'exit') this.#finish(message.code, message.signal, true)
  }

  #output (stream: StreamName, data: Uint8Array): void {
    const ack = (): void => { this.#post({ type: 'ack', stream }) }
    const target = stream === 'stdout' ? this.stdout : this.stderr
    const mode = this.#options.stdio[stream === 'stdout' ? 1 : 2]
    if (target instanceof OutputStream) { target.deliver(data, ack); return }
    if (mode === 'inherit') void this.#inherit[stream].sink(data)
    ack()
  }

  /** Records the end once: 'exit', then 'close' when every stdio stream has closed. */
  #finish (code: number | null, signal: string | null, emitExit = true): void {
    if (this.#ended) return
    this.#ended = true
    releaseChild(this.pid)
    this.exitCode = code
    this.signalCode = signal
    const wasConnected = this.connected
    this.connected = false
    this.#worker?.terminate()
    void this.#server?.dispose()
    this.#inherit.stdout.flush()
    this.#inherit.stderr.flush()
    // The channel closes with the process, and a listener hears so before it hears the exit, as in Node.
    if (wasConnected) fromEventLoop(() => { this.emit('disconnect') })
    if (emitExit) this.emit('exit', code, signal)
    const outputs = [this.stdout, this.stderr].filter((stream): stream is Readable => stream !== null)
    let open = outputs.length
    const closed = (): void => { if (--open === 0) this.emit('close', code, signal) }
    if (open === 0) queueFromEventLoop(() => { this.emit('close', code, signal) })
    for (const stream of outputs) {
      stream.once('close', closed)
      stream.push(null)
      // As Node's flushStdio: a stream nobody reads is drained, so 'close' still fires.
      if (stream.listenerCount('data') === 0 && stream.listenerCount('readable') === 0) stream.resume()
    }
    this.stdin?.destroy()
  }
}
