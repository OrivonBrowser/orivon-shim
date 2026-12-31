// `worker_threads.Worker`: an app module run as a thread in the same Web
// Worker runtime child_process.fork uses (../worker/runtime-thread.ts),
// reusing ChildProcess and spawn.ts's launchChild() for the Worker lifecycle,
// its orivon.*, output backpressure and handle teardown on kill.
// parentPort traffic crosses on its own MessageChannel, never
// ChildProcess's control channel. Unlike a spawn or a fork, a thread always
// launches locally, never through the app's child host (ADR-0046's
// amendment): it is part of the context that started it, the way a Node
// thread lives and dies with its process. A thread may start threads of its
// own, as a Web Worker may start Web Workers; every thread is filed with the
// process's thread hub (../worker/thread-hub.ts) under its id.

import { processDirectory } from './directory.js'
import { EventEmitter } from 'events'
import type { Readable, Writable } from 'stream'
import { boundHere } from '../async-context/handle-frame.js'
import { invalidArgType, invalidOption, outOfRangeError, receivedText } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import type { ProcessResources } from '../globals-types.js'
import { codedError } from '../node-errors.js'
import { refuseUncloneable } from '../uncloneable.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { endedPipeBuffer, STDIN_PIPE, type PublishedStdin } from '../worker/stdin-pipe.js'
import { hasSharedMemory } from '../worker/sync-channel.js'
import { refuseUntransferable } from '../untransferable.js'
import { createWarnOnce } from '../warn-once.js'
import { createPortMail, setPortMail, transferredAway, unwrapTransferred, wrapPort } from '../worker/node-port.js'
import { unwrapPortsDeep } from '../worker/deep-ports.js'
import { carrySignals } from '../worker/signal-transfer.js'
import { snapshotEnvironmentData } from '../worker/environment-data.js'
import { hostedWorker, makesChildren, serveHostedWorkers } from '../worker/hosted-workers.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../worker/symbols.js'
import type { LinkedWorker } from '../worker/linked-worker.js'
import { pageWaits, takeThreadWorker, threadEnded } from '../worker/page-wait.js'
import { startSpares } from '../worker/spares.js'
import { ThreadEnd } from '../worker/thread-end.js'
import { threadHub, type ThreadAllocation } from '../worker/thread-hub.js'
import type { HostChildStart } from '../worker/host-protocol.js'
import { ChildProcess } from './child.js'
import { moduleAddress } from './module-address.js'
import { inFolder } from './node-program.js'
import { environmentOf, launchChild, type SpawnOptions } from './spawn.js'
import { checkExecArgv } from './worker-exec-argv.js'
import { type ResourceLimits, settledResourceLimits, startingResourceLimits } from './worker-resource-limits.js'

const warnOnce = createWarnOnce('orivon worker_threads.Worker')

// A page whose bundle also waits has its threads made where the wait does not hold them, and answers their files while it
// waits. Not in a thread, which may block and whose threads its root makes.
if ((globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] === undefined) startSpares()
const SHARE_ENV = Symbol.for('nodejs.worker_threads.SHARE_ENV')

/** The name a thread has when `name` is not given, and the one a script given as a string runs under. */
const DEFAULT_THREAD_NAME = 'WorkerThread'
const EVAL_FILENAME = '[worker eval]'

/** A statement only a module may have, as node-runner.js reads it (that file is served as it stands and imports nothing). */
const MODULE_SYNTAX = /^\s*(import\s*[\w*{'"]|export\s+[\w*{])/m

/** `start` with the text of `file` as the thread's script, where the site's folder holds that file; `start` as it is where not. */
async function writtenScript<T extends object> (file: string, start: T): Promise<T | (T & { evalSource: string, evalFile: string, evalModule: boolean })> {
  if (!await inFolder(file)) return start
  const fs = await import('../fs/promises.js')
  const source = String(await fs.default.readFile(file, 'utf8'))
  const evalModule = file.endsWith('.mjs') || (!file.endsWith('.cjs') && MODULE_SYNTAX.test(source))
  return { ...start, evalSource: `${source.startsWith('#!') ? '//' : ''}${source}`, evalFile: file, evalModule }
}

/** What the thread is given, taken inside `new Worker()` as Node takes it: a clone, so what the program changes
 * afterwards is not the thread's, with `transferList`'s buffers and ports moved into it, and `DataCloneError` thrown
 * here for anything that cannot be carried. A port in `workerData` wherever it sits is the same one as in the list
 * (../worker/deep-ports.ts). */
function takenNow (workerData: unknown, transferList: Transferable[]): { data: unknown, list: Transferable[] } {
  return structuredClone({ data: workerData, list: transferList }, { transfer: transferList })
}

export interface WorkerOptions {
  readonly workerData?: unknown
  readonly transferList?: readonly unknown[]
  readonly stdin?: boolean
  readonly stdout?: boolean
  readonly stderr?: boolean
  readonly env?: SpawnOptions['env'] | typeof SHARE_ENV
  readonly argv?: readonly unknown[]
  readonly execArgv?: readonly string[]
  readonly resourceLimits?: Readonly<Record<string, unknown>>
  readonly trackUnmanagedFds?: boolean
  readonly eval?: boolean
  readonly name?: string
}

/** The names of V8's heap statistics, in the order Node reports them. */
export interface HeapStatistics {
  total_heap_size: number
  total_heap_size_executable: number
  total_physical_size: number
  total_available_size: number
  used_heap_size: number
  heap_size_limit: number
  malloced_memory: number
  peak_malloced_memory: number
  does_zap_garbage: number
  number_of_native_contexts: number
  number_of_detached_contexts: number
  total_global_handles_size: number
  used_global_handles_size: number
  external_memory: number
}

/** What a thread's runtime publishes; absent in the root. */
const registeredAsThread = (): unknown => (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]

/** A signal means the thread was killed (terminate(), or a revoked grant): Node reports that as exit code 1, never the signal itself, since worker_threads has no OS signals. */
function exitCodeOf (child: ChildProcess): number {
  return child.signalCode !== null ? 1 : (child.exitCode ?? 0)
}

function validateArray (value: unknown, name: string): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw invalidOption(name, 'an instance of Array', value)
}

function notRunning (): Error {
  return codedError(Error, 'ERR_WORKER_NOT_RUNNING', 'Worker instance not running')
}

/** The ids and the link a thread's start carries, left out when absent (`exactOptionalPropertyTypes`). */
function idFields (allocation: ThreadAllocation): { idBlock?: ThreadAllocation['idBlock'], idCounter?: ThreadAllocation['idCounter'] } {
  return {
    ...(allocation.idBlock !== undefined ? { idBlock: allocation.idBlock } : {}),
    ...(allocation.idCounter !== undefined ? { idCounter: allocation.idCounter } : {})
  }
}

/** The realm's list of pending resources, which `process` registers when it installs; none where no `process` was installed. */
const processResources = (): ProcessResources | undefined => (globalThis as Record<symbol, ProcessResources | undefined>)[Symbol.for('orivon.process.resources')]

/** A thread's descriptor 0 is the process's, as Node's is, whatever its `process.stdin` is fed by. */
function threadStdin (): { stdinPipe?: SharedArrayBuffer } {
  if (!hasSharedMemory()) return {}
  return { stdinPipe: (globalThis as unknown as Record<symbol, PublishedStdin | undefined>)[STDIN_PIPE]?.buffer ?? endedPipeBuffer() }
}

/** Node's `validateNumber(value, name, 0, Number.MAX_SAFE_INTEGER)` of one field of `worker.cpuUsage(prev)`. */
function validateCpuField (value: unknown, name: string): void {
  if (typeof value !== 'number') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" property must be of type number. ${receivedText(value)}`)
  if (Number.isNaN(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) throw outOfRangeError(name, '>= 0 && <= 9007199254740991', value)
}

export class Worker extends EventEmitter {
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  readonly #threadId: number
  readonly #threadName: string
  readonly #child: ChildProcess
  readonly #port: ReturnType<typeof wrapPort>
  readonly #outerLiveness: { ref: () => void, unref: () => void } | undefined
  readonly #releaseFromHub: () => void
  readonly #startedAt = performance.now()
  #limits: ResourceLimits
  #refd = true
  #exited = false
  #exitCode: number | undefined
  #exit: Promise<number | undefined> | undefined
  #listed: object | undefined

  constructor (filename: string | URL, options: WorkerOptions = {}) {
    super()
    // Node reads `options` unguarded, so a null one fails on the first property, not with a message of its own.
    if (options.execArgv) validateArray(options.execArgv, 'execArgv')
    let argv: string[] = []
    if (options.argv) {
      validateArray(options.argv, 'argv')
      argv = options.argv.map(String)
    }

    // `eval` is read as Node reads it: any truthy value asks for the string to be run as code.
    const origin = globalThis.location?.origin
    let url = ''
    let path = EVAL_FILENAME
    let file: string | undefined
    let built = false
    if (options.eval) {
      if (typeof filename !== 'string') {
        throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.eval' must be false when 'filename' is not a string. Received ${String(options.eval)}`)
      }
    } else if (filename instanceof URL) {
      if (filename.protocol === 'data:') {
        throw refuseShim('worker_threads.Worker', 'unimplemented', 'a data: URL as the thread\'s script is not supported: pass a module path, or the code as a string with eval: true')
      }
      ;({ url, file, built } = moduleAddress(filename, processDirectory(), origin as string, 'worker_threads.Worker', 'a thread'))
      path = new URL(url).pathname
    } else if (typeof filename !== 'string') {
      throw invalidArgType('filename', 'of type string or an instance of URL', filename)
    } else if (filename.startsWith('/') || /^\.\.?[\\/]/.test(filename)) {
      ;({ url, file, built } = moduleAddress(filename, processDirectory(), origin as string, 'worker_threads.Worker', 'a thread'))
      path = new URL(url).pathname
    } else {
      throw codedError(TypeError, 'ERR_WORKER_PATH', `The worker script or module filename must be an absolute path or a relative path starting with './' or '../'. Received "${filename}"`)
    }

    let env: Record<string, string>
    if (typeof options.env === 'object' && options.env !== null) {
      env = Object.fromEntries(Object.entries(options.env).map(([key, value]) => [key, `${String(value)}`]))
    } else if (options.env === undefined || options.env === null) {
      env = environmentOf(undefined)
    } else if (options.env === SHARE_ENV) {
      warnOnce('env: SHARE_ENV', 'a thread runs in its own realm: it gets a copy of the environment, never one truly shared with its parent')
      env = environmentOf(undefined)
    } else {
      throw invalidOption('env', 'of type object or one of undefined, null, or worker_threads.SHARE_ENV', options.env)
    }

    let name = DEFAULT_THREAD_NAME
    if (options.name) {
      if (typeof options.name !== 'string') throw invalidOption('name', 'of type string', options.name)
      name = options.name.trim()
    }

    const execArgv = (options.execArgv ?? []).map(String)
    checkExecArgv(execArgv)
    if (execArgv.some((flag) => !flag.replace(/_/g, '-').startsWith('--unhandled-rejections='))) {
      warnOnce('execArgv', 'a thread runs in a Web Worker, which takes no native runtime flags')
    }
    if (options.resourceLimits !== undefined) {
      warnOnce('resourceLimits', "a thread's memory and stack limits are not enforced")
    }

    const hub = threadHub()
    const allocation = hub.allocate()
    this.#threadId = allocation.id
    this.#threadName = name
    this.#limits = startingResourceLimits(options.resourceLimits)

    // Node reads a truthy `transferList` as a list of what to transfer, and finds a string or an object in it no such thing.
    if (options.transferList && !Array.isArray(options.transferList)) throw new DOMException('Found invalid value in transferList.', 'DataCloneError')
    // A marked object is refused on the value the program gave: the port unwrapping below copies a container that holds a port, and a copy carries no mark.
    refuseUncloneable(options.workerData)
    const signals = carrySignals(options.workerData, options.transferList ?? [])
    const workerData = unwrapPortsDeep(signals.value)
    const transferList = signals.list.map(unwrapTransferred) as Transferable[]
    refuseUntransferable(transferList)
    const taken = takenNow(workerData, transferList)
    signals.commit()
    transferredAway(options.transferList ?? [])
    const environmentData = snapshotEnvironmentData()

    const threadArgv = ['node', path, ...argv]
    const label = `worker_threads ${path}`

    const child = new ChildProcess({ spawnfile: 'node', spawnargs: threadArgv, stdio: ['pipe', 'pipe', 'pipe'], ipc: false, serialization: 'json', thread: true })
    this.#child = child
    child.once('spawn', () => {
      // Node reports the limits it was given until the thread is up, and the given ones over its defaults after.
      this.#limits = settledResourceLimits(options.resourceLimits)
      this.emit('online')
    })
    child.on('error', (error: unknown) => { this.emit('error', error) })
    // The root offers to make its threads' threads where they can block: a thread is told, and tells its own.
    const hostsThreads = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true && (hub.requestWorker !== undefined || registeredAsThread() === undefined)
    if (hostsThreads && hub.requestWorker === undefined) serveHostedWorkers(hub)
    const control = new MessageChannel()
    hub.register(this.#threadId, control.port1)
    this.#releaseFromHub = hub.adopt(() => { void this.terminate() })
    // 'close' always fires, unlike 'exit': a start that never gets going (`fail()`, or the
    // host-routed 'failed' path) skips 'exit' entirely, and used to leave this thread's own ref on
    // its outer fork forever, which kept that fork from ever exiting on its own.
    // The thread's uncaught error follows its last message and comes before 'exit', as Node's does.
    let crashed: { error: unknown } | undefined
    child.on('crash', (error: unknown) => { crashed = { error } })
    child.on('endmarked', () => { end.announced = true })
    child.once('close', () => {
      // The wait ends on another event of the platform: 'exit' keeps the context 'close' is told in, as Node's does.
      end.wait(boundHere(() => {
        this.#exitCode = exitCodeOf(child)
        this.#exited = true
        this.#releaseOuterRef()
        this.#releaseFromHub()
        threadEnded(child)
        if (this.#listed !== undefined) processResources()?.remove(this.#listed)
        hub.unregister(this.#threadId)
        try {
          if (crashed !== undefined) this.emit('error', crashed.error)
        } finally {
          this.emit('exit', this.#exitCode)
        }
      }))
    })

    this.stdin = options.stdin === true ? child.stdin : null
    // Always Readables, as Node's are: `stdout`/`stderr: true` only turns off the automatic pipe
    // to this realm's own output below, it does not withhold the stream itself.
    this.stdout = child.stdout
    this.stderr = child.stderr
    // Not exposed: read anyway (the ack backpressure needs a reader) and forward to this realm's own output, as Node pipes an unpiped stream to its parent's.
    const parentProcess = (globalThis as unknown as { process?: { stdout: { write: (chunk: unknown) => unknown }, stderr: { write: (chunk: unknown) => unknown } } }).process
    if (options.stdout !== true) child.stdout?.on('data', (chunk: Uint8Array) => { parentProcess?.stdout.write(chunk) })
    if (options.stderr !== true) child.stderr?.on('data', (chunk: Uint8Array) => { parentProcess?.stderr.write(chunk) })

    const portChannel = new MessageChannel()
    const mail = createPortMail()
    if (mail !== undefined) setPortMail(portChannel.port1, mail[0])
    // This end holds nothing by itself: what keeps the creator running is the Worker, until `unref`.
    this.#port = wrapPort(portChannel.port1, () => {})
    const end = new ThreadEnd(this.#port, (value) => { this.emit('message', value) })
    this.#port.on('message', (value: unknown) => { end.receive(value) })
    this.#port.on('messageerror', (value: unknown) => { this.emit('messageerror', value) })
    // What `process.getActiveResourcesInfo()` and `_getActiveHandles()` list for a Worker in Node is its public port, held only while the
    // Worker is ref'd, running and has a 'message' listener; this handle answers that, and ref and unref go to the Worker as the port's do.
    const listed = {
      hasRef: (): boolean => !this.#exited && this.#refd && this.listenerCount('message') > 0,
      ref: (): void => { this.ref() },
      unref: (): void => { this.unref() }
    }
    this.#listed = listed
    processResources()?.add('MessagePort', listed)

    // A ref'd Worker keeps a forked child or a thread alive, as a ref'd thread does in real Node; absent outside a fork, where nothing here ever exits on its own.
    this.#outerLiveness = (globalThis as unknown as Record<symbol, { ref: () => void, unref: () => void } | undefined>)[FORK_LIVENESS_SYMBOL]
    this.#outerLiveness?.ref()

    const threadStart = {
      type: 'thread' as const,
      url,
      argv: threadArgv,
      execArgv: options.execArgv !== undefined ? execArgv : [...((globalThis.process as { execArgv?: readonly string[] }).execArgv ?? [])],
      env,
      cwd: processDirectory(),
      threadId: this.#threadId,
      pid: globalThis.process.pid,
      ppid: globalThis.process.ppid,
      workerData: taken.data,
      name,
      resourceLimits: settledResourceLimits(options.resourceLimits),
      environmentData,
      parentPort: portChannel.port2,
      ...(mail !== undefined ? { parentMail: mail[1] } : {}),
      endMark: end.token,
      stdin: options.stdin === true,
      stdout: options.stdout === true,
      stderr: options.stderr === true,
      ...threadStdin(),
      control: control.port2,
      ...(hostsThreads ? { hostsThreads, ...(makesChildren(hub) ? { hostsChildren: true } : {}) } : {}),
      ...idFields(allocation),
      ...(options.eval ? { evalSource: filename as string } : {})
    }
    // `viaHost: false` -- ADR-0046's Decision: a thread is part of the
    // context that starts it (a `SharedArrayBuffer`/`WebAssembly.Memory` in
    // `workerData` must reach it), so it always launches as a local Worker,
    // never through the app's child host. `launchChild()`'s host branch,
    // the only reader of its `hostStart` argument, never runs when `viaHost`
    // is false, so the cast below never has to be a real `HostChildStart` --
    // `HostChildStart` no longer has a thread member at all.
    // Where a root makes this realm's threads (../worker/hosted-workers.ts), the request leaves before `new Worker` returns.
    const request = hub.requestWorker
    let createWorker = request === undefined ? undefined : (workerName: string): globalThis.Worker | LinkedWorker => hostedWorker(request, workerName)
    // On a page that waits, the thread is asked for before `new Worker` returns, of a realm the wait does not hold.
    if (createWorker === undefined && pageWaits()) createWorker = (workerName) => takeThreadWorker(child, workerName)
    // A file the program wrote in the site's folder is run from its text. A page that waits starts its thread before
    // `new Worker` returns, and reads nothing first.
    const written = file !== undefined && !built && createWorker === undefined && file.startsWith(`${VIRTUAL_ROOT}/`) ? file : undefined
    const local = written === undefined ? () => threadStart : async () => await writtenScript(written, threadStart)
    void launchChild(child, label, threadStart as unknown as HostChildStart, local, [portChannel.port2, control.port2, ...taken.list], false, createWorker, createWorker !== undefined)
  }

  /** The thread's id, one counter per process, and -1 once it has exited, as Node's. */
  get threadId (): number {
    return this.#exited ? -1 : this.#threadId
  }

  /** The `name` option, trimmed, or `WorkerThread`; `null` once the thread has exited. */
  get threadName (): string | null {
    return this.#exited ? null : this.#threadName
  }

  /** Node's limits object: never enforced here, and `{}` once the thread has exited. */
  get resourceLimits (): Partial<ResourceLimits> {
    return this.#exited ? {} : { ...this.#limits }
  }

  postMessage (value: unknown, transferList?: readonly unknown[]): void {
    if (this.#exited) return
    this.#port.postMessage(value, transferList)
  }

  /** Ends the thread now, as Node's does with code 1, whatever it was doing; resolves once it has, and with `undefined` for a thread that had already exited, as Node's does. */
  terminate (callback?: (error: Error | null, exitCode: number) => void): Promise<number | undefined> {
    this.ref()
    if (typeof callback === 'function') {
      ;(globalThis as { process?: { emitWarning?: (...args: unknown[]) => void } }).process?.emitWarning?.(
        'Passing a callback to worker.terminate() is deprecated. It returns a Promise instead.', 'DeprecationWarning', 'DEP0132')
      if (this.#exited) return Promise.resolve(undefined)
      this.once('exit', (code: number) => { callback(null, code) })
    }
    if (this.#exitCode !== undefined) return Promise.resolve(undefined)
    this.#exit ??= new Promise((resolve) => { this.once('exit', (code: number) => { resolve(code) }) })
    this.#child.kill()
    return this.#exit
  }

  ref (): void {
    // Node's ref() after the thread has already exited is a no-op (measured): there is no longer
    // a liveness to take a reference against.
    if (this.#exited || this.#refd) return
    this.#refd = true
    this.#outerLiveness?.ref()
  }

  unref (): void {
    if (this.#exited || !this.#refd) return
    this.#releaseOuterRef()
  }

  /**
   * V8's statistics for the thread's heap, as Node's names them. A page cannot read another realm's heap: the numbers
   * are the realm's `performance.memory` where the platform has one, which is the heap of whatever started the thread.
   */
  async getHeapStatistics (): Promise<HeapStatistics> {
    if (this.#exited) throw notRunning()
    const memory = (globalThis.performance as unknown as { memory?: { totalJSHeapSize?: number, usedJSHeapSize?: number, jsHeapSizeLimit?: number } }).memory
    const total = memory?.totalJSHeapSize ?? 0
    const used = memory?.usedJSHeapSize ?? 0
    const limit = memory?.jsHeapSizeLimit ?? 0
    return {
      total_heap_size: total,
      total_heap_size_executable: 0,
      total_physical_size: total,
      total_available_size: Math.max(limit - used, 0),
      used_heap_size: used,
      heap_size_limit: limit,
      malloced_memory: 0,
      peak_malloced_memory: 0,
      does_zap_garbage: 0,
      number_of_native_contexts: 1,
      number_of_detached_contexts: 0,
      total_global_handles_size: 0,
      used_global_handles_size: 0,
      external_memory: 0
    }
  }

  /** `{ user, system }` in microseconds, less `prev` when given: the wall time since the thread started, as the page's `process.cpuUsage()` estimates, all of it user time. */
  cpuUsage (prev?: { user: number, system: number }): Promise<{ user: number, system: number }> {
    if (prev) {
      if (typeof prev !== 'object' || Array.isArray(prev)) throw invalidArgType('prev', 'of type object', prev)
      validateCpuField(prev.user, 'prev.user')
      validateCpuField(prev.system, 'prev.system')
    }
    if (this.#exited) return Promise.reject(notRunning())
    const user = Math.round((performance.now() - this.#startedAt) * 1000)
    return Promise.resolve({ user: user - (prev?.user ?? 0), system: 0 - (prev?.system ?? 0) })
  }

  /** A page has no way to take a V8 snapshot of a Web Worker. */
  async getHeapSnapshot (): Promise<never> {
    if (this.#exited) throw notRunning()
    throw refuseShim('worker_threads.Worker.getHeapSnapshot', 'not-applicable', 'a page cannot take a V8 heap snapshot of a Web Worker')
  }

  async startCpuProfile (): Promise<never> {
    if (this.#exited) throw notRunning()
    throw refuseShim('worker_threads.Worker.startCpuProfile', 'not-applicable', 'a page has no profiler to start in a Web Worker')
  }

  async startHeapProfile (): Promise<never> {
    if (this.#exited) throw notRunning()
    throw refuseShim('worker_threads.Worker.startHeapProfile', 'not-applicable', 'a page has no profiler to start in a Web Worker')
  }

  #releaseOuterRef (): void {
    if (!this.#refd) return
    this.#refd = false
    this.#outerLiveness?.unref()
  }
}

// Kept under Node's name: a bundle renames a class whose name another module of the bundle already holds (`Worker2`).
Object.defineProperty(Worker, 'name', { value: 'Worker', configurable: true })
