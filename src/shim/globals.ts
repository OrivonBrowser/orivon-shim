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
  NativeTimers, ProcessEventName, ProcessFiles, ProcessFinalization, ProcessHost, ProcessListener, ProcessListeners, ProcessReport,
  ShimProcess, TimeoutHandle, TimeoutState, WarningFlags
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
    if (typeof target.reportError !== 'function') { setTimeout(() => { throw error }); return }
    reporting = true
    try { target.reportError(error) } finally { reporting = false }
  }

  // NODE'S TICK QUEUE. Node runs a tick after every promise reaction already chained and before any other event, so
  // an object an async function returns can emit on the next tick and the listener its caller attaches after `await`
  // still hears it. A page cannot ask when its microtask queue is empty, so the queue waits TICK_HOPS microtasks and is
  // then emptied, ticks added by ticks included: a chain of reactions longer than that is the one case where a tick
  // comes early. An event the shim runs itself (a timer, an immediate, a callback of I/O: uncaught.ts) takes the ticks
  // it queues before the reactions it chains, as Node does there.
  const TICK_HOPS = 64
  // Taken here, so a wrapper later put on the global (async_hooks) never sees the queue's own microtasks.
  const hopMicrotask = (globalThis as unknown as { queueMicrotask: (run: () => void) => void }).queueMicrotask
  let ticks: Array<{ readonly callback: Function, readonly args: readonly unknown[] } | undefined> = []
  let firstTick = 0
  // Counts the drains: a wait that another drain overtook ends.
  let drains = 0
  let waiting = false
  let draining = false

  function nextTick<Args extends readonly unknown[]> (callback: (...args: Args) => void, ...args: Args): void {
    if (typeof callback !== 'function') throw invalidCallback(callback)
    ticks.push({ callback, args })
    if (!waiting && !draining) waitForReactions()
  }

  function waitForReactions (): void {
    waiting = true
    const mine = drains
    let left = TICK_HOPS
    const hop = (): void => {
      if (mine !== drains) return
      if (left-- > 0) hopMicrotask(hop)
      else drainTicks()
    }
    hopMicrotask(hop)
  }

  function drainTicks (): void {
    if (draining) return
    draining = true
    drains++
    try {
      while (firstTick < ticks.length) {
        const tick = ticks[firstTick]!
        ticks[firstTick++] = undefined
        // A program that keeps one tick queued at all times must not keep every one it has run.
        if (firstTick > 1024 && firstTick * 2 > ticks.length) { ticks = ticks.slice(firstTick); firstTick = 0 }
        try {
          Reflect.apply(tick.callback, undefined, tick.args)
        } catch (error) {
          report(error, 'nextTick')
        }
      }
    } finally {
      draining = false
      waiting = false
      if (firstTick < ticks.length) waitForReactions()
      else { ticks = []; firstTick = 0 }
    }
  }

  // Called before the program's code runs for an event: a microtask queued ahead of the reactions that code chains.
  // Ticks already waiting belong to reactions still running, and keep their wait.
  function ticksAtEvent (): void {
    if (!draining && firstTick === ticks.length) hopMicrotask(drainTicks)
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
    ticksAtEvent()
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
      ticksAtEvent()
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
  function umask (next?: number | string): number {
    const previous = mask
    if (next !== undefined) mask = fileMode(next)
    return previous
  }

  // Node's parseFileMode for `umask`: an integer, or a string of octal digits; only the permission bits are kept.
  function fileMode (value: unknown): number {
    if (typeof value === 'string' && !/^[0-7]+$/.test(value)) {
      throw nodeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'mask' must be a 32-bit unsigned integer or an octal string. Received '${value}'`)
    }
    const mode = typeof value === 'string' ? parseInt(value, 8) : value
    validateInteger(mode, 'mask')
    if (mode < 0 || mode > 0xffffffff) throw outOfRange('mask', '>= 0 && <= 4294967295', mode)
    return mode % 0o1000
  }

  // ---- Errors and slots, shared by every group of members below.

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

  // An error Node's C++ throws: its header is the plain `Error: message`, with `code` an own property and no bracket.
  function nativeError<C extends new (message: string) => Error> (Constructor: C, code: string, message: string): InstanceType<C> & { code: string } {
    return Object.assign(new Constructor(message) as InstanceType<C>, { code })
  }

  // Node's "Received ..." tail of an ERR_INVALID_ARG_TYPE message, worded as arg-errors.ts's receivedText words it
  // (this function may not import it).
  function receivedText (value: unknown): string {
    if (value === undefined || value === null) return `Received ${String(value)}`
    if (typeof value === 'function') return `Received function ${value.name}`
    if (typeof value === 'object') {
      if (Object.getPrototypeOf(value) === null) return `Received [Object: null prototype]${Reflect.ownKeys(value).length === 0 ? ' {}' : ''}`
      return `Received an instance of ${value.constructor?.name ?? 'Object'}`
    }
    const text = typeof value === 'string' ? (value.length > 28 ? `${value.slice(0, 25)}...` : value) : typeof value === 'bigint' ? `${value}n` : Object.is(value, -0) ? '-0' : String(value)
    const shown = typeof value === 'string' ? (text.includes("'") ? JSON.stringify(text) : `'${text}'`) : text
    return `Received type ${typeof value} (${shown})`
  }

  // `expected` is the phrase after "must be": `of type string`, `an instance of Array`. A dotted name is a property.
  function invalidArgType (name: string, expected: string, value: unknown): TypeError & { code: string } {
    return nodeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${name.includes('.') ? 'property' : 'argument'} must be ${expected}. ${receivedText(value)}`)
  }

  // `requirement` is the phrase after "It must be": `an integer`, `>= 0`. Node writes a number past 2**32 with an
  // underscore every three digits.
  function outOfRange (name: string, requirement: string, value: unknown): RangeError & { code: string } {
    let text = String(value)
    if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) > 2 ** 32) {
      const first = text.startsWith('-') ? 1 : 0
      let grouped = ''
      let end = text.length
      for (; end >= first + 4; end -= 3) grouped = `_${text.slice(end - 3, end)}${grouped}`
      text = `${text.slice(0, end)}${grouped}`
    }
    return nodeError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${requirement}. Received ${text}`)
  }

  // What another module holds (the built-in registry, the constants, the synchronous fs, the .env parser) is read at call
  // time from a slot that module sets when it loads, on this target or else on the realm's global, so a bundle without that
  // module answers by the limits the row notes name.
  function slotOf (name: string): unknown {
    const key = Symbol.for(`orivon.process.${name}`)
    return (target as unknown as Record<symbol, unknown>)[key] ?? (globalThis as unknown as Record<symbol, unknown>)[key]
  }

  // The synchronous calls `chdir`, `report.writeReport` and `loadEnvFile` make, which fs/fs.ts registers when it loads.
  function filesOf (): Partial<ProcessFiles> | undefined {
    return slotOf('fs') as Partial<ProcessFiles> | undefined
  }

  // Node's validateInteger: a number, whole, within the safe integers.
  function validateInteger (value: unknown, name: string): asserts value is number {
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
    if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
    if (value < Number.MIN_SAFE_INTEGER || value > Number.MAX_SAFE_INTEGER) throw outOfRange(name, `>= ${Number.MIN_SAFE_INTEGER} && <= ${Number.MAX_SAFE_INTEGER}`, value)
  }

  // The error a failed system call raises, with the errno names the process members meet: `kill ESRCH`.
  const ERRNO_NAMES: Record<number, string> = { [-1]: 'EPERM', [-3]: 'ESRCH', [-22]: 'EINVAL' }
  function errnoError (errno: number, syscall: string): Error & { errno: number, code: string, syscall: string } {
    const code = ERRNO_NAMES[errno] ?? 'UNKNOWN'
    return Object.assign(new Error(`${syscall} ${code}`), { errno, code, syscall })
  }

  // ---- The emitter. `_events` is Node's layout, the data it works on: a null-prototype object whose values are a
  // function, or an array once an event has two listeners; `once` stores a wrapper that holds the original as `listener`.

  function arrayOf (listeners: ProcessListener | ProcessListener[]): ProcessListener[] {
    return typeof listeners === 'function' ? [listeners] : listeners
  }

  function checkListener (listener: unknown): asserts listener is ProcessListener {
    if (typeof listener !== 'function') throw invalidArgType('listener', 'of type function', listener)
  }

  function onceWrapper (this: { fired: boolean, wrapFn: ProcessListener, type: ProcessEventName, listener: ProcessListener }, ...args: unknown[]): void {
    if (this.fired) return
    process.removeListener(this.type, this.wrapFn)
    this.fired = true
    Reflect.apply(this.listener, process, args)
  }

  function onceWrap (type: ProcessEventName, listener: ProcessListener): ProcessListener {
    const state = { fired: false, wrapFn: undefined as unknown as ProcessListener, type, listener }
    const wrapped = onceWrapper.bind(state) as ProcessListener & { listener?: ProcessListener }
    wrapped.listener = listener
    state.wrapFn = wrapped
    return wrapped
  }

  // `EventEmitter.defaultMaxListeners`, which the events polyfill hands over as it loads; 10 is what it starts at.
  function maxListeners (): number {
    return process._maxListeners ?? (slotOf('defaultMaxListeners') as (() => number) | undefined)?.() ?? 10
  }

  function add (event: ProcessEventName, listener: ProcessListener, once: boolean, prepend = false): ShimProcess {
    checkListener(listener)
    const entry = once ? onceWrap(event, listener) : listener
    let events = process._events
    if (events.newListener !== undefined) {
      emit('newListener', event, (entry as { listener?: ProcessListener }).listener ?? entry)
      events = process._events
    }
    const existing = events[event]
    if (existing === undefined) {
      events[event] = entry
      process._eventsCount += 1
      return followListeners()
    }
    let list: ProcessListener[] & { warned?: boolean }
    if (typeof existing === 'function') {
      list = prepend ? [entry, existing] : [existing, entry]
      events[event] = list
    } else {
      list = existing
      if (prepend) list.unshift(entry)
      else list.push(entry)
    }
    const limit = maxListeners()
    if (limit > 0 && list.length > limit && list.warned !== true) {
      list.warned = true
      process.emitWarning(Object.assign(new Error(`Possible EventEmitter memory leak detected. ${list.length} ${String(event)} listeners added to [process]. MaxListeners is ${limit}. Use emitter.setMaxListeners() to increase limit`), {
        name: 'MaxListenersExceededWarning', emitter: process, type: event, count: list.length
      }))
    }
    return followListeners()
  }

  function remove (event: ProcessEventName, listener: ProcessListener): ShimProcess {
    checkListener(listener)
    const events = process._events
    const list = events[event]
    if (list === undefined) return followListeners()
    const wrapped = (entry: ProcessListener): ProcessListener | undefined => entry === listener || (entry as { listener?: ProcessListener }).listener === listener ? entry : undefined
    if (typeof list === 'function') {
      if (wrapped(list) === undefined) return followListeners()
      process._eventsCount -= 1
      if (process._eventsCount === 0) process._events = Object.create(null) as ProcessListeners
      else {
        delete events[event]
        if (events.removeListener !== undefined) emit('removeListener', event, (list as { listener?: ProcessListener }).listener ?? listener)
      }
      return followListeners()
    }
    let position = -1
    for (let at = list.length - 1; at >= 0; at--) {
      if (wrapped(list[at] as ProcessListener) !== undefined) { position = at; break }
    }
    if (position < 0) return followListeners()
    list.splice(position, 1)
    if (list.length === 1) events[event] = list[0]
    if (events.removeListener !== undefined) emit('removeListener', event, listener)
    return followListeners()
  }

  // Node tells a call with no argument (every event) from one with `undefined` (the event of that name).
  function removeAll (event?: ProcessEventName): ShimProcess {
    const all = arguments.length === 0
    const events = process._events
    if (events.removeListener === undefined) {
      if (all) {
        process._events = Object.create(null) as ProcessListeners
        process._eventsCount = 0
      } else if (events[event as ProcessEventName] !== undefined) {
        process._eventsCount -= 1
        if (process._eventsCount === 0) process._events = Object.create(null) as ProcessListeners
        else delete events[event as ProcessEventName]
      }
      return followListeners()
    }
    if (all) {
      for (const key of Reflect.ownKeys(events)) {
        if (key !== 'removeListener') removeAll(key)
      }
      removeAll('removeListener')
      process._events = Object.create(null) as ProcessListeners
      process._eventsCount = 0
      return followListeners()
    }
    const listeners = events[event as ProcessEventName]
    if (typeof listeners === 'function') process.removeListener(event as ProcessEventName, listeners)
    else if (listeners !== undefined) {
      for (let at = listeners.length - 1; at >= 0; at--) process.removeListener(event as ProcessEventName, listeners[at] as ProcessListener)
    }
    return followListeners()
  }

  // THE PAGE'S OWN ERRORS. What the page's error handling hears (a throw of a timer or a DOM listener, a rejected
  // promise nobody handled) reaches the program's process as Node's uncaught errors do, and so does a tab that closes,
  // as the hangup of a terminal. Listened for only while the program listens, so a page nobody asked is untouched. A
  // forked child and a thread end themselves and route these in worker/runtime-fork.ts.
  const UNCAUGHT_EVENTS = ['uncaughtException', 'uncaughtExceptionMonitor', 'unhandledRejection', 'rejectionHandled']
  const pageListeners = new Set<string>()
  // True while reportToPage hands the page an error the program's listeners have already had.
  let reporting = false

  /** The context carrier (async-context/carrier.ts), where the bundle holds one. */
  function carrying (): { readonly failures?: unknown, inFailureFrame: (reason: unknown, fn: () => void) => void } | undefined {
    return (globalThis as { $oc$?: ReturnType<typeof carrying> }).$oc$
  }

  function listenWhile (wanted: boolean, type: string, listener: (event: never) => void): void {
    if (wanted === pageListeners.has(type) || typeof target.addEventListener !== 'function') return
    if (wanted) { pageListeners.add(type); target.addEventListener(type, listener) } else { pageListeners.delete(type); target.removeEventListener?.(type, listener) }
  }

  function followListeners (): ShimProcess {
    if (host.end === undefined) {
      const wanted = captureCallback !== null || carrying()?.failures !== undefined || UNCAUGHT_EVENTS.some((name) => listenerCountOf(name) > 0)
      listenWhile(wanted, 'error', onPageError)
      listenWhile(wanted, 'unhandledrejection', onPageRejection)
      listenWhile(wanted, 'rejectionhandled', onPageRejectionHandled)
      listenWhile(listenerCountOf('SIGHUP') > 0, 'pagehide', onPageHide)
    }
    return process
  }

  function onPageError (event: { error?: unknown, message?: unknown, preventDefault: () => void }): void {
    // A resource that failed to load is no ErrorEvent. A null `error` is a thrown null only under Chromium's message for
    // one: a ResizeObserver's loop notice, a page Worker's error and another origin's script carry null and threw nothing here.
    if (reporting || !('error' in event) || (event.error === null && event.message !== 'Uncaught null')) return
    if (fatalException(event.error, false)) event.preventDefault()
  }

  // Node's default mode: a rejection with no 'unhandledRejection' listener is an uncaught exception. Both are heard in
  // the context the promise failed in, which the page's event does not name.
  function onPageRejection (event: { reason: unknown, promise: unknown, preventDefault: () => void }): void {
    const carrier = carrying()
    if (carrier === undefined) rejected(event)
    else carrier.inFailureFrame(event.reason, () => { rejected(event) })
  }

  function rejected (event: { reason: unknown, promise: unknown, preventDefault: () => void }): void {
    if (listenerCountOf('unhandledRejection') > 0) {
      event.preventDefault()
      emit('unhandledRejection', event.reason, event.promise)
    } else if (fatalException(event.reason instanceof Error ? event.reason : unhandledRejectionError(event.reason), true)) {
      event.preventDefault()
    }
  }

  function unhandledRejectionError (reason: unknown): Error {
    const shown = typeof reason === 'object' && reason !== null ? `#<${reason.constructor?.name ?? 'Object'}>` : String(reason)
    const error = new Error('This error originated either by throwing inside of an async function without a catch block, or by rejecting a ' +
      `promise which was not handled with .catch(). The promise rejected with the reason "${shown}".`)
    error.name = 'UnhandledPromiseRejection'
    return Object.assign(error, { code: 'ERR_UNHANDLED_REJECTION' })
  }

  function onPageRejectionHandled (event: { promise: unknown }): void {
    emit('rejectionHandled', event.promise)
  }

  // A page kept for the back button has not ended. A listener that calls `process.exit` gets 'exit' from it, as in Node.
  function onPageHide (event: { persisted?: boolean }): void {
    if (event.persisted === true) return
    try {
      emit('SIGHUP', 'SIGHUP', 1)
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'ERR_ORIVON_PROCESS_EXIT') report(error, 'nextTick')
    }
  }

  function emit (event: ProcessEventName, ...args: unknown[]): boolean {
    const events = process._events
    const handler = events[event]
    if (event === 'error' && handler === undefined) {
      const error = args[0]
      if (error instanceof Error) throw error
      throw Object.assign(nodeError(Error, 'ERR_UNHANDLED_ERROR', `Unhandled error. (${typeof error === 'string' ? `'${error}'` : String(error)})`), { context: error })
    }
    if (handler === undefined) return false
    if (typeof handler === 'function') Reflect.apply(handler, process, args)
    else for (const listener of [...handler]) Reflect.apply(listener, process, args)
    return true
  }

  function listenersOf (event: ProcessEventName, unwrap: boolean): ProcessListener[] {
    const list = process._events[event]
    if (list === undefined) return []
    return arrayOf(list).map((entry) => unwrap ? (entry as { listener?: ProcessListener }).listener ?? entry : entry)
  }

  function listenerCountOf (event: ProcessEventName, listener?: ProcessListener): number {
    const list = process._events[event]
    if (list === undefined) return 0
    if (listener === undefined || listener === null) return arrayOf(list).length
    return arrayOf(list).filter((entry) => entry === listener || (entry as { listener?: ProcessListener }).listener === listener).length
  }

  // ---- What Node registers on `process` itself. The two trackers follow the deprecated 'multipleResolves' event, which
  // nothing here emits, and stay so that listenerCount('newListener') and listenerCount('removeListener') are Node's 2.
  const watched = { multipleResolves: false }

  // `process.on('SIGKILL', ...)` and `'SIGSTOP'` fail in Node, which cannot catch either; the listener is not added.
  function startListeningIfSignal (type: unknown): void {
    if (type === 'SIGKILL' || type === 'SIGSTOP') throw errnoError(-22, 'uv_signal_start')
  }

  // Nothing is held for a signal listener, so nothing is let go when one is removed.
  function stopListeningIfSignal (): void {}

  function initialEvents (): ProcessListeners {
    const events = Object.create(null) as ProcessListeners
    events.newListener = [(name: unknown) => { if (name === 'multipleResolves') watched.multipleResolves = true }, startListeningIfSignal]
    events.removeListener = [(name: unknown) => { if (name === 'multipleResolves') watched.multipleResolves = listenerCountOf('multipleResolves') !== 0 }, stopListeningIfSignal]
    events.warning = onWarning
    return events
  }

  // ---- Ending the program. `exitCode` is an accessor with Node's checks; `exit` is Node's own sequence (the code, the
  // 'exit' event once, then `reallyExit`). Only a realm that can end a program ends it (see ProcessHost); a page throws.

  let exitCodeValue: number | undefined
  let exiting = false
  let currentDirectory = root

  const host: ProcessHost = { setDirectory: (directory) => { currentDirectory = directory } }

  function terminate (api: string, description: string, code: number | null, signal: string | null): never {
    if (host.end !== undefined) host.end(code, signal)
    throw Object.assign(new Error(`${description} was called, but an app tab cannot end its own process.`), { name: 'OrivonShimError', api, reason: 'not-applicable', code: 'ERR_ORIVON_PROCESS_EXIT' })
  }

  // Node's own sequence: the code, the 'exit' event once, then `reallyExit` with the code the listeners left.
  function exit (...args: unknown[]): never {
    if (args.length !== 0) process.exitCode = args[0] as number | undefined
    if (!exiting) {
      exiting = true
      emit('exit', process.exitCode || 0)
    }
    return process.reallyExit(process.exitCode || 0)
  }

  function reallyExit (code?: unknown): never {
    const status = Number(code) | 0
    return terminate('process.exit', `process.exit(${status})`, status, null)
  }
  ;(reallyExit as unknown as Record<symbol, ProcessHost>)[Symbol.for('orivon.process.host')] = host

  function abort (): never {
    return terminate('process.abort', 'process.abort()', null, 'SIGABRT')
  }

  // ---- Signals, numbered as 'linux' numbers them: os.constants.signals, in its order.
  const SIGNAL_NUMBERS: Record<string, number | undefined> = Object.assign(Object.create(null) as object, {
    SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGIOT: 6, SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10,
    SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 17, SIGSTKFLT: 16, SIGCONT: 18, SIGSTOP: 19,
    SIGTSTP: 20, SIGTTIN: 21, SIGTTOU: 22, SIGURG: 23, SIGXCPU: 24, SIGXFSZ: 25, SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28,
    SIGIO: 29, SIGPOLL: 29, SIGPWR: 30, SIGSYS: 31
  })
  const SIGNAL_NAMES: Record<number, string> = {}
  for (const name of Object.keys(SIGNAL_NUMBERS)) SIGNAL_NAMES[SIGNAL_NUMBERS[name] as number] ??= name

  // What a signal does to a program with no listener for it. A page cannot stop itself, so the stop signals do nothing too;
  // SIGUSR1 starts Node's inspector, which the shim has none of. Every other signal ends the program.
  const SIGNALS_THAT_PASS = new Set(['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH', 'SIGPIPE', 'SIGXFSZ', 'SIGUSR1', 'SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU'])

  // The slot child-process/pids.ts fills when it loads: the children this realm started, by the pid it gave each.
  interface PidSlot {
    signalChild: (pid: number, signal: string | 0) => boolean | undefined
    signalGroup?: (pid: number, signal: string | 0) => boolean | undefined
  }

  function toInt32 (value: unknown): number {
    return Number(value) | 0
  }

  // Node's `_kill`: a negative errno, or 0. A process group, pid 0, is the realm's own process too, and pid 1 is another
  // user's (EPERM). The system
  // looks the process up before it looks at the signal, so a pid nothing has is ESRCH whatever the signal is, and a signal
  // outside 0..64 is EINVAL only for a process that exists.
  function sendSignal (pid: unknown, signal: unknown): number {
    const target = toInt32(pid)
    const number = toInt32(signal)
    const invalid = number < 0 || number > 64
    const name = number === 0 ? 0 : SIGNAL_NAMES[number] ?? `SIG${number}`
    if (target === process.pid || target === 0) {
      if (invalid) return -22
      if (name === 0) return 0
      if (name !== 'SIGKILL' && name !== 'SIGSTOP' && listenerCountOf(name) > 0) {
        shimSetImmediate(() => { emit(name, name, number) })
        return 0
      }
      if (!SIGNALS_THAT_PASS.has(name)) terminate('process.kill', `a signal that ends the process (${name})`, null, name)
      return 0
    }
    if (target < 0) {
      // The group of a child started `detached`.
      const group = (globalThis as unknown as Record<symbol, PidSlot | undefined>)[Symbol.for('orivon.process.pids')]
      if (group?.signalGroup?.(-target, 0) !== true) return -3
      if (invalid) return -22
      return name === 0 || group.signalGroup(-target, name) === true ? 0 : -3
    }
    if (target === 1) return invalid ? -22 : -1
    const children = (globalThis as unknown as Record<symbol, PidSlot | undefined>)[Symbol.for('orivon.process.pids')]
    if (children?.signalChild(target, 0) !== true) return -3
    if (invalid) return -22
    return name === 0 || children.signalChild(target, name) === true ? 0 : -3
  }

  function kill (pid: unknown, signal?: unknown): true {
    if ((pid as number) != ((pid as number) | 0)) throw invalidArgType('pid', 'of type number', pid)
    let error: number
    if (signal === ((signal as number) | 0)) error = process._kill(pid as number, signal as number)
    else {
      const name = signal || 'SIGTERM'
      const number = typeof name === 'string' ? SIGNAL_NUMBERS[name] : undefined
      if (number === undefined) throw nodeError(TypeError, 'ERR_UNKNOWN_SIGNAL', `Unknown signal: ${String(name)}`)
      error = process._kill(pid as number, number)
    }
    if (error !== 0) throw errnoError(error, 'kill')
    return true
  }

  // `process.ref(x)` and `unref(x)` call the method an object marks itself with, `Symbol.for('nodejs.ref')`, or its own `ref`
  // (a timer, a socket), and nothing for a value that has neither or is `null` or `undefined`.
  function ref (maybeRefable?: unknown): void {
    if (maybeRefable === null || maybeRefable === undefined) return
    const holder = maybeRefable as { [key: symbol]: unknown, ref?: unknown }
    const method = holder[Symbol.for('nodejs.ref')] || holder.ref
    if (typeof method === 'function') Reflect.apply(method, maybeRefable, [])
  }

  function unref (maybeRefable?: unknown): void {
    if (maybeRefable === null || maybeRefable === undefined) return
    const holder = maybeRefable as { [key: symbol]: unknown, unref?: unknown }
    const method = holder[Symbol.for('nodejs.unref')] || holder.unref
    if (typeof method === 'function') Reflect.apply(method, maybeRefable, [])
  }

  // ---- The working directory, kept per realm. A directory outside the app's files is refused as every fs path outside
  // them is (fs/paths.ts); one the synchronous fs can look up (Symbol.for('orivon.process.fs'), set when fs loads) must
  // exist and be a directory, and where that cannot be asked it is taken as given.
  function resolveDirectory (base: string, directory: string): string {
    const parts: string[] = []
    for (const part of (directory.startsWith('/') ? directory : `${base}/${directory}`).split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') parts.pop()
      else parts.push(part)
    }
    return `/${parts.join('/')}`
  }

  function chdirError (code: 'ENOENT' | 'ENOTDIR', directory: string): Error & { errno: number, code: string, syscall: string, path: string, dest: string } {
    const errno = code === 'ENOENT' ? -2 : -20
    const words = code === 'ENOENT' ? 'no such file or directory' : 'not a directory'
    return Object.assign(new Error(`${code}: ${words}, chdir '${currentDirectory}' -> '${directory}'`), { errno, code, syscall: 'chdir', path: currentDirectory, dest: directory })
  }

  function chdir (directory?: unknown): void {
    if (typeof directory !== 'string') throw invalidArgType('directory', 'of type string', directory)
    if (directory === '') throw chdirError('ENOENT', directory)
    const resolved = resolveDirectory(currentDirectory, directory)
    if (resolved !== root && !resolved.startsWith(`${root}/`)) {
      throw Object.assign(new Error(`EACCES: permission denied (outside this app's files, which live under ${root}), chdir '${directory}'`), { errno: -13, code: 'EACCES', syscall: 'chdir', path: directory })
    }
    const fs = filesOf()
    if (fs?.statSync !== undefined) {
      let found: { isDirectory: () => boolean } | undefined
      try {
        found = fs.statSync(resolved, { throwIfNoEntry: false })
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        if (code === 'ENOENT' || code === 'ENOTDIR') throw chdirError(code, directory)
        // A realm with no synchronous fs cannot ask: the directory is taken as given.
        if (code !== 'ERR_ORIVON_FS_SYNC_UNSUPPORTED') throw error
        moveTo(resolved)
        return
      }
      if (found === undefined) throw chdirError('ENOENT', directory)
      if (!found.isDirectory()) throw chdirError('ENOTDIR', directory)
    }
    moveTo(resolved)
  }

  function moveTo (directory: string): void {
    currentDirectory = directory
    host.directoryChanged?.(directory)
  }

  function validateString (value: unknown, name: string): string {
    if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value)
    return value
  }

  function validateBoolean (value: unknown, name: string): boolean {
    if (typeof value !== 'boolean') throw invalidArgType(name, 'of type boolean', value)
    return value
  }

  // An object, or a function where `allowFunction`: never null and never an array.
  function validateObject (value: unknown, name: string, allowFunction = false): object {
    if (value === null || Array.isArray(value) || (typeof value !== 'object' && !(allowFunction && typeof value === 'function'))) {
      throw invalidArgType(name, 'of type object', value)
    }
    return value as object
  }

  function frozenCopy<T> (value: T): T {
    if (typeof value !== 'object' || value === null) return value
    const copy = Array.isArray(value)
      ? value.map(frozenCopy)
      : Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, frozenCopy(entry)]))
    return Object.freeze(copy) as T
  }

  // Users and groups. The page is a user who is not root, as os.userInfo() says (polyfills/os.ts's USER, which this function
  // may not import: a test holds the two together), so a change to the own id does nothing and any other is refused. The only
  // names it knows are `root` and the own user, whose group has the same name.
  const OWN_ID = 1000
  const NO_ID = 4294967295
  const KNOWN_NAMES = new Map<string, number>([['root', 0], ['user', OWN_ID]])

  function identifier (value: unknown, name: string): number | string {
    if (typeof value === 'number') {
      if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
      if (value < 0 || value > NO_ID) throw outOfRange(name, '>= 0 && <= 4294967295', value)
      return value
    }
    if (typeof value !== 'string') throw invalidArgType(name, 'one of type number or string', value)
    return value
  }

  function unknownCredential (kind: 'User' | 'Group', value: number | string): Error & { code: string } {
    return nodeError(Error, 'ERR_UNKNOWN_CREDENTIAL', `${kind} identifier does not exist: ${String(value)}`)
  }

  // A number names an id of the system, but the last one, which stands for none; a name must be one the shim knows.
  function credential (kind: 'User' | 'Group', value: number | string): number {
    const id = typeof value === 'number' ? (value === NO_ID ? undefined : value) : KNOWN_NAMES.get(value)
    if (id === undefined) throw unknownCredential(kind, value)
    return id
  }

  function notPermitted (syscall: string): Error {
    const error = new Error('EPERM, Operation not permitted') as Error & { errno: number, code: string, syscall: string }
    error.errno = 1
    error.code = 'EPERM'
    error.syscall = syscall
    return error
  }

  function changeId (syscall: string, kind: 'User' | 'Group', value: unknown): void {
    if (credential(kind, identifier(value, 'id')) !== OWN_ID) throw notPermitted(syscall)
  }

  function changeGroups (groups: unknown): never {
    if (!Array.isArray(groups)) throw invalidArgType('groups', 'an instance of Array', groups)
    // An index, not `map`: a hole in the list is an undefined group, which Node refuses.
    const wanted: Array<number | string> = []
    for (let at = 0; at < groups.length; at++) wanted.push(identifier(groups[at], `groups[${String(at)}]`))
    for (const group of wanted) credential('Group', group)
    throw notPermitted('setgroups')
  }

  function initializeGroups (user: unknown, extraGroup: unknown): never {
    const who = identifier(user, 'user')
    const extra = identifier(extraGroup, 'extraGroup')
    if (typeof who === 'number' && ![...KNOWN_NAMES.values()].includes(who)) throw unknownCredential('User', who)
    credential('Group', extra)
    throw notPermitted('initgroups')
  }

  // process.debugPort: Node converts what it is given to an int32 (`+` throws for a symbol or a bigint, as Node's conversion
  // does) and accepts 0 or a port from 1024 to 65535. Nothing listens.
  let debugPort = node.debugPort
  function setDebugPort (value: unknown): void {
    const port = (+(value as number)) | 0
    if (port !== 0 && (port < 1024 || port > 65535)) {
      throw Object.assign(new RangeError('process.debugPort must be 0 or in range 1024 to 65535'), { code: 'ERR_OUT_OF_RANGE' })
    }
    debugPort = port
  }

  // process.sourceMapsEnabled and process.setSourceMapsEnabled. Nothing here maps a stack: the flag is the one module.ts keeps
  // (polyfills/module-source-maps.ts), the registered slot, written as the frozen object with no prototype that Node's
  // getSourceMapsSupport answers. process.setSourceMapsEnabled(v) is setSourceMapsSupport(v, { nodeModules: v, generatedCode: v }).
  const SOURCE_MAPS = Symbol.for('orivon.process.sourceMaps')
  function sourceMapsEnabled (): boolean {
    const state = (globalThis as unknown as Record<symbol, { enabled?: unknown } | undefined>)[SOURCE_MAPS]
    return state?.enabled === true
  }

  function setSourceMapsEnabled (enabled: unknown): void {
    validateBoolean(enabled, 'enabled')
    ;(globalThis as unknown as Record<symbol, unknown>)[SOURCE_MAPS] = Object.freeze({ __proto__: null, enabled, nodeModules: enabled, generatedCode: enabled })
  }

  // The pieces below are ported from Node.js, lib/internal/process/per_thread.js (process.allowedNodeEnvironmentFlags) and
  // lib/internal/process/finalization.js (process.finalization), with Node's primordials written as the methods they call.
  //
  // Copyright Node.js contributors. All rights reserved.
  //
  // Permission is hereby granted, free of charge, to any person obtaining a copy
  // of this software and associated documentation files (the "Software"), to
  // deal in the Software without restriction, including without limitation the
  // rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
  // sell copies of the Software, and to permit persons to whom the Software is
  // furnished to do so, subject to the following conditions:
  //
  // The above copyright notice and this permission notice shall be included in
  // all copies or substantial portions of the Software.
  //
  // THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  // IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  // FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  // AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  // LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
  // FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
  // IN THE SOFTWARE.
  function buildAllowedFlags (array: readonly string[]): ReadonlySet<string> {
    const kInternal = Symbol('internal properties')
    // The flags without their leading dashes, for a `has` that is given none.
    const nodeFlags = array.map((flag) => flag.replace(/^--?/, ''))

    class NodeEnvironmentFlagsSet extends Set<string> {
      declare readonly [kInternal]: { readonly array: readonly string[], set?: Set<string> }

      constructor (flags: readonly string[]) {
        super()
        this[kInternal] = { array: flags }
      }

      override add (): this {
        return this
      }

      override delete (): boolean {
        return false
      }

      override clear (): void {}

      // True for the permutations of a flag: leading dashes present or not, underscores for dashes, a `=value` dropped.
      override has (key: unknown): boolean {
        if (typeof key !== 'string') return false
        const dashed = key.replace(/_/g, '-')
        if (/^--?/.test(dashed)) return this[kInternal].array.includes(dashed.replace(/=.*$/, ''))
        return nodeFlags.includes(dashed)
      }

      override entries () {
        this[kInternal].set ??= new Set(this[kInternal].array)
        return Set.prototype.entries.call(this[kInternal].set) as ReturnType<Set<string>['entries']>
      }

      override forEach (callback: (value: string, key: string, set: Set<string>) => void, thisArg: unknown = undefined): void {
        this[kInternal].array.forEach((value) => { Reflect.apply(callback, thisArg, [value, value, this]) })
      }

      override get size (): number {
        return this[kInternal].array.length
      }

      override values () {
        this[kInternal].set ??= new Set(this[kInternal].array)
        return Set.prototype.values.call(this[kInternal].set) as ReturnType<Set<string>['values']>
      }
    }
    const flagSetValues = NodeEnvironmentFlagsSet.prototype.values
    NodeEnvironmentFlagsSet.prototype.keys = flagSetValues
    NodeEnvironmentFlagsSet.prototype[Symbol.iterator] = flagSetValues
    Object.freeze(NodeEnvironmentFlagsSet.prototype.constructor)
    Object.freeze(NodeEnvironmentFlagsSet.prototype)
    return Object.freeze(new NodeEnvironmentFlagsSet(array))
  }

  // process.finalization: runs a callback with an object when the process ends, over a FinalizationRegistry and the
  // process's own 'exit' and 'beforeExit' events. A closing tab fires neither event, so nothing runs there.
  const experimentalWarnings = new Set<string>()
  function emitExperimentalWarning (feature: string): void {
    if (experimentalWarnings.has(feature)) return
    experimentalWarnings.add(feature)
    process.emitWarning(`${feature} is an experimental feature and might change at any time`, 'ExperimentalWarning')
  }

  function createFinalization (): ProcessFinalization {
    type FinalizationEvent = 'exit' | 'beforeExit'
    type FinalizationRef = WeakRef<object> & { fn: (object: object, event: FinalizationEvent) => void }
    let registry: FinalizationRegistry<FinalizationRef> | null = null
    const refs: Record<FinalizationEvent, FinalizationRef[]> = { exit: [], beforeExit: [] }
    const functions: Record<FinalizationEvent, () => void> = {
      exit: () => { callRefsToFree('exit') },
      beforeExit: () => { callRefsToFree('beforeExit') }
    }

    function install (event: FinalizationEvent): void {
      if (refs[event].length > 0) return
      process.on(event, functions[event])
    }

    function uninstall (event: FinalizationEvent): void {
      if (refs[event].length > 0) return
      process.removeListener(event, functions[event])
      if (refs.exit.length === 0 && refs.beforeExit.length === 0) registry = null
    }

    function callRefsToFree (event: FinalizationEvent): void {
      for (const ref of refs[event]) {
        const object = ref.deref()
        // Garbage collection is not deterministic: the object may be gone.
        if (object !== undefined) ref.fn(object, event)
      }
      refs[event] = []
    }

    function clear (ref: FinalizationRef): void {
      for (const event of ['exit', 'beforeExit'] as const) {
        const index = refs[event].indexOf(ref)
        if (index !== -1) refs[event].splice(index, 1)
        uninstall(event)
      }
    }

    function registerFor (event: FinalizationEvent, object: object, fn: (object: object, event: FinalizationEvent) => void): void {
      install(event)
      const ref = new WeakRef(object) as FinalizationRef
      ref.fn = fn
      registry ??= new FinalizationRegistry(clear)
      registry.register(object, ref)
      refs[event].push(ref)
    }

    return {
      register (object, fn) {
        emitExperimentalWarning('process.finalization.register')
        validateObject(object, 'obj', true)
        registerFor('exit', object, fn as (object: object, event: FinalizationEvent) => void)
      },
      registerBeforeExit (object, fn) {
        emitExperimentalWarning('process.finalization.registerBeforeExit')
        validateObject(object, 'obj', true)
        registerFor('beforeExit', object, fn as (object: object, event: FinalizationEvent) => void)
      },
      unregister (object) {
        emitExperimentalWarning('process.finalization.unregister')
        if (registry === null) return
        registry.unregister(object)
        for (const event of ['exit', 'beforeExit'] as const) {
          refs[event] = refs[event].filter((ref) => {
            const held = ref.deref()
            return held !== undefined && held !== object
          })
          uninstall(event)
        }
      }
    }
  }

  // process.report. The settings validate as Node's do. getReport() builds Node's document from what the page knows (the
  // header from `process` and what `os` answers, the heap from performance.memory where Chromium has it, the rest empty or
  // zero: a page has no native stack, libuv handles or limits). writeReport() writes it as JSON through the registered slot
  // Symbol.for('orivon.process.fs') that fs/fs.ts fills, so a page without `fs` throws as a folder that is not there does.
  // Node's official Linux x64 builds are compiled against glibc 2.28, which a report names as both versions.
  const GLIBC_VERSION = '2.28'
  const reportSettings = {
    directory: '', filename: '', compact: false, excludeNetwork: false, signal: 'SIGUSR2', reportOnFatalError: false,
    reportOnSignal: false, reportOnUncaughtException: false, excludeEnv: false
  }
  let reportCount = 0

  function validateSignalName (value: unknown, name: string): void {
    const signal = validateString(value, name)
    if (SIGNAL_NUMBERS[signal] !== undefined) return
    const capitals = SIGNAL_NUMBERS[signal.toUpperCase()] !== undefined ? ' (signals must use all capital letters)' : ''
    throw nodeError(TypeError, 'ERR_UNKNOWN_SIGNAL', `Unknown signal: ${signal}${capitals}`)
  }

  function reportStack (err: unknown): Record<string, unknown> {
    const source = (typeof err === 'object' && err !== null ? err : {}) as Record<string, unknown>
    if (typeof source['stack'] !== 'string') return { message: 'No stack.', stack: ['Unavailable.'], errorProperties: {} }
    const lines = source['stack'].split('\n')
    const frames = lines.slice(1).map((line) => line.trim()).filter((line) => line !== '')
    const errorProperties: Record<string, string> = {}
    for (const key of Object.keys(source)) {
      if (key === 'stack' || key === 'message') continue
      try { errorProperties[key] = String(source[key]) } catch {}
    }
    const message = err instanceof Error ? String(err) : lines[0] ?? ''
    return frames.length > 0 ? { message, stack: frames, errorProperties } : { message, errorProperties }
  }

  function buildReport (event: string, trigger: string, filename: string | null, err: unknown): Record<string, unknown> {
    const heap = (performance as { memory?: { usedJSHeapSize: number, totalJSHeapSize: number, jsHeapSizeLimit: number } }).memory
    const now = Date.now()
    const deviceMemory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory
    const { name, lts, sourceUrl, headersUrl } = process.release as Record<string, string>
    const space = { memorySize: 0, committedMemory: 0, capacity: 0, used: 0, available: 0 }
    const limit = { soft: 'unlimited', hard: 'unlimited' }
    const cpu = { userCpuSeconds: performance.now() / 1000, kernelCpuSeconds: 0, cpuConsumptionPercent: 0, userCpuConsumptionPercent: 0, kernelCpuConsumptionPercent: 0 }
    const header: Record<string, unknown> = {
      reportVersion: 5,
      event,
      trigger,
      filename,
      dumpEventTime: new Date(now).toISOString().replace(/\.\d+Z$/, 'Z'),
      dumpEventTimeStamp: String(now),
      processId: process.pid,
      threadId: 0,
      cwd: process.cwd(),
      commandLine: [process.argv0, ...process.argv.slice(1)],
      nodejsVersion: process.version,
      glibcVersionRuntime: GLIBC_VERSION,
      glibcVersionCompiler: GLIBC_VERSION,
      wordSize: 64,
      arch: process.arch,
      platform: process.platform,
      componentVersions: Object.fromEntries(Object.entries(process.versions).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
      release: { name, lts, headersUrl, sourceUrl },
      osName: node.osType,
      osRelease: globalThis.navigator?.appVersion ?? '',
      osVersion: '#1 SMP PREEMPT_DYNAMIC',
      osMachine: 'x86_64',
      cpus: Array.from({ length: Math.max(1, globalThis.navigator?.hardwareConcurrency ?? 1) }, () => ({ model: '', speed: 0, user: 0, nice: 0, sys: 0, idle: 0, irq: 0 })),
      networkInterfaces: [],
      host: globalThis.location?.hostname ?? ''
    }
    if (reportSettings.excludeNetwork) delete header['networkInterfaces']
    const document: Record<string, unknown> = {
      header,
      javascriptStack: reportStack(err),
      javascriptHeap: {
        totalMemory: heap?.totalJSHeapSize ?? 0,
        executableMemory: 0,
        totalCommittedMemory: heap?.totalJSHeapSize ?? 0,
        availableMemory: (heap?.jsHeapSizeLimit ?? 0) - (heap?.usedJSHeapSize ?? 0),
        totalGlobalHandlesMemory: 0,
        usedGlobalHandlesMemory: 0,
        usedMemory: heap?.usedJSHeapSize ?? 0,
        memoryLimit: heap?.jsHeapSizeLimit ?? 0,
        mallocedMemory: 0,
        externalMemory: 0,
        peakMallocedMemory: 0,
        nativeContextCount: 1,
        detachedContextCount: 0,
        doesZapGarbage: 0,
        heapSpaces: Object.fromEntries([
          'read_only_space', 'new_space', 'old_space', 'code_space', 'shared_space', 'trusted_space', 'shared_trusted_space',
          'new_large_object_space', 'large_object_space', 'code_large_object_space', 'shared_large_object_space',
          'shared_trusted_large_object_space', 'trusted_large_object_space'
        ].map((each) => [each, { ...space }]))
      },
      nativeStack: [],
      resourceUsage: {
        free_memory: 0,
        total_memory: (deviceMemory ?? 0) * 2 ** 30,
        rss: heap?.totalJSHeapSize ?? 0,
        constrained_memory: 0,
        available_memory: 0,
        ...cpu,
        maxRss: heap?.totalJSHeapSize ?? 0,
        pageFaults: { IORequired: 0, IONotRequired: 0 },
        fsActivity: { reads: 0, writes: 0 }
      },
      uvthreadResourceUsage: { ...cpu, fsActivity: { reads: 0, writes: 0 } },
      libuv: [],
      workers: [],
      environmentVariables: { ...process.env },
      userLimits: Object.fromEntries([
        'core_file_size_blocks', 'data_seg_size_bytes', 'file_size_blocks', 'max_locked_memory_bytes', 'max_memory_size_bytes',
        'open_files', 'stack_size_bytes', 'cpu_time_seconds', 'max_user_processes', 'virtual_memory_bytes'
      ].map((each) => [each, { ...limit }])),
      sharedObjects: []
    }
    if (reportSettings.excludeEnv) delete document['environmentVariables']
    return document
  }

  // Node writes `report.<date>.<time>.<pid>.<thread>.<sequence>.json` by default, in the local time.
  function defaultReportName (): string {
    const date = new Date()
    const two = (value: number): string => String(value).padStart(2, '0')
    const day = `${String(date.getFullYear())}${two(date.getMonth() + 1)}${two(date.getDate())}`
    const time = `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
    return `report.${day}.${time}.${String(process.pid)}.0.${String(++reportCount).padStart(3, '0')}.json`
  }

  function writeReportFile (event: string, trigger: string, file: string | undefined, err: unknown): string {
    const name = file ?? (reportSettings.filename !== '' ? reportSettings.filename : defaultReportName())
    const path = file === undefined && reportSettings.directory !== '' ? `${reportSettings.directory.replace(/\/$/, '')}/${name}` : name
    const content = `${JSON.stringify(buildReport(event, trigger, path, err), null, reportSettings.compact ? undefined : 2)}\n`
    const files = filesOf()
    if (files?.writeFileSync === undefined) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { errno: -2, code: 'ENOENT', syscall: 'open', path })
    }
    try {
      files.writeFileSync(path, content)
    } catch (error) {
      const errno = (error as { errno?: unknown }).errno
      process.stderr.write(`\nFailed to open Node.js report file: ${path} (errno: ${String(typeof errno === 'number' ? Math.abs(errno) : 2)})\n`)
      return ''
    }
    process.stderr.write(`\nWriting Node.js report to file: ${name}\nNode.js report completed\n`)
    return name
  }

  // The signal a report is asked for by, once `reportOnSignal` is set: the process's own listeners are what run on a signal.
  function writeReportOnSignal (signal: string): void {
    writeReportFile(signal, 'Signal', undefined, undefined)
  }

  function addReportSignalHandler (signal?: string): void {
    if (reportSettings.reportOnSignal) process.on(signal ?? reportSettings.signal, writeReportOnSignal)
  }

  function removeReportSignalHandler (): void {
    if (reportSettings.signal !== '') process.removeListener(reportSettings.signal, writeReportOnSignal)
  }

  const diagnosticReport: ProcessReport = {
    writeReport (file, err) {
      let path: string | undefined
      let given: unknown = err
      if (typeof file === 'object' && file !== null) {
        given = file
      } else if (file !== undefined) {
        path = validateString(file, 'file')
        if (path.includes('\0')) throw nodeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'path' must be a string, Uint8Array, or URL without null bytes. Received ${JSON.stringify(path)}`)
      }
      if (given === undefined) given = nodeError(Error, 'ERR_SYNTHETIC', 'JavaScript Callstack')
      else validateObject(given, 'err')
      return writeReportFile('JavaScript API', 'API', path, given)
    },
    getReport (err) {
      const given: unknown = err === undefined ? nodeError(Error, 'ERR_SYNTHETIC', 'JavaScript Callstack') : validateObject(err, 'err')
      return buildReport('JavaScript API', 'GetReport', null, given)
    },
    get directory () { return reportSettings.directory },
    set directory (value: string) { reportSettings.directory = validateString(value, 'directory') },
    get filename () { return reportSettings.filename },
    set filename (value: string) { reportSettings.filename = validateString(value, 'filename') },
    get compact () { return reportSettings.compact },
    set compact (value: boolean) { reportSettings.compact = validateBoolean(value, 'compact') },
    get excludeNetwork () { return reportSettings.excludeNetwork },
    set excludeNetwork (value: boolean) { reportSettings.excludeNetwork = validateBoolean(value, 'excludeNetwork') },
    get signal () { return reportSettings.signal },
    set signal (value: string) {
      validateSignalName(value, 'signal')
      removeReportSignalHandler()
      addReportSignalHandler(value)
      reportSettings.signal = value
    },
    get reportOnFatalError () { return reportSettings.reportOnFatalError },
    set reportOnFatalError (value: boolean) { reportSettings.reportOnFatalError = validateBoolean(value, 'trigger') },
    get reportOnSignal () { return reportSettings.reportOnSignal },
    set reportOnSignal (value: boolean) {
      reportSettings.reportOnSignal = validateBoolean(value, 'trigger')
      removeReportSignalHandler()
      addReportSignalHandler()
    },
    get reportOnUncaughtException () { return reportSettings.reportOnUncaughtException },
    set reportOnUncaughtException (value: boolean) { reportSettings.reportOnUncaughtException = validateBoolean(value, 'trigger') },
    get excludeEnv () { return reportSettings.excludeEnv },
    set excludeEnv (value: boolean) { reportSettings.excludeEnv = validateBoolean(value, 'excludeEnv') }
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

  // One callback may take every uncaught error of the program (process.setUncaughtExceptionCaptureCallback); while it is
  // set, 'uncaughtException' listeners hear nothing, as in Node.
  let captureCallback: ((error: unknown) => void) | null = null

  function setUncaughtExceptionCaptureCallback (callback: unknown): void {
    if (callback === null) { captureCallback = null; followListeners(); return }
    if (typeof callback !== 'function') throw invalidArgType('fn', 'of type function or null', callback)
    if (captureCallback !== null) throw nodeError(Error, 'ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET', '`process.setupUncaughtExceptionCapture()` was called while a capture callback was already active')
    captureCallback = callback as (error: unknown) => void
    followListeners()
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
  // The members are assigned in the constructors, not declared as class fields: this function is serialised and evaluated
  // alone in the page, and a host that bundles it for a target below ES2022 puts the helper a class field needs outside it.
  class SyncWriteStream extends StandInEmitter {
    declare fd: number
    declare readable: boolean
    declare autoClose: boolean
    declare _type: string
    declare _isStdio: boolean

    constructor (fd: number, print: (text: string) => void) {
      super()
      this.fd = fd
      this.readable = false
      this.autoClose = false
      this._type = 'fs'
      this._isStdio = true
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
    declare fd: number
    declare readable: boolean

    constructor () {
      super()
      this.fd = 0
      this.readable = true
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

  // What reports on the process from outside: CPU time and memory, what is still pending, and the lookups of the module
  // system. Nothing here imports. What another module holds (the built-in registry, the constants, the synchronous fs,
  // the .env parser) is read at call time from a slot that module sets when it loads, on this target or else on the
  // realm's global, so a bundle without that module answers by the limits the row notes name.
  // CPU time is not measurable from a page: both readings are the microseconds since the realm started, all of it
  // `user`, which is the most a process could have used, and a reading taken later is never smaller.
  function checkedUsage (previous: unknown): { user: number, system: number } | undefined {
    if (!previous) return undefined
    const held = previous as { user?: unknown, system?: unknown }
    for (const key of ['user', 'system'] as const) {
      const part = held[key]
      if (typeof part === 'number' && part <= Number.MAX_SAFE_INTEGER && part >= 0) continue
      if (typeof previous !== 'object' || Array.isArray(previous)) throw invalidArgType('prevValue', 'of type object', previous)
      if (typeof part !== 'number') throw invalidArgType(`prevValue.${key}`, 'of type number', part)
      throw nodeError(RangeError, 'ERR_INVALID_ARG_VALUE', `The property 'prevValue.${key}' is invalid. Received ${Object.is(part, -0) ? '-0' : String(part)}`)
    }
    return { user: held.user as number, system: held.system as number }
  }

  function usageSince (previous: unknown): { user: number, system: number } {
    const before = checkedUsage(previous)
    const user = Math.floor(performance.now() * 1000)
    return before === undefined ? { user, system: 0 } : { user: user - before.user, system: 0 - before.system }
  }

  function cpuUsage (previous?: unknown): { user: number, system: number } {
    return usageSince(previous)
  }

  function threadCpuUsage (previous?: unknown): { user: number, system: number } {
    return usageSince(previous)
  }

  type HeapReading = { usedJSHeapSize: number, totalJSHeapSize: number, jsHeapSizeLimit: number }
  const heapReading = (): HeapReading | undefined => (performance as unknown as { memory?: HeapReading }).memory
  let largestHeap = 0

  function resourceUsage (): Record<string, number> {
    const cpu = usageSince(undefined)
    largestHeap = Math.max(largestHeap, heapReading()?.totalJSHeapSize ?? 0)
    return {
      userCPUTime: cpu.user,
      systemCPUTime: cpu.system,
      maxRSS: Math.ceil(largestHeap / 1024),
      sharedMemorySize: 0,
      unsharedDataSize: 0,
      unsharedStackSize: 0,
      minorPageFault: 0,
      majorPageFault: 0,
      swappedOut: 0,
      fsRead: 0,
      fsWrite: 0,
      ipcSent: 0,
      ipcReceived: 0,
      signalsCount: 0,
      voluntaryContextSwitches: 0,
      involuntaryContextSwitches: 0
    }
  }

  // The heap the engine may still grow into; else the device's memory as the browser rounds it; else no limit that can be read.
  function availableMemory (): number {
    const heap = heapReading()
    if (heap !== undefined) return Math.max(0, heap.jsHeapSizeLimit - heap.usedJSHeapSize)
    const device = (globalThis as unknown as { navigator?: { deviceMemory?: number } }).navigator?.deviceMemory
    return typeof device === 'number' ? Math.floor(device * 2 ** 30) : Number.MAX_SAFE_INTEGER
  }

  // 2 ** 64, what Node answers when no cgroup limit applies.
  function constrainedMemory (): number {
    return 2 ** 64
  }

  // Everything pending that is not a timer of this file: a child process, a Worker, a socket, a request. A later
  // module registers what it starts with add(kind, owner) and drops it with remove(owner), under Node's own type
  // name for the kind ('ProcessWrap', 'FSReqCallback'): it never touches this code.
  const resourceEntries: Array<{ kind: string, owner: object }> = []
  const resourceRegistry = {
    add (kind: string, owner: object): void { resourceEntries.push({ kind, owner }) },
    remove (owner: object): void {
      for (let at = resourceEntries.length - 1; at >= 0; at--) if (resourceEntries[at]?.owner === owner) resourceEntries.splice(at, 1)
    }
  }
  ;(target as unknown as Record<symbol, unknown>)[Symbol.for('orivon.process.resources')] = resourceRegistry

  // Node's request type names; every other registered kind is a handle.
  const REQUEST_KIND = /^(?:FSReq\w*|\w*ReqWrap|\w*Req|\w*ConnectWrap|ShutdownWrap|WriteWrap|SendWrap)$/

  // Node counts what keeps its loop alive: a handle or timer taken off with unref() is not there.
  function liveEntries (requests: boolean): Array<{ kind: string, owner: object }> {
    return resourceEntries.filter((entry) => {
      const hasRef = (entry.owner as { hasRef?: unknown }).hasRef
      return REQUEST_KIND.test(entry.kind) === requests && !(typeof hasRef === 'function' && hasRef.call(entry.owner) === false)
    })
  }

  function getActiveResourcesInfo (): string[] {
    const info = [...liveEntries(true), ...liveEntries(false)].map((entry) => entry.kind)
    for (const state of pendingTimeouts.values()) if (state.refed) info.push('Timeout')
    for (const state of immediates.values()) if (state.refed) info.push('Immediate')
    return info
  }

  function _getActiveHandles (): object[] {
    return liveEntries(false).map((entry) => entry.owner)
  }

  function _getActiveRequests (): object[] {
    return liveEntries(true).map((entry) => entry.owner)
  }

  // `config` is answerable here, as are the tables `constants.trace` and `constants.internal`, which no module of Node
  // exposes. `constants`, `util` and `os` need the polyfills that hold their data: each hands over the part a binding reads
  // as it loads (polyfills/process-slots.ts), so a bundle answers from the modules it holds. The others that are data or plain
  // calls come from polyfills/process-bindings.ts, and the rest, libuv handles, are refused as Node refuses a name it has not exposed.
  // Node 24.11.1's `process.binding('constants').trace` and `.internal`.
  const TRACE_CONSTANTS = Object.assign(Object.create(null) as Record<string, number>, {
    TRACE_EVENT_PHASE_BEGIN: 66,
    TRACE_EVENT_PHASE_END: 69,
    TRACE_EVENT_PHASE_COMPLETE: 88,
    TRACE_EVENT_PHASE_INSTANT: 73,
    TRACE_EVENT_PHASE_ASYNC_BEGIN: 83,
    TRACE_EVENT_PHASE_ASYNC_STEP_INTO: 84,
    TRACE_EVENT_PHASE_ASYNC_STEP_PAST: 112,
    TRACE_EVENT_PHASE_ASYNC_END: 70,
    TRACE_EVENT_PHASE_NESTABLE_ASYNC_BEGIN: 98,
    TRACE_EVENT_PHASE_NESTABLE_ASYNC_END: 101,
    TRACE_EVENT_PHASE_NESTABLE_ASYNC_INSTANT: 110,
    TRACE_EVENT_PHASE_FLOW_BEGIN: 115,
    TRACE_EVENT_PHASE_FLOW_STEP: 116,
    TRACE_EVENT_PHASE_FLOW_END: 102,
    TRACE_EVENT_PHASE_METADATA: 77,
    TRACE_EVENT_PHASE_COUNTER: 67,
    TRACE_EVENT_PHASE_SAMPLE: 80,
    TRACE_EVENT_PHASE_CREATE_OBJECT: 78,
    TRACE_EVENT_PHASE_SNAPSHOT_OBJECT: 79,
    TRACE_EVENT_PHASE_DELETE_OBJECT: 68,
    TRACE_EVENT_PHASE_MEMORY_DUMP: 118,
    TRACE_EVENT_PHASE_MARK: 82,
    TRACE_EVENT_PHASE_CLOCK_SYNC: 99,
    TRACE_EVENT_PHASE_ENTER_CONTEXT: 40,
    TRACE_EVENT_PHASE_LEAVE_CONTEXT: 41,
    TRACE_EVENT_PHASE_LINK_IDS: 61
  })
  const INTERNAL_CONSTANTS = Object.assign(Object.create(null) as Record<string, number>, { EXTENSIONLESS_FORMAT_JAVASCRIPT: 0, EXTENSIONLESS_FORMAT_WASM: 1 })
  // The 16 predicates Node's `util` binding exposes: the names `util.types` has.
  const UTIL_BINDING_NAMES = [
    'isArrayBuffer', 'isAsyncFunction', 'isDataView', 'isDate', 'isExternal', 'isMap', 'isMapIterator', 'isNativeError',
    'isPromise', 'isRegExp', 'isSet', 'isSetIterator', 'isAnyArrayBuffer', 'isArrayBufferView', 'isTypedArray', 'isUint8Array'
  ]

  interface OsPart {
    constants: unknown
    hostname: () => string
    loadavg: () => number[]
    uptime: () => number
    totalmem: () => number
    homedir: () => string
    availableParallelism: () => number
    type: () => string
    version: () => string
    release: () => string
    machine: () => string
  }

  // The answer for a name that needs a module's data; undefined when no module of the bundle has handed over what it reads.
  function bindingFromParts (id: string): unknown {
    const parts = slotOf('parts') as Record<string, unknown> | undefined
    if (parts === undefined) return undefined
    if (id === 'constants') {
      return { os: (parts['os'] as OsPart | undefined)?.constants, fs: parts['constants.fs'], crypto: parts['constants.crypto'], zlib: parts['constants.zlib'], trace: TRACE_CONSTANTS, internal: INTERNAL_CONSTANTS }
    }
    if (id === 'util') {
      const types = parts['util.types'] as Record<string, unknown> | undefined
      return types === undefined ? undefined : Object.fromEntries(UTIL_BINDING_NAMES.map((member) => [member, types[member]]))
    }
    if (id === 'os') {
      const os = parts['os'] as OsPart | undefined
      if (os === undefined) return undefined
      return {
        getHostname: () => os.hostname(),
        getLoadAvg: (into: ArrayLike<number> & { [index: number]: number }) => { os.loadavg().forEach((value, at) => { into[at] = value }) },
        getUptime: () => os.uptime(),
        getTotalMem: () => os.totalmem(),
        getFreeMem: () => process.availableMemory(),
        getHomeDirectory: () => os.homedir(),
        getAvailableParallelism: () => os.availableParallelism(),
        getOSInformation: () => [os.type(), os.version(), os.release(), os.machine()],
        isBigEndian: false
      }
    }
    return undefined
  }

  const bindings = new Map<string, unknown>()
  function binding (name: unknown): unknown {
    const id = String(name)
    if (bindings.has(id)) return bindings.get(id)
    let answer: unknown
    if (id === 'config') {
      answer = {
        isDebugBuild: false,
        openSSLIsBoringSSL: false,
        hasOpenSSL: true,
        fipsMode: false,
        hasIntl: true,
        hasTracing: true,
        hasNodeOptions: true,
        hasInspector: false,
        noBrowserGlobals: false,
        bits: 64,
        getDefaultLocale: () => (globalThis as unknown as { navigator?: { language?: string } }).navigator?.language ?? 'en-US'
      }
    } else {
      // The bindings of data and plain calls, which a bundle whose code names `process.binding` holds (polyfills/process-bindings.ts).
      answer = (slotOf('bindings') as ((id: string) => unknown) | undefined)?.(id) ?? bindingFromParts(id)
    }
    if (answer === undefined) throw new Error(`No such module: ${id}`)
    bindings.set(id, answer)
    return answer
  }

  // The id is checked here; which ids Node has, and which of them need the `node:` prefix, is the lookup's.
  function getBuiltinModule (id: unknown): unknown {
    if (typeof id !== 'string') throw invalidArgType('id', 'of type string', id)
    return (slotOf('builtins') as ((id: string) => unknown) | undefined)?.(id)
  }

  // The read goes through the synchronous fs the fs polyfill sets and the parser of util.parseEnv, which the util polyfill
  // sets: with no fs loaded the file cannot be found, as an unreadable path, and with no util the file is read and the
  // missing parser is named.
  function loadEnvFile (path: unknown = undefined): void {
    const file = path ?? '.env'
    if (typeof file !== 'string' && !(file instanceof Uint8Array) && !(typeof file === 'object' && typeof (file as { href?: unknown }).href === 'string')) {
      throw invalidArgType('path', 'of type string or an instance of Buffer or URL', file)
    }
    const fs = filesOf()
    const named = typeof file === 'string' ? file : file instanceof Uint8Array ? new TextDecoder().decode(file) : (file as { pathname: string }).pathname
    if (fs?.readFileSync === undefined) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, open '${named}'`), { errno: -2, code: 'ENOENT', syscall: 'open', path: named })
    }
    let content: string
    try {
      content = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as { code?: unknown }).code === 'EISDIR') {
        throw nativeError(TypeError, 'ERR_INVALID_ARG_TYPE', `Contents of '${named}' should be a valid string.`)
      }
      throw error
    }
    const parse = slotOf('parseEnv') as ((content: string) => Record<string, string>) | undefined
    if (parse === undefined) {
      throw Object.assign(new Error(`process.loadEnvFile read '${named}' but has no parser: util.parseEnv comes with the \`util\` module, which this bundle does not hold. Import util in the app.`), { name: 'OrivonShimError', api: 'process.loadEnvFile', reason: 'unimplemented', code: 'ERR_ORIVON_PROCESS_NO_PARSER' })
    }
    for (const [key, value] of Object.entries(parse(content))) {
      if (!Object.prototype.hasOwnProperty.call(process.env, key)) process.env[key] = value
    }
  }

  // Node's `execve` up to the system call: its warning and its argument checks, then the error Node gives on a platform
  // that cannot replace a process.
  function execve (execPath: unknown, args: unknown = [], env: unknown = process.env): never {
    emitExperimentalWarning('process.execve')
    if (typeof execPath !== 'string') throw invalidArgType('execPath', 'of type string', execPath)
    if (!Array.isArray(args)) throw nativeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "args" argument must be an instance of Array. ${receivedText(args)}`)
    args.forEach((arg: unknown, index) => {
      if (typeof arg !== 'string' || arg.includes('\0')) {
        const shown = typeof arg === 'string' ? `'${arg.replaceAll('\0', '\\x00')}'` : String(arg)
        throw nativeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'args[${index}]' must be a string without null bytes. Received ${shown}`)
      }
    })
    if (env === null || typeof env !== 'object' || Array.isArray(env)) throw nativeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "env" argument must be of type object. ${receivedText(env)}`)
    for (const [key, value] of Object.entries(env)) {
      if (typeof value !== 'string' || key.includes('\0') || value.includes('\0')) {
        const entries = Object.entries(env).map(([name, item]) => `${name}: ${typeof item === 'string' ? `'${item}'` : String(item)}`)
        throw nativeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'env' must be an object with string keys and values without null bytes. Received { ${entries.join(', ')} }`)
      }
    }
    throw nativeError(TypeError, 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', 'The feature process.execve is unavailable on the current platform, which is being used to run Node.js')
  }

  // Node links no addon of its own binding: every name is refused.
  function _linkedBinding (name: unknown): never {
    throw nativeError(Error, 'ERR_INVALID_MODULE', `No such binding was linked: ${String(name)}`)
  }

  // Nothing listens for a debugger here, so nothing is signalled; the call checks only that it was given a process.
  function _debugProcess (...args: unknown[]): void {
    if (args.length < 1) throw nativeError(TypeError, 'ERR_MISSING_ARGS', 'Invalid number of arguments.')
  }

  function _debugEnd (): void {}

  const process: ShimProcess = {
    // '[object process]' in Node, which is how detect-node-style checks tell it apart.
    [Symbol.toStringTag]: 'process',
    platform: node.platform,
    // What a program reads without looking: a Linux login's variables, with the user os.userInfo() describes.
    env: {
      HOME: root, USERPROFILE: root, APPDATA: root, TMPDIR: tmpdir, TMP: tmpdir, TEMP: tmpdir,
      PATH: '/usr/local/bin:/usr/bin:/bin', USER: 'user', LOGNAME: 'user', SHELL: '/bin/sh', LANG: 'C.UTF-8', PWD: root
    },
    version: `v${node.node}`,
    argv: [],
    execArgv: [],
    execPath: '/usr/local/bin/node',
    // At random in Linux's range, so two tabs naming a temporary file by their pid choose two names.
    pid: 1000 + Math.floor(Math.random() * 4_000_000),
    ppid: 1,
    title: 'node',
    arch: node.arch,
    nextTick,
    memoryUsage,
    umask,
    execve,

    // The emitter's layout, ending the program, signals, the working directory and `ref`/`unref`.
    _events: initialEvents(),
    _eventsCount: 3,
    _maxListeners: undefined,
    get exitCode (): number | undefined { return exitCodeValue },
    set exitCode (code: unknown) {
      if (code === null || code === undefined) { exitCodeValue = undefined; return }
      let value = code
      if (typeof code === 'string' && code !== '' && !Number.isNaN(+code)) value = +code
      validateInteger(value, 'code')
      exitCodeValue = value | 0
    },
    get _exiting (): boolean { return exiting },
    set _exiting (value: boolean) { exiting = value },
    exit,
    cwd: () => currentDirectory,
    on: (event, listener) => add(event, listener, false),
    addListener: (event, listener) => add(event, listener, false),
    once: (event, listener) => add(event, listener, true),
    prependListener: (event, listener) => add(event, listener, false, true),
    prependOnceListener: (event, listener) => add(event, listener, true, true),
    off: remove,
    removeListener: remove,
    removeAllListeners: removeAll,
    emit,
    listeners: (event) => listenersOf(event, true),
    rawListeners: (event) => listenersOf(event, false),
    listenerCount: listenerCountOf,
    eventNames: () => process._eventsCount > 0 ? Reflect.ownKeys(process._events) : [],
    getMaxListeners: maxListeners,
    setMaxListeners (count) {
      if (typeof count !== 'number') throw invalidArgType('setMaxListeners', 'of type number', count)
      if (count < 0 || Number.isNaN(count)) throw outOfRange('setMaxListeners', '>= 0', count)
      process._maxListeners = count
      return process
    },
    kill,
    _kill: sendSignal,
    chdir,
    abort,
    reallyExit,
    ref,
    unref,

    // What Node says of its build, its user and its diagnostic report.
    release: { ...node.release },
    versions: { ...node.versions },
    config: frozenCopy(node.config),
    features: { ...node.features },
    moduleLoadList: [...node.moduleLoadList],
    argv0: node.argv0,
    domain: null,
    _preload_modules: [],
    allowedNodeEnvironmentFlags: buildAllowedFlags(node.allowedNodeEnvironmentFlags),
    get debugPort () { return debugPort },
    set debugPort (value: number) { setDebugPort(value) },
    get sourceMapsEnabled () { return sourceMapsEnabled() },
    setSourceMapsEnabled,
    finalization: createFinalization(),
    report: diagnosticReport,
    getuid: () => OWN_ID,
    geteuid: () => OWN_ID,
    getgid: () => OWN_ID,
    getegid: () => OWN_ID,
    getgroups: () => [OWN_ID],
    setuid: (id) => { changeId('setuid', 'User', id) },
    seteuid: (id) => { changeId('seteuid', 'User', id) },
    setgid: (id) => { changeId('setgid', 'Group', id) },
    setegid: (id) => { changeId('setegid', 'Group', id) },
    setgroups: changeGroups,
    initgroups: initializeGroups,

    // The stdio streams, warnings, the clock and uncaught errors. Assigning to a stream replaces it, as a plain property would
    // (README.md's Design notes); Node has no setter.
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

    // CPU time and memory, what is pending, the module system's lookups and Node's internals.
    cpuUsage,
    threadCpuUsage,
    resourceUsage,
    availableMemory,
    constrainedMemory,
    getActiveResourcesInfo,
    _getActiveHandles,
    _getActiveRequests,
    binding,
    getBuiltinModule,
    loadEnvFile,
    _linkedBinding,
    _debugProcess,
    _debugEnd,
    _startProfilerIdleNotifier: () => undefined,
    _stopProfilerIdleNotifier: () => undefined,
    _tickCallback: drainTicks,
    // For uncaught.ts, which runs the shim's I/O callbacks.
    [Symbol.for('orivon.process.event')]: ticksAtEvent
  }

  // Node's `setTimeout` and `setImmediate` carry the form `util.promisify` hands back under its registry symbol: an enumerable
  // getter that answers the `timers/promises` function of the same name. That module registers its functions under this slot as
  // it loads (and `util` loads it), so a realm that has neither answers `undefined` and `promisify` wraps as for any function.
  const TIMERS_PROMISES_SLOT = Symbol.for('orivon.timers.promises')
  function promisedTimer (name: 'setTimeout' | 'setImmediate'): unknown {
    const promises = ((target as unknown as Record<symbol, unknown>)[TIMERS_PROMISES_SLOT] ?? (ambient as unknown as Record<symbol, unknown>)[TIMERS_PROMISES_SLOT]) as Record<string, unknown> | undefined
    return promises?.[name]
  }
  Object.defineProperty(shimSetTimeout, Symbol.for('nodejs.util.promisify.custom'), { get: () => promisedTimer('setTimeout'), enumerable: true, configurable: false })
  Object.defineProperty(shimSetImmediate, Symbol.for('nodejs.util.promisify.custom'), { get: () => promisedTimer('setImmediate'), enumerable: true, configurable: false })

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
