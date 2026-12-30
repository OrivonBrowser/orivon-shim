// Inside the Worker: gives an app module the Node process a forked child
// has (argv, env, send/'message', disconnect, exit, stdio) and the same
// shim globals and orivon an app tab has, then imports it. setupChildProcess
// is the part a thread needs too (runtime-thread.ts): argv/env/cwd, output
// posting, process.exit ending only the child, and uncaught-error handling.
// IPC (send/connected/disconnect) is fork-only, since a thread has none.

import { rejectionHandler, rejectionMode, type RejectingProcess } from './rejection-mode.js'
import { Buffer } from 'buffer'
import { Readable } from 'stream'
import { PipeEnd, PROCESS_PIPES } from '../child-process/extra-pipe.js'
import { HandleChannel, sendArguments } from '../child-process/send-handle.js'
import { installSignals, isSignalDelivery } from '../child-signals.js'
import { asksForGc, exposeGc } from '../expose-gc.js'
import { useMaker } from './child-threads.js'
import { codeIsOver, tellsOfWorkers } from './child-over.js'
import { installGlobals } from '../globals.js'
import { Console } from '../polyfills/console-class.js'
import { createRequire } from '../polyfills/module.js'
import type { GlobalsTarget, ProcessHost, ProcessResources, ShimProcess } from '../globals-types.js'
import { NODE_IDENTITY } from '../node-identity.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../virtual-root.js'
import { Liveness, trackScope } from './liveness.js'
import { heldProgram, programAt } from './held-program.js'
import { loadModule } from './missing-module.js'
import { createOrivonClient } from './orivon-client.js'
import { messageStdin, pipeStdin, publishStdin } from './stdin-stream.js'
import type { PageMail } from './page-wait.js'
import { type RealmsKnown, setRealmsKnown } from './realm-views.js'
import { notesToParent } from './notes.js'
import type { ParentChannel } from './parent.js'
import { FORK_LIVENESS_SYMBOL } from './symbols.js'
import { sayOver, programsOver } from './end-later.js'
import { isInternalMessage, type ForkStart, type FromWorker, type StreamName, type ToWorker } from './protocol.js'

export interface ForkScope extends GlobalsTarget {
  orivon?: unknown
  Buffer?: unknown
  fetch?: (...args: never[]) => Promise<unknown>
  require?: unknown
  console?: Record<string, unknown>
  close (): void
  addEventListener (type: 'error' | 'unhandledrejection', listener: (event: Event) => void): void
}

import type { SendCallback } from '../child-process/send-handle.js'

/** Thrown by process.exit to unwind the code after it; the runtime swallows it. */
class ChildExit extends Error {}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

type BaseProcess = Mutable<ShimProcess> & { stdin: Readable }

interface ForkProcess extends BaseProcess {
  connected: boolean
  send (message: unknown, ...rest: unknown[]): boolean
  disconnect (): void
  _send (message: unknown, ...rest: unknown[]): boolean
  _disconnect (): void
  /** Node's `Control` of the IPC channel, of which a fork has `ref` and `unref`: what holds the child alive. */
  channel: { ref (): void, unref (): void }
  _handleQueue: null
  _pendingMessage: null
}

export interface ChildProcessSetup {
  readonly proc: BaseProcess
  readonly liveness: Liveness
  readonly write: (stream: StreamName) => BaseProcess['stdout']['write']
  /** A `stdin` message's data, or `null` for its end. */
  readonly feedStdin: (data: Uint8Array | null) => void
  /** Posts 'exit' and closes the scope; each caller decides what still counts as pending. */
  readonly end: (code: number | null, signal?: string | null) => void
  /** The child is killed: its code stops, and it says `over` once every program it started is gone. */
  readonly leave: () => void
  /** An uncaught error or rejection: the capture callback or an app 'uncaughtException' listener may take it, otherwise it ends the child with code 1. */
  readonly crash: (error: unknown, fromPromise?: boolean) => boolean
}

/** Standard input holds the child while it is being read and has not ended, as Node's pipe does; `pause()` lets go. */
function holdWhileRead (stdin: Readable, liveness: Liveness): void {
  const reference = { held: false, referenced: true }
  const listed = {}
  const sync = (): void => {
    const wanted = reference.referenced && !stdin.readableEnded && !stdin.destroyed && (stdin.readableFlowing === true || stdin.listenerCount('readable') > 0)
    if (wanted === reference.held) return
    reference.held = wanted
    const resources = (globalThis as unknown as Record<symbol, ProcessResources | undefined>)[Symbol.for('orivon.process.resources')]
    if (wanted) { liveness.ref(); resources?.add('PipeWrap', listed) } else { liveness.unref(); resources?.remove(listed) }
  }
  // 'resume' comes a tick after the call; the others are told at once, so the count is read once the call is done.
  for (const event of ['resume', 'pause', 'end', 'close', 'newListener', 'removeListener'] as const) {
    stdin.on(event, () => { queueMicrotask(sync) })
  }
  // A pipe's own, which Node's `process.stdin` has.
  Object.assign(stdin, {
    ref: () => { reference.referenced = true; sync(); return stdin },
    unref: () => { reference.referenced = false; sync(); return stdin }
  })
}

function serialize (message: unknown, serialization: ForkStart['serialization']): unknown {
  return serialization === 'json' ? JSON.parse(JSON.stringify(message) ?? 'null') : message
}

/**
 * The Node process a forked child and a thread both get: argv/env/cwd,
 * stdout/stderr posting, process.exit ending only this child, and uncaught
 * errors reaching 'error' the same way Node's would. Node's rule for when a
 * child ends on its own applies to both: nothing pending, and whatever each
 * caller's own ref counts as still open (an IPC channel for a fork, a ref'd
 * parentPort listener for a thread).
 */
export function setupChildProcess (scope: ForkScope, parent: ParentChannel, start: { type: 'fork' | 'thread', argv: readonly string[], env: Readonly<Record<string, string>>, cwd: string, pid?: number, ppid?: number, orivon: MessagePort, stdinPipe?: SharedArrayBuffer, orivonMail?: PageMail, execArgv?: readonly string[], realms?: RealmsKnown }): ChildProcessSetup {
  // The runtime installed these before its polyfills loaded (early-globals.ts); a test scope has none yet.
  if (scope.process === undefined) installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, scope)
  const proc = scope.process as BaseProcess
  let exited = false
  let ending = false
  // What a 'beforeExit' listener left to run in promises and ticks runs before the child ends, as Node drains them after
  // the event; what it left pending keeps the child alive, and the event comes again once that is done.
  const liveness: Liveness = new Liveness(() => {
    if (exited || ending) return
    ending = true
    const taken = liveness.taken
    proc.emit('beforeExit', proc.exitCode ?? 0)
    later(() => {
      ending = false
      if (exited || !liveness.idle) return
      // Something was waited for and is done since the event: the loop ran again.
      if (liveness.taken !== taken) { liveness.ref(); liveness.unref(); return }
      const code = proc.exitCode ?? 0
      proc._exiting = true
      proc.emit('exit', code)
      // The code the listeners left, as after `process.exit`; a child's is the operating system's one byte.
      const left = proc.exitCode ?? 0
      end(start.type === 'fork' ? left & 255 : left)
    })
  }, (run) => { later(run) })
  const later = trackScope(scope as Parameters<typeof trackScope>[0], liveness)
  scope.orivon = createOrivonClient(start.orivon, liveness, start.orivonMail)
  scope.Buffer = Buffer
  // esbuild's `__require` helper reads a global `require` when its call runs; the module
  // set-up runs before any of the app's code, so a bundle's dynamic require finds this one.
  if (scope.require === undefined) {
    Object.defineProperty(scope, 'require', { value: createRequire(`${start.cwd}/`), configurable: true, writable: true })
  }

  /** Of this realm's children (../child-process/pids.ts), where the program's bundle has any. */
  interface Children { abandon?: (done: () => void, stop: () => void) => false | readonly ('stdout' | 'stderr')[], endAll?: () => void }
  const children = (): Children | undefined => (scope as unknown as Record<symbol, Children | undefined>)[Symbol.for('orivon.process.pids')]
  /** The realm stays, the code does not (child-over.ts). */
  const stopCode = (): void => {
    if (liveness.over) return
    liveness.over = true
    codeIsOver(scope)
  }
  const over = (): void => { sayOver({ postMessage: (said) => { parent.post(said) }, close: () => { scope.close() } }) }
  const leave = (): void => {
    exited = true
    stopCode()
    parent.post({ type: 'leaving' })
    children()?.endAll?.()
    const programs = programsOver()
    if (programs === undefined) over()
    else void programs.then(over)
  }
  const end = (code: number | null, signal: string | null = null): void => {
    if (exited) return
    exited = true
    const pids = start.type === 'fork' && signal === null ? children() : undefined
    // One that ends by a signal takes its children with it.
    if (start.type === 'fork' && signal !== null) children()?.endAll?.()
    // Told at once, whatever this Worker waits for: a program is over when it is, and its Workers a moment later.
    const last = (message: Extract<FromWorker, { type: 'exit' | 'gone' }>): void => {
      const programs = start.type === 'fork' ? programsOver() : undefined
      parent.post(programs === undefined ? message : { ...message, saysOver: true })
      if (programs === undefined) { scope.close(); return }
      stopCode()
      void programs.then(over)
    }
    const free = pids?.abandon?.(() => { last({ type: 'gone' }) }, stopCode) ?? false
    const orphans = free !== false
    // What nothing left behind writes into ends now, so the parent's 'close' does not wait for a daemon.
    for (const stream of free === false ? [] : free) parent.post({ type: 'output-end', stream })
    if (orphans) parent.post({ type: 'exit', code, signal, orphans })
    else last({ type: 'exit', code, signal })
  }
  const write = (stream: StreamName) => (chunk: unknown, encodingOrCallback?: unknown, callback?: unknown): boolean => {
    // A view is its own bytes, whatever its elements are; text is read in the encoding named beside it, as Node's is.
    const bytes = typeof chunk === 'string'
      ? Buffer.from(chunk, typeof encodingOrCallback === 'string' && encodingOrCallback !== '' ? encodingOrCallback as BufferEncoding : 'utf8')
      : ArrayBuffer.isView(chunk) ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) : new Uint8Array(chunk as ArrayBufferLike)
    parent.post({ type: 'output', stream, data: new Uint8Array(bytes) })
    const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback
    if (typeof done === 'function') proc.nextTick(done as () => void)
    return true
  }

  setRealmsKnown(start.realms)
  if (start.pid !== undefined) Object.assign(proc, { pid: start.pid, ppid: start.ppid })
  proc.argv = [...start.argv]
  // Read by the module the bundle plugin runs before a program's own (bundler/program-identity.ts).
  if (start.type === 'fork') (scope as unknown as Record<symbol, unknown>)[Symbol.for('orivon.shim.forked')] = true
  proc.env = { ...start.env }
  proc.stdout.write = write('stdout') as typeof proc.stdout.write
  proc.stderr.write = write('stderr') as typeof proc.stderr.write
  // A thread's descriptor 0 is the process's, and its `process.stdin` is fed by messages (runtime-thread.ts).
  const piped = start.type === 'fork' ? start.stdinPipe : undefined
  const messages = piped === undefined ? messageStdin((bytes) => { parent.post({ type: 'stdin-ack', bytes }) }) : undefined
  proc.stdin = messages?.stream ?? pipeStdin(piped!, liveness)
  if (messages !== undefined) parent.post({ type: 'stdin-ack', bytes: 0 })
  const feedStdin = messages?.feed ?? ((data: Uint8Array | null) => { proc.stdin.push(data === null ? null : Buffer.from(data)) })
  if (start.stdinPipe !== undefined) publishStdin(scope, start.stdinPipe, start.type === 'fork', liveness)
  if (piped === undefined) holdWhileRead(proc.stdin, liveness)
  // `process.exit` (which emits 'exit' and calls reallyExit), `reallyExit`, `abort` and a signal sent to the process end
  // only this child, with an exit code as Node's, or the signal and no code (globals.ts); the child starts in its directory.
  const host = (proc.reallyExit as unknown as Record<symbol, ProcessHost>)[Symbol.for('orivon.process.host')] as ProcessHost
  host.setDirectory(start.cwd)
  host.end = (code, signal) => {
    end(code === null ? null : code & 255, signal)
    throw new ChildExit()
  }

  const crash = (error: unknown, fromPromise = false): boolean => {
    if (error instanceof ChildExit || exited) return false
    if (proc._fatalException(error, fromPromise)) return true
    if (start.type === 'thread') {
      // Raw, not a WireError: a worker_threads.Worker relays this as its own 'error' event
      // (child.ts's 'crash'). Node prints nothing to stderr for a thread's own uncaught error,
      // only the 'error' event, so there is no write('stderr') on this branch.
      try {
        parent.post({ type: 'crash', error })
      } catch {
        // Not every thrown value survives structured clone (a non-cloneable `cause`, a thrown
        // Symbol, a rejected Event, ...); fall back to one that does, so the app still gets an
        // 'error' event instead of losing the crash path to a second, unhandled error.
        parent.post({ type: 'crash', error: new Error(String((error as { message?: unknown } | null)?.message ?? error)) })
      }
    } else {
      // A fork has no listener for 'crash': Node prints an uncaught exception's stack to a
      // forked child's stderr, which this reproduces.
      write('stderr')(`${String((error as Error)?.stack ?? error)}\n`)
    }
    // Node's 'exit' follows the error, with 1 and then whatever the listeners leave. One thrown from 'exit' itself ends it.
    if (!proc._exiting) {
      proc.exitCode = 1
      proc._exiting = true
      try {
        proc.emit('exit', 1)
      } catch (thrown) {
        if (!(thrown instanceof ChildExit)) write('stderr')(`${String((thrown as Error)?.stack ?? thrown)}\n`)
      }
      const left = Number(proc.exitCode ?? 1)
      end(start.type === 'fork' ? left & 255 : left)
    }
    end(1)
    return false
  }
  const rejected = rejectionHandler(rejectionMode(start.execArgv ?? [], start.env['NODE_OPTIONS']) ?? 'throw', proc as unknown as RejectingProcess, crash)
  scope.addEventListener('error', (event) => { event.preventDefault(); crash((event as ErrorEvent).error) })
  scope.addEventListener('unhandledrejection', (event) => {
    event.preventDefault()
    const { reason, promise } = event as PromiseRejectionEvent
    const carrier = (globalThis as { $oc$?: { inFailureFrame: (reason: unknown, fn: () => void) => void } }).$oc$
    // A `process.exit` from a listener ends the child by throwing, which is not an error of the program's.
    const run = (): void => { try { rejected(reason, promise) } catch (error) { crash(error) } }
    if (carrier === undefined) run()
    else carrier.inFailureFrame(reason, run)
  })

  return { proc, liveness, write, feedStdin, end, leave, crash }
}

const CONSOLE_METHODS = ['log', 'info', 'debug', 'dirxml', 'warn', 'error', 'trace', 'dir', 'table', 'assert', 'count', 'countReset', 'group', 'groupCollapsed', 'groupEnd', 'time', 'timeEnd', 'timeLog'] as const

/**
 * A forked child's console is a `Console` over its `process.stdout` and `process.stderr`, as
 * Node's is, so its output reaches `child.stdout` and a program that patches either `write`
 * sees it. The Worker's own console still gets every call too, so a developer's devtools keep
 * showing them.
 */
export function routeConsole (target: Record<string, unknown> | undefined, proc: BaseProcess): void {
  if (target === undefined) return
  const streams = {
    stdout: { write: (chunk: string, callback?: () => void) => proc.stdout.write(chunk, callback as never) },
    stderr: { write: (chunk: string, callback?: () => void) => proc.stderr.write(chunk, callback as never) }
  }
  const child = new Console(streams) as unknown as Record<string, (...args: unknown[]) => void>
  for (const name of CONSOLE_METHODS) {
    const original = target[name]
    target[name] = (...args: unknown[]): void => {
      if (typeof original === 'function') (original as (...rest: unknown[]) => void).apply(target, args)
      child[name]!(...args)
    }
  }
  target.Console ??= Console
}

export async function runFork (start: ForkStart, parent: ParentChannel, scope: ForkScope, load: (url: string) => Promise<unknown>): Promise<void> {
  const { proc: baseProc, liveness, feedStdin, crash, end, leave } = setupChildProcess(scope, parent, start)
  if (rejectionMode(start.execArgv ?? [], start.env['NODE_OPTIONS']) === undefined) {
    // Node does not start on a mode it does not have.
    baseProc.stderr.write(`${start.argv[0] ?? 'node'}: invalid value for --unhandled-rejections\n`)
    end(9)
    return
  }
  routeConsole(scope.console, baseProc)
  notesToParent((message) => { parent.post(message) })
  tellsOfWorkers(scope, start.workers)
  const proc = baseProc as ForkProcess
  if (start.threadMaker !== undefined) useMaker(start.threadMaker)
  ;(scope as unknown as Record<symbol, Liveness>)[FORK_LIVENESS_SYMBOL] = liveness
  if (start.argv0 !== undefined) proc.argv0 = start.argv0
  if (start.execArgv !== undefined) proc.execArgv = [...start.execArgv]
  if (start.title !== undefined) proc.title = start.title
  if (start.stderr !== undefined) proc.stderr.write(start.stderr)
  if (asksForGc([...(start.execArgv ?? []), ...(start.env['NODE_OPTIONS'] ?? '').split(' ')])) exposeGc(scope)
  proc.connected = true
  proc._handleQueue = null
  proc._pendingMessage = null
  // As in Node, the open channel keeps the child alive only while something listens on it: a 'message' or
  // 'disconnect' listener takes the reference and the last one going away (or the channel closing) gives it back.
  // `process.channel.ref()` holds it whatever listens, and `unref()` lets go whatever listens and stays so: a listener
  // added afterwards does not hold it, as in Node. Each way a listener comes or goes re-reads the count (the wrapped
  // listener methods below, and `deliver`).
  let channelMode: 'listeners' | 'ref' | 'unref' = 'listeners'
  let channelRef = false
  const syncChannel = (): void => {
    const listening = proc.listenerCount('message') + proc.listenerCount('disconnect') > 0
    const wanted = proc.connected && (channelMode === 'ref' || (channelMode === 'listeners' && listening))
    if (wanted && !channelRef) { channelRef = true; liveness.ref() } else if (!wanted && channelRef) { channelRef = false; liveness.unref() }
  }
  proc.channel = {
    ref: () => { channelMode = 'ref'; syncChannel() },
    unref: () => { channelMode = 'unref'; syncChannel() }
  }
  // Four parameters, as Node's `send` and `_send` have (their `length` is 4), the callback being the first function among the last three.
  proc._send = (message: unknown, handle?: unknown, options?: unknown, done?: unknown): boolean => {
    const callback = [handle, options, done].find((arg): arg is SendCallback => typeof arg === 'function')
    if (!proc.connected) {
      const error = Object.assign(new Error('Channel closed'), { code: 'ERR_IPC_CHANNEL_CLOSED' })
      if (callback === undefined) proc.nextTick(() => proc.emit('error', error))
      else proc.nextTick(() => callback(error))
      return false
    }
    const sent = sendArguments(message, handle, options, done)
    return passing.send(serialize(message, start.serialization), sent)
  }
  const passing = new HandleChannel(
    (message) => { if (proc.connected) parent.post({ type: 'ipc', message }) },
    (message) => { if (proc.connected) parent.post({ type: 'ipc-shim', message }) })
  proc.send = (message: unknown, handle?: unknown, options?: unknown, callback?: unknown): boolean => proc._send(message, handle, options, callback)
  // Over the channel to the parent itself: the program may have no IPC of its own (node-runner.js) and still handle signals.
  installSignals(proc, (report) => { parent.post({ type: 'ipc-shim', message: report }) })
  const closeChannel = (): void => {
    if (!proc.connected) return
    proc.connected = false
    proc.nextTick(() => { proc.emit('disconnect'); syncChannel() })
  }
  proc._disconnect = () => {
    if (!proc.connected) return
    passing.flush()
    parent.post({ type: 'disconnect' })
    closeChannel()
  }
  // Node reports a second disconnect as an 'error' event of the process, which throws when nothing listens for it.
  proc.disconnect = () => {
    if (!proc.connected) {
      proc.emit('error', Object.assign(new Error('IPC channel is already disconnected'), { code: 'ERR_IPC_DISCONNECTED' }))
      return
    }
    proc._disconnect()
  }

  const pipes = new Map((start.pipes ?? []).map((fd) => [fd, new PipeEnd({
    data: (data) => { parent.post(data === undefined ? { type: 'pipe', fd } : { type: 'pipe', fd, data }) },
    ack: (bytes) => { parent.post({ type: 'pipe-ack', fd, bytes }) },
    closed: () => { parent.post({ type: 'pipe-closed', fd }) }
  }, liveness)]))
  ;(scope as unknown as Record<symbol, unknown>)[PROCESS_PIPES] = pipes

  const deliver = (message: ToWorker): void => {
    if (liveness.over) return
    if (message.type === 'ipc-shim') {
      const own = message.message
      if (!passing.receive(own, (msg, handle) => { proc.emit('message', msg, handle) }) && isSignalDelivery(own)) proc.emit(own.signal, own.signal)
      syncChannel()
    } else if (message.type === 'ipc') { proc.emit(isInternalMessage(message.message) ? 'internalMessage' : 'message', message.message); syncChannel() }
    else if (message.type === 'stdin') feedStdin(message.data)
    else if (message.type === 'stdin-end') feedStdin(null)
    else if (message.type === 'pipe') pipes.get(message.fd)?.receive(message.data)
    else if (message.type === 'pipe-ack') pipes.get(message.fd)?.acked(message.bytes)
    else if (message.type === 'pipe-closed') pipes.get(message.fd)?.broken()
    else if (message.type === 'disconnect') closeChannel()
  }
  // IPC is held until the module has run, or until it listens for 'message', which a
  // module with top-level await may do before its import settles: in Node a
  // child's top level runs before any IPC message is processed.
  let held: ToWorker[] | undefined = []
  const release = (): void => {
    const early = held
    held = undefined
    for (const message of early ?? []) deliver(message)
  }
  // Input is a pipe the program reads when it likes, so it is never held: a module may await it at its top. Nor is a
  // signal, which the program has said it listens for: held, it would never end one that waits there for good.
  parent.onMessage((message) => { if (message.type === 'leave') leave(); else if (held === undefined || message.type === 'stdin' || message.type === 'stdin-end' || message.type === 'pipe' || message.type === 'pipe-ack' || message.type === 'pipe-closed' || (message.type === 'ipc-shim' && isSignalDelivery(message.message))) deliver(message); else held.push(message) })
  for (const method of ['on', 'addListener', 'once', 'prependListener', 'prependOnceListener', 'off', 'removeListener', 'removeAllListeners'] as const) {
    const register = (proc as unknown as Record<string, unknown>)[method] as ((event: string, ...rest: unknown[]) => unknown) | undefined
    if (register === undefined) continue
    ;(proc as unknown as Record<string, unknown>)[method] = (event: string, ...rest: unknown[]) => {
      const result = register.call(proc, event, ...rest)
      if ((event === 'message' || event === 'internalMessage') && held !== undefined && !method.startsWith('remove') && method !== 'off') proc.nextTick(release)
      syncChannel()
      return result
    }
  }

  parent.post({ type: 'started', ownSignals: true })
  liveness.ref()
  try {
    programAt(scope, start.url)
    await loadModule(start.url, load)
    await heldProgram(scope)
  } catch (error) {
    crash(error)
  }
  release()
  liveness.unref()
}

