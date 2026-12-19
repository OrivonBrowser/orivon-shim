// The Node globals a renderer-hosted Node library reads straight off the
// global object rather than importing: `process`, `global`, and the free
// functions `setTimeout`/`setInterval`/`setImmediate` and their `clear*`
// partners, which return Node's `Timeout` and `Immediate` objects. Installed onto a TARGET the
// caller passes in, never onto the real globalThis by itself, which is what
// makes this unit testable: a test installs onto a throwaway object.
//
// installGlobals is handed to contextBridge.executeInMainWorld, which
// serialises it with Function.prototype.toString() and re-evaluates it alone
// in the page: it may not name anything outside its own body, which is why
// every helper below is nested inside it. Read src/shim/README.md's five
// binding requirements before changing this file; it exists for requirement 2.
//
// process.emitWarning and the printer of the 'warning' event follow Node 24.11.1's lib/internal/process/warning.js,
// and process.hrtime Node's lib/internal/process/per_thread.js, whose licence is:
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import type {
  EmitWarningOptions, GlobalsErrorOrigin, GlobalsTarget, ImmediateHandle, ImmediateState, InstallGlobalsOptions,
  NativeTimers, ProcessListener, ShimProcess, TimeoutHandle, TimeoutState, WarningFlags
} from './globals-types.js'

export type {
  EmitWarningOptions, GlobalsErrorOrigin, GlobalsErrorReporter, GlobalsTarget, ImmediateHandle, InstallGlobalsOptions,
  ShimProcess, TimeoutHandle
} from './globals-types.js'
export { NODE_IDENTITY } from './node-identity.js'
export { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from './virtual-root.js'

/**
 * Installs process, global, the timer functions (setTimeout, setInterval,
 * setImmediate and their clear partners) onto `target`.
 * `target` is the trailing, defaulted parameter so the preload can pass only
 * `options` and let it default to the page's own `window`.
 */
export function installGlobals (
  options: InstallGlobalsOptions,
  target: GlobalsTarget = typeof window === 'undefined' ? {} : window as unknown as GlobalsTarget
): void {
  const { root, tmpdir, node } = options
  const listeners = new Map<string, Array<{ listener: ProcessListener, once: boolean }>>()

  // THE RULE THIS FILE EXISTS FOR. An exception escaping a nextTick or
  // setImmediate callback crashes a real Node process loudly; in a renderer
  // the same throw is quiet by comparison, logged where nobody watches. So
  // every such exception is reported explicitly: to a process
  // 'uncaughtException' listener if the app installed one, as Node does, and
  // otherwise to the page's own reportError, which fires window 'error'
  // exactly as an uncaught exception would. Never to the preload's isolated
  // console, which the page's own error handling cannot see.
  function report (error: unknown, origin: GlobalsErrorOrigin): void {
    // A warning is an event, and the default listener of it prints it (onWarning, below): what Node does.
    if (origin === 'warning') { emit('warning', error); return }
    if (fatalException(error, false)) return
    reportToPage(error, origin)
  }

  // Where an error goes that nothing of the program took: the host's reporter, else the page's own reportError.
  function reportToPage (error: unknown, origin: GlobalsErrorOrigin): void {
    if (options.reportError !== undefined) { options.reportError(error, origin); return }
    if (typeof target.reportError === 'function') target.reportError(error)
    else setTimeout(() => { throw error })
  }

  function add (event: string, listener: ProcessListener, once: boolean): ShimProcess {
    const list = listeners.get(event) ?? []
    list.push({ listener, once })
    listeners.set(event, list)
    return process
  }

  function remove (event: string, listener: ProcessListener): ShimProcess {
    const list = listeners.get(event) ?? []
    const at = list.findIndex((entry) => entry.listener === listener)
    if (at !== -1) list.splice(at, 1)
    return process
  }

  function emit (event: string, ...args: unknown[]): boolean {
    const list = listeners.get(event)
    if (list === undefined || list.length === 0) return false
    for (const entry of [...list]) {
      if (entry.once) remove(event, entry.listener)
      entry.listener.apply(process, args)
    }
    return true
  }

  // KNOWN, ACCEPTED DIFFERENCE FROM REAL NODE -- ordering. Node drains its
  // nextTick queue before any promise continuation; queueMicrotask
  // interleaves the two FIFO. `process-nextick-args`, the package most
  // sensitive to it, now calls this nextTick directly, so nothing in the
  // known graph depends on the stricter order.
  function nextTick<Args extends readonly unknown[]> (callback: (...args: Args) => void, ...args: Args): void {
    queueMicrotask(() => {
      try {
        callback(...args)
      } catch (error) {
        report(error, 'nextTick')
      }
    })
  }

  // A MessageChannel task, not setTimeout(0): timers are clamped to 4 ms once
  // nested and to 1 s in a hidden tab, and schedulers that adopt
  // setImmediate when present (React's among them) would inherit both.
  const immediates = new Map<number, ImmediateState>()
  const immediateStates = new WeakMap<object, ImmediateState>()
  let nextImmediate = 1
  const channel = new MessageChannel()
  channel.port1.onmessage = (event: MessageEvent<number>) => {
    const state = immediates.get(event.data)
    if (state === undefined) return
    immediates.delete(event.data)
    try {
      Reflect.apply(state.callback, state.handle, state.args)
    } catch (error) {
      report(error, 'setImmediate')
    }
  }
  // Node's MessagePort holds its event loop open once listened to; a
  // browser's has no unref and needs none.
  ;(channel.port1 as { unref?: () => void }).unref?.()

  // NODE'S TIMER HANDLES. setTimeout and setInterval return a Timeout and
  // setImmediate an Immediate, objects whose `unref()` a Node library calls
  // without looking (a server may do so on every incoming connection), where the
  // page's own functions return numbers. These drive the native functions,
  // captured once here, and hand back objects. A page has no event loop to
  // hold open, so ref and unref change only hasRef(); a forked child counts
  // what is pending itself, over these functions (worker/liveness.ts).
  //
  // The ids `+handle` and clearTimeout take come from a counter of our own,
  // far above anything the native functions issue, so a primitive that
  // reaches the page's native clearTimeout clears nothing instead of another
  // timer.
  const FIRST_TIMEOUT_ID = 2 ** 30
  const ambient = globalThis as unknown as NativeTimers
  const own = target as unknown as NativeTimers
  const nativeSetTimeout = (own.setTimeout ?? ambient.setTimeout) as NonNullable<NativeTimers['setTimeout']>
  const nativeClearTimeout = (own.clearTimeout ?? ambient.clearTimeout) as NonNullable<NativeTimers['clearTimeout']>
  const nativeSetInterval = (own.setInterval ?? ambient.setInterval) as NonNullable<NativeTimers['setInterval']>
  const nativeClearInterval = (own.clearInterval ?? ambient.clearInterval) as NonNullable<NativeTimers['clearInterval']>
  const timeouts = new WeakMap<object, TimeoutState>()
  const pendingTimeouts = new Map<number, TimeoutState>()
  let nextTimeoutId = FIRST_TIMEOUT_ID
  // Symbol.dispose where the realm has it, else a symbol nothing looks for.
  const dispose: symbol = typeof Symbol.dispose === 'symbol' ? Symbol.dispose : Symbol('dispose')

  // Node's own wording, as arg-errors.ts words it: this function may not import it.
  function invalidCallback (value: unknown): TypeError & { code: string } {
    const received = value === undefined || value === null
      ? `Received ${String(value)}`
      : typeof value === 'function'
        ? `Received function ${value.name}`
        : typeof value === 'object'
          ? `Received an instance of ${value.constructor?.name ?? 'Object'}`
          : `Received type ${typeof value} (${typeof value === 'string' ? `'${value}'` : String(value)})`
    return Object.assign(new TypeError(`The "callback" argument must be of type function. ${received}`), { code: 'ERR_INVALID_ARG_TYPE' })
  }

  function timeoutState (handle: unknown): TimeoutState {
    const state = typeof handle === 'object' && handle !== null ? timeouts.get(handle) : undefined
    if (state === undefined) throw new TypeError('Illegal invocation')
    return state
  }

  function immediateState (handle: unknown): ImmediateState {
    const state = typeof handle === 'object' && handle !== null ? immediateStates.get(handle) : undefined
    if (state === undefined) throw new TypeError('Illegal invocation')
    return state
  }

  function startTimeout (state: TimeoutState): void {
    state.pending = true
    pendingTimeouts.set(state.id, state)
    const fire = (): void => {
      if (!state.repeats) {
        state.pending = false
        pendingTimeouts.delete(state.id)
      }
      Reflect.apply(state.callback, state.handle, state.args)
    }
    state.native = state.repeats ? nativeSetInterval(fire, state.delay) : nativeSetTimeout(fire, state.delay)
  }

  function stopTimeout (state: TimeoutState): void {
    if (!state.pending) return
    state.pending = false
    pendingTimeouts.delete(state.id)
    if (state.repeats) nativeClearInterval(state.native)
    else nativeClearTimeout(state.native)
  }

  function clearState (state: TimeoutState): void {
    state.cleared = true
    stopTimeout(state)
  }

  class Timeout {
    ref (): this {
      timeoutState(this).refed = true
      return this
    }

    unref (): this {
      timeoutState(this).refed = false
      return this
    }

    hasRef (): boolean {
      return timeoutState(this).refed
    }

    // Node restarts a timeout that already fired and leaves a cleared one cleared.
    refresh (): this {
      const state = timeoutState(this)
      if (!state.cleared) {
        stopTimeout(state)
        startTimeout(state)
      }
      return this
    }

    close (): this {
      clearState(timeoutState(this))
      return this
    }

    [Symbol.toPrimitive] (): number {
      return timeoutState(this).id
    }

    [dispose] (): void {
      clearState(timeoutState(this))
    }
  }

  class Immediate {
    ref (): this {
      immediateState(this).refed = true
      return this
    }

    unref (): this {
      immediateState(this).refed = false
      return this
    }

    hasRef (): boolean {
      return immediateState(this).refed
    }

    [dispose] (): void {
      immediates.delete(immediateState(this).id)
    }
  }

  function createTimeout (repeats: boolean, callback: unknown, delay: number | undefined, args: readonly unknown[]): TimeoutHandle {
    if (typeof callback !== 'function') throw invalidCallback(callback)
    const handle = new Timeout() as unknown as TimeoutHandle
    const state: TimeoutState = {
      id: nextTimeoutId++, handle, callback: callback as TimeoutState['callback'], args, delay, repeats,
      native: undefined, pending: false, refed: true, cleared: false
    }
    timeouts.set(handle, state)
    startTimeout(state)
    return handle
  }

  function shimSetTimeout<Args extends readonly unknown[]> (callback: (...args: Args) => void, delay?: number, ...args: Args): TimeoutHandle {
    return createTimeout(false, callback, delay, args)
  }

  function shimSetInterval<Args extends readonly unknown[]> (callback: (...args: Args) => void, delay?: number, ...args: Args): TimeoutHandle {
    return createTimeout(true, callback, delay, args)
  }

  // clearTimeout and clearInterval are one function in Node: either takes a
  // handle, its id as a number or a string, or (here) what the native
  // functions issued, which goes back to them.
  function clearTimer (handle: unknown, nativeClear: (native: unknown) => void): void {
    if (handle === undefined || handle === null) return
    if (typeof handle === 'object') {
      const state = timeouts.get(handle)
      if (state !== undefined) clearState(state)
      else nativeClear(handle)
      return
    }
    if (typeof handle === 'string') {
      const state = pendingTimeouts.get(Number(handle))
      if (state !== undefined) clearState(state)
      return
    }
    if (typeof handle !== 'number') return
    const state = pendingTimeouts.get(handle)
    if (state !== undefined) clearState(state)
    else if (handle < FIRST_TIMEOUT_ID) nativeClear(handle)
  }

  function shimClearTimeout (handle?: unknown): void {
    clearTimer(handle, nativeClearTimeout)
  }

  function shimClearInterval (handle?: unknown): void {
    clearTimer(handle, nativeClearInterval)
  }

  function shimSetImmediate<Args extends readonly unknown[]> (callback: (...args: Args) => void, ...args: Args): ImmediateHandle {
    if (typeof callback !== 'function') throw invalidCallback(callback)
    const handle = new Immediate() as unknown as ImmediateHandle
    const state: ImmediateState = { id: nextImmediate++, handle, callback: callback as unknown as ImmediateState['callback'], args, refed: true }
    immediateStates.set(handle, state)
    immediates.set(state.id, state)
    channel.port2.postMessage(state.id)
    return handle
  }

  // An Immediate, or the number an earlier setImmediate of the shim returned.
  function shimClearImmediate (handle?: unknown): void {
    const state = typeof handle === 'object' && handle !== null ? immediateStates.get(handle) : typeof handle === 'number' ? immediates.get(handle) : undefined
    if (state !== undefined) immediates.delete(state.id)
  }

  // Node's process.emitWarning, whole: emitWarning(warning[, type[, code]][, ctor]) and emitWarning(warning[, options]),
  // with Node's argument checks. The warning is emitted on a later tick; the 'warning' event's default listener prints it.
  function emitWarning (warning: unknown, type?: unknown, code?: unknown, ctor?: unknown): void {
    const state = process as unknown as WarningFlags
    // Fast path of Node's: a deprecation nobody wants costs nothing.
    if (state.noDeprecation && type === 'DeprecationWarning') return
    let detail: string | undefined
    if (type !== null && typeof type === 'object' && !Array.isArray(type)) {
      const given = type as EmitWarningOptions
      ctor = given.ctor
      code = given.code
      if (typeof given.detail === 'string') detail = given.detail
      type = given.type || 'Warning'
    } else if (typeof type === 'function') {
      ctor = type
      code = undefined
      type = 'Warning'
    }
    if (type !== undefined && typeof type !== 'string') throw invalidArgType('type', 'of type string', type)
    if (typeof code === 'function') {
      ctor = code
      code = undefined
    } else if (code !== undefined && typeof code !== 'string') {
      throw invalidArgType('code', 'of type string', code)
    }
    let error: Error
    if (typeof warning === 'string') {
      error = new Error(warning)
      error.name = String(type || 'Warning')
      if (code !== undefined) (error as Error & { code?: unknown }).code = code
      if (detail !== undefined) (error as Error & { detail?: unknown }).detail = detail
      // The stack starts below the caller of emitWarning (or of `ctor`), as V8's captureStackTrace cuts it.
      if (typeof Error.captureStackTrace === 'function') Error.captureStackTrace(error, typeof ctor === 'function' ? ctor : process.emitWarning)
    } else if (warning instanceof Error) {
      error = warning
    } else {
      throw invalidArgType('warning', 'of type string or an instance of Error', warning)
    }
    if (error.name === 'DeprecationWarning') {
      if (state.noDeprecation) return
      if (state.throwDeprecation) {
        // Later, so that every warning before it has been printed.
        nextTick(() => { throw error })
        return
      }
    }
    nextTick(() => { process.emit('warning', error) })
  }

  // The page's clock as one number of microseconds since the Unix epoch: the realm's time origin and its monotonic
  // reading, each rounded to whole microseconds (the platform's clock is coarser: 100 microseconds on a page that is
  // not cross-origin isolated) and added as integers, which a float of nanoseconds could not hold (about 1.7e18).
  // Epoch-based so that two realms of one page (the page, a forked child) read the same clock, as two processes of one
  // machine do. The origin is read once, and the sum stays an integer well below 2^53 until the year 2255.
  const originMicros = Math.round((typeof performance.timeOrigin === 'number' ? performance.timeOrigin : Date.now() - performance.now()) * 1000)
  const clockMicros = (): number => originMicros + Math.round(performance.now() * 1000)

  // hrtime([time]) and hrtime.bigint(), by Node's arithmetic: the difference borrows a second when the nanoseconds go
  // negative, and a non-number inside the pair is arithmetic's own NaN or TypeError, not a check.
  function hrtime (time?: readonly [number, number]): [number, number] {
    const micros = clockMicros()
    const seconds = Math.floor(micros / 1e6)
    const nanos = (micros - seconds * 1e6) * 1000
    if (time !== undefined) {
      if (!Array.isArray(time)) throw invalidArgType('time', 'an instance of Array', time)
      if (time.length !== 2) throw nodeError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "time" is out of range. It must be 2. Received ${time.length}`)
      const sec = seconds - time[0]
      const nsec = nanos - time[1]
      const borrow = nsec < 0
      return [borrow ? sec - 1 : sec, borrow ? nsec + 1e9 : nsec]
    }
    return [seconds, nanos]
  }
  const hrtimeBigInt = (): bigint => BigInt(clockMicros()) * 1000n
  hrtime.bigint = hrtimeBigInt

  // Seconds since this realm started: performance.now() counts from its time origin.
  function uptime (): number {
    return performance.now() / 1000
  }

  function memoryUsage (): Record<'rss' | 'heapTotal' | 'heapUsed' | 'external' | 'arrayBuffers', number> {
    const heap = (performance as { memory?: { usedJSHeapSize: number, totalJSHeapSize: number } }).memory
    return { rss: heap?.totalJSHeapSize ?? 0, heapTotal: heap?.totalJSHeapSize ?? 0, heapUsed: heap?.usedJSHeapSize ?? 0, external: 0, arrayBuffers: 0 }
  }
  memoryUsage.rss = (): number => memoryUsage().rss

  let mask = 0o022
  function umask (next?: number): number {
    const previous = mask
    if (next !== undefined) mask = next
    return previous
  }

  function exit (code?: number): never {
    if (code !== undefined) process.exitCode = code
    emit('exit', process.exitCode ?? 0)
    const error = new Error(`process.exit(${String(process.exitCode ?? 0)}) was called, but an app tab cannot end its own process.`)
    throw Object.assign(error, { name: 'OrivonShimError', api: 'process.exit', reason: 'not-applicable', code: 'ERR_ORIVON_PROCESS_EXIT' })
  }

  // process-a begin
  // process-a end

  // process-b begin
  // process-b end

  // process-c begin

  // Node's "Received ..." tail of an ERR_INVALID_ARG_TYPE message, worded as arg-errors.ts's receivedText words it
  // (this function may not import it).
  function receivedText (value: unknown): string {
    if (value === undefined || value === null) return `Received ${String(value)}`
    if (typeof value === 'function') return `Received function ${value.name}`
    if (typeof value === 'object') return `Received an instance of ${value.constructor?.name ?? 'Object'}`
    const text = typeof value === 'string' ? (value.length > 28 ? `${value.slice(0, 25)}...` : value) : typeof value === 'bigint' ? `${value}n` : Object.is(value, -0) ? '-0' : String(value)
    const shown = typeof value === 'string' ? (text.includes("'") ? JSON.stringify(text) : `'${text}'`) : text
    return `Received type ${typeof value} (${shown})`
  }

  function invalidArgType (name: string, expected: string, value: unknown): TypeError & { code: string } {
    return nodeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be ${expected}. ${receivedText(value)}`)
  }

  // ---- warnings and uncaught errors

  // The 'warning' event's default listener, which Node registers at start, so process.listenerCount('warning') is 1 and
  // process.removeAllListeners('warning') silences the printing. A host's reportError option takes the warning in place
  // of stderr. After the first warning printed with no stack, one line says how to see where it came from.
  let traceWarningHelperShown = false
  function onWarning (warning: unknown): void {
    if (!(warning instanceof Error)) return
    const state = process as unknown as WarningFlags
    const deprecation = warning.name === 'DeprecationWarning'
    if (deprecation && state.noDeprecation) return
    const trace = Boolean(state.traceProcessWarnings) || (deprecation && Boolean(state.traceDeprecation))
    const { code, detail } = warning as Error & { code?: unknown, detail?: unknown }
    let message = `(${process.release.name}:${process.pid}) `
    if (code) message += `[${String(code)}] `
    message += trace && warning.stack ? warning.stack : typeof warning.toString === 'function' ? warning.toString() : Error.prototype.toString.call(warning)
    if (typeof detail === 'string') message += `\n${detail}`
    if (!trace && !traceWarningHelperShown) {
      const argv0 = String(state.argv0 ?? 'node').replace(/^.*[\\/]/, '').replace(/\.exe$/, '')
      message += `\n(Use \`${argv0} ${deprecation ? '--trace-deprecation' : '--trace-warnings'} ...\` to show where the warning was created)`
      traceWarningHelperShown = true
    }
    if (options.reportError !== undefined) { options.reportError(warning, 'warning'); return }
    process.stderr.write(`${message}\n`)
  }
  listeners.set('warning', [{ listener: onWarning, once: false }])

  // One callback may take every uncaught error of the program (process.setUncaughtExceptionCaptureCallback); while it is
  // set, 'uncaughtException' listeners hear nothing, as in Node.
  let captureCallback: ((error: unknown) => void) | null = null

  function setUncaughtExceptionCaptureCallback (callback: unknown): void {
    if (callback === null) { captureCallback = null; return }
    if (typeof callback !== 'function') throw invalidArgType('fn', 'of type function or null', callback)
    if (captureCallback !== null) throw nodeError(Error, 'ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET', '`process.setupUncaughtExceptionCapture()` was called while a capture callback was already active')
    captureCallback = callback as (error: unknown) => void
  }

  function hasUncaughtExceptionCaptureCallback (): boolean {
    return captureCallback !== null
  }

  // Node's _fatalException, as far as a page can follow it: the monitor event first, then the capture callback, else the
  // 'uncaughtException' listeners. Whether one of them took the error is the answer; what Node does next (end the process)
  // is report()'s: the page's own error handling.
  function fatalException (error: unknown, fromPromise?: unknown): boolean {
    const origin = fromPromise ? 'unhandledRejection' : 'uncaughtException'
    emit('uncaughtExceptionMonitor', error, origin)
    if (captureCallback !== null) {
      try {
        captureCallback(error)
      } catch (inner) {
        reportToPage(inner, 'nextTick')
      }
      return true
    }
    return emit('uncaughtException', error, origin)
  }

  // Node writes its arguments, formatted as util.format formats them, to descriptor 2 at once, never through
  // process.stderr. With the page's util loaded (it registers its format) so does this; without it the arguments are
  // joined with spaces.
  const UTIL_SLOT = Symbol.for('orivon.process.util')
  function _rawDebug (...args: unknown[]): void {
    const util = (ambient as unknown as Record<symbol, { format?: (...args: unknown[]) => string } | undefined>)[UTIL_SLOT]
    console.error(typeof util?.format === 'function' ? util.format(...args) : args.map((arg) => typeof arg === 'string' ? arg : typeof arg === 'object' && arg !== null ? Object.prototype.toString.call(arg) : String(arg)).join(' '))
  }

  // ---- stdio
  //
  // A page has no file descriptors. process.stdout and process.stderr are write streams whose every chunk is one console
  // line, and process.stdin is a stream already at its end, as Node's is on /dev/null. They are Node's own streams once
  // the page's `stream` module is loaded (it registers its Writable and Readable under STREAM_SLOT) and small stand-ins
  // until then, because this function may import nothing and a page may never load `stream`. The stand-in is turned
  // into the stream in place, when the module registers and on any later read of the member, so the object's
  // identity, what a program set on it and the listeners it added all stay.
  const STREAM_SLOT = Symbol.for('orivon.process.stream')
  interface StreamClass { call: (thisArg: unknown, ...args: unknown[]) => unknown, prototype: object }
  type StreamSlot = { Writable?: StreamClass, Readable?: StreamClass } | undefined
  interface Entry { listener: ProcessListener, once: boolean }
  /** What the stand-in and its stream keep apart from the object, which carries only Node's own properties. */
  interface StandInState {
    listeners: Map<string, Entry[]>
    print: (text: string) => void
    decoder: TextDecoder
    ended: boolean
    endScheduled: boolean
  }
  const standIns = new WeakMap<object, StandInState>()

  // The listeners a stand-in holds until it becomes a stream: the methods of an EventEmitter that a program uses on stdio.
  class StandInEmitter {
    on (event: string, listener: ProcessListener): this { return this.add(event, listener, false, false) }
    addListener (event: string, listener: ProcessListener): this { return this.add(event, listener, false, false) }
    once (event: string, listener: ProcessListener): this { return this.add(event, listener, true, false) }
    prependListener (event: string, listener: ProcessListener): this { return this.add(event, listener, false, true) }
    prependOnceListener (event: string, listener: ProcessListener): this { return this.add(event, listener, true, true) }

    off (event: string, listener: ProcessListener): this {
      const list = standIns.get(this)?.listeners.get(event)
      const at = list?.findIndex((entry) => entry.listener === listener) ?? -1
      if (at !== -1) list?.splice(at, 1)
      return this
    }

    removeListener (event: string, listener: ProcessListener): this { return this.off(event, listener) }

    removeAllListeners (event?: string): this {
      if (event === undefined) standIns.get(this)?.listeners.clear()
      else standIns.get(this)?.listeners.delete(event)
      return this
    }

    emit (event: string, ...args: unknown[]): boolean {
      const list = standIns.get(this)?.listeners.get(event)
      if (list === undefined || list.length === 0) {
        if (event === 'error') throw args[0]
        return false
      }
      for (const entry of [...list]) {
        if (entry.once) this.off(event, entry.listener)
        entry.listener.apply(this, args)
      }
      return true
    }

    listeners (event: string): ProcessListener[] { return (standIns.get(this)?.listeners.get(event) ?? []).map((entry) => entry.listener) }
    listenerCount (event: string): number { return standIns.get(this)?.listeners.get(event)?.length ?? 0 }
    eventNames (): string[] { return [...(standIns.get(this)?.listeners ?? [])].filter(([, list]) => list.length > 0).map(([name]) => name) }
    setMaxListeners (): this { return this }
    getMaxListeners (): number { return 10 }

    protected add (event: string, listener: ProcessListener, once: boolean, prepend: boolean): this {
      const state = standIns.get(this)
      if (state === undefined) return this
      const list = state.listeners.get(event) ?? []
      if (prepend) list.unshift({ listener, once })
      else list.push({ listener, once })
      state.listeners.set(event, list)
      return this
    }
  }

  // The text of one chunk: a string as it is, bytes decoded as UTF-8 across chunks (a character cut in two by two writes
  // is whole in the line), anything else as String() makes it.
  function chunkText (state: StandInState, chunk: unknown): string {
    if (typeof chunk === 'string') return chunk
    if (ArrayBuffer.isView(chunk)) return state.decoder.decode(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), { stream: true })
    return String(chunk)
  }

  function printChunk (state: StandInState, chunk: unknown): void {
    const text = chunkText(state, chunk)
    if (text !== '') state.print(text.replace(/\n$/, ''))
  }

  // Before `stream` loads: what Node's SyncWriteStream answers to write, end and the rest, with the same names and
  // own properties (`fd`, `readable`, `autoClose`, `_type`, `_isStdio`).
  class SyncWriteStream extends StandInEmitter {
    fd: number
    readable = false
    autoClose = false
    _type = 'fs'
    _isStdio = true

    constructor (fd: number, print: (text: string) => void) {
      super()
      this.fd = fd
      standIns.set(this, { listeners: new Map(), print, decoder: new TextDecoder(), ended: false, endScheduled: false })
    }

    write (chunk: unknown, encodingOrCallback?: unknown, callback?: unknown): boolean {
      printChunk(standIns.get(this) as StandInState, chunk)
      const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback
      if (typeof done === 'function') nextTick(done as (error: null) => void, null)
      return true
    }

    end (chunk?: unknown, encodingOrCallback?: unknown, callback?: unknown): this {
      const done = [chunk, encodingOrCallback, callback].find((arg) => typeof arg === 'function')
      if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') this.write(chunk, typeof encodingOrCallback === 'function' ? undefined : encodingOrCallback)
      nextTick(() => {
        if (typeof done === 'function') (done as () => void)()
        this.emit('finish')
        this.emit('close')
      })
      return this
    }

    cork (): void {}
    uncork (): void {}
    setDefaultEncoding (): this { return this }

    destroy (error?: unknown): this {
      nextTick(() => {
        if (error !== undefined && error !== null) this.emit('error', error)
        this.emit('close')
      })
      return this
    }
  }

  // Before `stream` loads: a readable that ends as soon as a reader asks for data, as reading /dev/null does.
  class ReadStream extends StandInEmitter {
    fd = 0
    readable = true

    constructor () {
      super()
      standIns.set(this, { listeners: new Map(), print: () => {}, decoder: new TextDecoder(), ended: false, endScheduled: false })
    }

    override on (event: string, listener: ProcessListener): this { return this.readerAdded(event, super.on(event, listener)) }
    override addListener (event: string, listener: ProcessListener): this { return this.readerAdded(event, super.addListener(event, listener)) }
    override once (event: string, listener: ProcessListener): this { return this.readerAdded(event, super.once(event, listener)) }
    override prependListener (event: string, listener: ProcessListener): this { return this.readerAdded(event, super.prependListener(event, listener)) }

    read (): null { this.finish(); return null }
    resume (): this { this.finish(); return this }
    pause (): this { return this }
    isPaused (): boolean { return false }
    setEncoding (): this { return this }

    pipe<Destination> (destination: Destination, options?: { end?: boolean }): Destination {
      this.finish()
      const target = destination as unknown as { end?: () => void }
      if (options?.end !== false && typeof target.end === 'function' && destination !== stdioStreams.stdout && destination !== stdioStreams.stderr) this.once('end', () => { target.end?.() })
      return destination
    }

    unpipe (): this { return this }
    destroy (): this { return this }

    [Symbol.asyncIterator] (): AsyncIterableIterator<never> {
      const done = { done: true, value: undefined } as const
      const iterator = { next: async () => done, return: async () => done, [Symbol.asyncIterator]: () => iterator }
      return iterator as unknown as AsyncIterableIterator<never>
    }

    private readerAdded (event: string, result: this): this {
      if (event === 'data' || event === 'readable') this.finish()
      return result
    }

    // The end of input, on a later tick, once.
    private finish (): void {
      const state = standIns.get(this)
      if (state === undefined || state.endScheduled) return
      state.endScheduled = true
      nextTick(() => {
        if (standIns.get(this) !== state) return
        state.ended = true
        if (state.listeners.has('readable')) this.emit('readable')
        this.emit('end')
      })
    }
  }

  // Node's stdio streams never close: destroy() emits 'close' and leaves the stream usable (lib/internal/bootstrap/switches/is_main_thread.js).
  function dummyDestroy (this: { _undestroy?: () => void, _writableState?: { emitClose?: boolean }, emit: (event: string) => void }, error: unknown, callback: (error: unknown) => void): void {
    callback(error)
    this._undestroy?.()
    if (this._writableState?.emitClose === false) nextTick(() => { this.emit('close') })
  }

  // A function's `name` is what a program prints and compares (`process.stdout.constructor.name`), so it is set, not left to
  // the name a bundler may have given the declaration.
  function named<F extends object> (fn: F, name: string): F {
    Object.defineProperty(fn, 'name', { value: name, configurable: true })
    return fn
  }
  named(SyncWriteStream, 'SyncWriteStream')
  named(ReadStream, 'ReadStream')

  // One prototype per stream module: Node's SyncWriteStream over its Writable, and a ReadStream over its Readable.
  const writeProtos = new WeakMap<StreamClass, object>()
  const readProtos = new WeakMap<StreamClass, object>()

  function writeProto (Writable: StreamClass): object {
    let proto = writeProtos.get(Writable)
    if (proto === undefined) {
      proto = Object.create(Writable.prototype) as object
      const Constructor = named(function (): void {}, 'SyncWriteStream')
      Constructor.prototype = proto
      Object.defineProperty(proto, 'constructor', { value: Constructor, writable: true, configurable: true })
      Object.defineProperty(proto, '_write', {
        value (this: object, chunk: unknown, _encoding: unknown, callback: (error?: unknown) => void) {
          try {
            printChunk(standIns.get(this) as StandInState, chunk)
          } catch (error) {
            callback(error)
            return
          }
          callback()
        },
        writable: true,
        configurable: true
      })
      writeProtos.set(Writable, proto)
    }
    return proto
  }

  function readProto (Readable: StreamClass): object {
    let proto = readProtos.get(Readable)
    if (proto === undefined) {
      proto = Object.create(Readable.prototype) as object
      const Constructor = named(function (): void {}, 'ReadStream')
      Constructor.prototype = proto
      Object.defineProperty(proto, 'constructor', { value: Constructor, writable: true, configurable: true })
      // An input that is already at its end.
      Object.defineProperty(proto, '_read', { value (this: { push: (chunk: null) => void }) { this.push(null) }, writable: true, configurable: true })
      readProtos.set(Readable, proto)
    }
    return proto
  }

  // Makes the stand-in `stream` the stream of the page's `stream` module, in place: its prototype, the module's own
  // constructor run over it (as Node's SyncWriteStream does over a Writable) and its listeners handed on.
  const upgraded = new WeakSet<object>()
  function upgradeStdio (stream: object): void {
    if (upgraded.has(stream)) return
    const slot = (target as unknown as Record<symbol, StreamSlot>)[STREAM_SLOT] ?? (ambient as unknown as Record<symbol, StreamSlot>)[STREAM_SLOT]
    const state = standIns.get(stream)
    if (slot === undefined || state === undefined) return
    const writable = stream instanceof SyncWriteStream
    const Class = writable ? slot.Writable : slot.Readable
    if (Class === undefined) return
    upgraded.add(stream)
    try {
      Object.setPrototypeOf(stream, writable ? writeProto(Class) : readProto(Class))
      Class.call(stream, writable ? { autoDestroy: true, highWaterMark: 65536 } : { autoDestroy: false, highWaterMark: 65536 })
    } catch {
      // A stream module whose constructor cannot be applied to an existing object leaves the stand-in as it is.
      upgraded.delete(stream)
      return
    }
    const real = stream as unknown as Record<string, (...args: unknown[]) => unknown> & { resume: () => void, push: (chunk: null) => void }
    if (writable) {
      real._destroy = dummyDestroy as never
      real.destroySoon = real.destroy as never
    }
    for (const [event, list] of state.listeners) {
      for (const entry of list) {
        if (state.ended && (event === 'end' || event === 'data' || event === 'readable')) continue
        real[entry.once ? 'once' : 'on']?.(event, entry.listener)
      }
    }
    state.listeners.clear()
    // Input that ended before the module loaded stays ended.
    if (!writable && state.ended) { real.push(null); real.resume() }
  }

  const stdioStreams: { stdout?: unknown, stderr?: unknown, stdin?: unknown } = {}
  const ownStdio = new WeakSet<object>()
  function stdio (name: 'stdout' | 'stderr' | 'stdin'): unknown {
    let stream = stdioStreams[name]
    if (stream === undefined) {
      const created: object = name === 'stdin' ? new ReadStream() : new SyncWriteStream(name === 'stdout' ? 1 : 2, name === 'stdout' ? (text) => { console.log(text) } : (text) => { console.error(text) })
      ownStdio.add(created)
      stdioStreams[name] = stream = created
    }
    if (typeof stream === 'object' && stream !== null && ownStdio.has(stream)) upgradeStdio(stream)
    return stream
  }

  // The `stream` module calls this as it registers, so a stand-in a program holds is a stream from then on, not from its
  // next read of the member.
  ;(target as unknown as Record<symbol, unknown>)[Symbol.for('orivon.process.stream.upgrade')] = (): void => {
    for (const name of ['stdout', 'stderr', 'stdin'] as const) if (stdioStreams[name] !== undefined) stdio(name)
  }

  // process.stdin.resume(), and the stream. Node 24.11.1 prints no deprecation for it.
  function openStdin (): unknown {
    const stdin = process.stdin as unknown as { resume: () => void }
    stdin.resume()
    return stdin
  }

  // process-c end

  // process-d begin
  // process-d end

  // shared, no lane edits
  // Node's coded error, built here because installGlobals may not import node-errors.ts's codedError: `name` stays
  // the constructor's, `code` is set, and Node prints the header as `TypeError [CODE]: message` in the stack and in
  // String(error). V8 writes the stack header when `stack` is first read, so the name carries the code for that read only.
  function nodeError<C extends new (message: string) => Error> (Constructor: C, code: string, message: string): InstanceType<C> & { code: string } {
    const error = new Constructor(message) as InstanceType<C> & { code: string }
    error.name = `${error.name} [${code}]`
    void error.stack
    delete (error as { name?: string }).name
    error.code = code
    Object.defineProperty(error, 'toString', {
      value (this: Error) { return `${this.name} [${code}]: ${this.message}` },
      writable: true,
      enumerable: false,
      configurable: true
    })
    return error
  }

  const process: ShimProcess = {
    // '[object process]' in Node, which is how detect-node-style checks tell it apart.
    [Symbol.toStringTag]: 'process',
    platform: node.platform,
    env: { HOME: root, USERPROFILE: root, APPDATA: root, TMPDIR: tmpdir, TMP: tmpdir, TEMP: tmpdir },
    version: `v${node.node}`,
    versions: { node: node.node },
    argv: [],
    execArgv: [],
    execPath: '',
    pid: 1,
    ppid: 0,
    title: 'node',
    arch: node.arch,
    release: { name: 'node' },
    exitCode: undefined,
    nextTick,
    cwd: () => root,
    memoryUsage,
    umask,
    exit,
    on: (event, listener) => add(event, listener, false),
    addListener: (event, listener) => add(event, listener, false),
    once: (event, listener) => add(event, listener, true),
    off: remove,
    removeListener: remove,
    removeAllListeners: (event) => { if (event === undefined) listeners.clear(); else listeners.delete(event); return process },
    emit,
    listeners: (event) => (listeners.get(event) ?? []).map((entry) => entry.listener),
    listenerCount: (event) => listeners.get(event)?.length ?? 0,

    // process-a begin
    // process-a end

    // process-b begin
    // process-b end

    // process-c begin
    // Assigning replaces the stream, as a plain property would (README.md's Design notes); Node has no setter.
    get stdout () { return stdio('stdout') as ShimProcess['stdout'] },
    set stdout (value) { stdioStreams.stdout = value },
    get stderr () { return stdio('stderr') as ShimProcess['stderr'] },
    set stderr (value) { stdioStreams.stderr = value },
    get stdin () { return stdio('stdin') as ShimProcess['stdin'] },
    set stdin (value) { stdioStreams.stdin = value },
    emitWarning: emitWarning as ShimProcess['emitWarning'],
    hrtime,
    uptime,
    openStdin: openStdin as ShimProcess['openStdin'],
    setUncaughtExceptionCaptureCallback,
    hasUncaughtExceptionCaptureCallback,
    _fatalException: fatalException,
    _rawDebug,
    // process-c end

    // process-d begin
    // process-d end

  }

  // Plain assignments, never a locked defineProperty: ADR-0021, an app may
  // shadow or replace any of these (README.md's Design notes).
  target.process = process
  target.global = target
  target.setTimeout = shimSetTimeout
  target.clearTimeout = shimClearTimeout
  target.setInterval = shimSetInterval
  target.clearInterval = shimClearInterval
  target.setImmediate = shimSetImmediate
  target.clearImmediate = shimClearImmediate
}
