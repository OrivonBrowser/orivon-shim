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

import type {
  EmitWarningOptions, GlobalsErrorOrigin, GlobalsTarget, ImmediateHandle, ImmediateState, InstallGlobalsOptions,
  NativeTimers, ProcessEventName, ProcessHost, ProcessListener, ProcessListeners, ShimProcess, ShimStdio, TimeoutHandle, TimeoutState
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
    if (origin !== 'warning' && emit('uncaughtException', error, 'uncaughtException')) return
    // Node's own 'warning' listener is always registered; only one the app added counts as handling it here.
    if (origin === 'warning' && listenerCountOf('warning') > 1 && emit('warning', error)) return
    if (options.reportError !== undefined) { options.reportError(error, origin); return }
    if (origin === 'warning') { console.warn(error); return }
    if (typeof target.reportError === 'function') target.reportError(error)
    else setTimeout(() => { throw error })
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

  // Both of Node's forms: emitWarning(warning[, type[, code]]) and
  // emitWarning(warning[, { type, code, detail }]). An Error is emitted as
  // is; a string is wrapped and named, 'Warning' by default.
  function emitWarning (warning: string | Error, typeOrOptions?: string | EmitWarningOptions, code?: string): void {
    if (warning instanceof Error) { report(warning, 'warning'); return }
    const opts: EmitWarningOptions = typeof typeOrOptions === 'string' ? { type: typeOrOptions, code } : typeOrOptions ?? {}
    const error: Error & { code?: string, detail?: string } = new Error(warning)
    error.name = opts.type ?? 'Warning'
    if (opts.code !== undefined) error.code = opts.code
    if (opts.detail !== undefined) error.detail = opts.detail
    report(error, 'warning')
  }

  // Monotonic, from the page's own clock origin.
  function hrtime (previous?: readonly [number, number]): [number, number] {
    const now = performance.now()
    let seconds = Math.floor(now / 1000)
    let nanos = Math.floor((now % 1000) * 1e6)
    if (previous !== undefined) {
      seconds -= previous[0]
      nanos -= previous[1]
      if (nanos < 0) { seconds -= 1; nanos += 1e9 }
    }
    return [seconds, nanos]
  }
  hrtime.bigint = (): bigint => BigInt(Math.floor(performance.now() * 1e6))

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

  // Minimal stdout/stderr: each write is one line on the page console.
  function stdio (fd: number, print: (text: string) => void): ShimStdio {
    return {
      fd,
      isTTY: false,
      write (chunk, encodingOrCallback, callback) {
        print(String(chunk).replace(/\n$/, ''))
        const done = typeof encodingOrCallback === 'function' ? encodingOrCallback as () => void : callback
        if (done !== undefined) nextTick(done)
        return true
      }
    }
  }

  // process-a begin

  // Node's `Received ...` sentence of ERR_INVALID_ARG_TYPE, as arg-errors.ts words it: this function may not import it.
  function describeReceived (value: unknown): string {
    if (value === undefined || value === null) return `Received ${String(value)}`
    if (typeof value === 'function' && value.name !== '') return `Received function ${value.name}`
    if (typeof value === 'object') {
      const name = (value as { constructor?: { name?: unknown } }).constructor?.name
      return typeof name === 'string' && name !== '' ? `Received an instance of ${name}` : 'Received [Object: null prototype]'
    }
    let shown: string
    if (typeof value === 'string') {
      const quote = !value.includes("'") ? "'" : !value.includes('"') ? '"' : !value.includes('`') && !value.includes('${') ? '`' : "'"
      shown = `${quote}${value.replace(/\n/g, '\\n')}${quote}`
    } else if (typeof value === 'bigint') shown = `${value}n`
    else if (typeof value === 'number') shown = Object.is(value, -0) ? '-0' : String(value)
    else if (typeof value === 'function') shown = '[Function (anonymous)]'
    else shown = String(value)
    return `Received type ${typeof value} (${shown.length > 28 ? `${shown.slice(0, 25)}...` : shown})`
  }

  function invalidTypeArg (name: string, expected: string, value: unknown): TypeError & { code: string } {
    return nodeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type ${expected}. ${describeReceived(value)}`)
  }

  // Node writes a number past 2**32 with an underscore every three digits, the way ERR_OUT_OF_RANGE words it.
  function separated (digits: string): string {
    let result = ''
    let at = digits.length
    const start = digits[0] === '-' ? 1 : 0
    for (; at >= start + 4; at -= 3) result = `_${digits.slice(at - 3, at)}${result}`
    return `${digits.slice(0, at)}${result}`
  }

  function rangeErrorArg (name: string, range: string, value: unknown): RangeError & { code: string } {
    const received = typeof value === 'number' && Number.isInteger(value) && Math.abs(value) > 2 ** 32 ? separated(String(value)) : String(value)
    return nodeError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${range}. Received ${received}`)
  }

  // Node's validateInteger: a number, whole, within the safe integers.
  function validateInteger (value: unknown, name: string): asserts value is number {
    if (typeof value !== 'number') throw invalidTypeArg(name, 'number', value)
    if (!Number.isInteger(value)) throw rangeErrorArg(name, 'an integer', value)
    if (value < Number.MIN_SAFE_INTEGER || value > Number.MAX_SAFE_INTEGER) throw rangeErrorArg(name, `>= ${Number.MIN_SAFE_INTEGER} && <= ${Number.MAX_SAFE_INTEGER}`, value)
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
    if (typeof listener !== 'function') throw invalidTypeArg('listener', 'function', listener)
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

  function maxListeners (): number {
    return process._maxListeners === undefined ? 10 : process._maxListeners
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
      return process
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
    return process
  }

  function remove (event: ProcessEventName, listener: ProcessListener): ShimProcess {
    checkListener(listener)
    const events = process._events
    const list = events[event]
    if (list === undefined) return process
    const wrapped = (entry: ProcessListener): ProcessListener | undefined => entry === listener || (entry as { listener?: ProcessListener }).listener === listener ? entry : undefined
    if (typeof list === 'function') {
      if (wrapped(list) === undefined) return process
      process._eventsCount -= 1
      if (process._eventsCount === 0) process._events = Object.create(null) as ProcessListeners
      else {
        delete events[event]
        if (events.removeListener !== undefined) emit('removeListener', event, (list as { listener?: ProcessListener }).listener ?? listener)
      }
      return process
    }
    let position = -1
    for (let at = list.length - 1; at >= 0; at--) {
      if (wrapped(list[at] as ProcessListener) !== undefined) { position = at; break }
    }
    if (position < 0) return process
    list.splice(position, 1)
    if (list.length === 1) events[event] = list[0]
    if (events.removeListener !== undefined) emit('removeListener', event, listener)
    return process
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
      return process
    }
    if (all) {
      for (const key of Reflect.ownKeys(events)) {
        if (key !== 'removeListener') removeAll(key)
      }
      removeAll('removeListener')
      process._events = Object.create(null) as ProcessListeners
      process._eventsCount = 0
      return process
    }
    const listeners = events[event as ProcessEventName]
    if (typeof listeners === 'function') process.removeListener(event as ProcessEventName, listeners)
    else if (listeners !== undefined) {
      for (let at = listeners.length - 1; at >= 0; at--) process.removeListener(event as ProcessEventName, listeners[at] as ProcessListener)
    }
    return process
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

  // The 'warning' listener Node registers: the line Node prints for a warning, on `process.stderr`. A warning is
  // emitted as 'warning', so this runs for every one; emitWarning needs nothing more than to emit it.
  let warningHintShown = false
  function onWarning (warning: unknown): void {
    if (!(warning instanceof Error)) return
    const flags = process as unknown as { noDeprecation?: boolean, traceDeprecation?: boolean, traceProcessWarnings?: boolean }
    const deprecation = warning.name === 'DeprecationWarning'
    if (deprecation && flags.noDeprecation === true) return
    const trace = flags.traceProcessWarnings === true || (deprecation && flags.traceDeprecation === true)
    const coded = warning as Error & { code?: unknown, detail?: unknown }
    let message = `(${process.release.name}:${process.pid}) `
    if (typeof coded.code === 'string' && coded.code !== '') message += `[${coded.code}] `
    message += trace && warning.stack !== undefined ? warning.stack : typeof warning.toString === 'function' ? warning.toString() : Error.prototype.toString.call(warning)
    if (typeof coded.detail === 'string') message += `\n${coded.detail}`
    if (!trace && !warningHintShown) {
      message += `\n(Use \`node ${deprecation ? '--trace-deprecation' : '--trace-warnings'} ...\` to show where the warning was created)`
      warningHintShown = true
    }
    process.stderr.write(`${message}\n`)
  }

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
  interface PidSlot { signalChild: (pid: number, signal: string | 0) => boolean | undefined }

  function toInt32 (value: unknown): number {
    return Number(value) | 0
  }

  // Node's `_kill`: a negative errno, or 0. The page's own pid is 1 (a process group, pid 0, is the page too). The system
  // looks the process up before it looks at the signal, so a pid nothing has is ESRCH whatever the signal is, and a signal
  // outside 0..64 is EINVAL only for a process that exists.
  function sendSignal (pid: unknown, signal: unknown): number {
    const target = toInt32(pid)
    const number = toInt32(signal)
    const invalid = number < 0 || number > 64
    const name = number === 0 ? 0 : SIGNAL_NAMES[number] ?? `SIG${number}`
    if (target === 1 || target === 0) {
      if (invalid) return -22
      if (name === 0) return 0
      if (name !== 'SIGKILL' && name !== 'SIGSTOP' && listenerCountOf(name) > 0) {
        shimSetImmediate(() => { emit(name, name, number) })
        return 0
      }
      if (!SIGNALS_THAT_PASS.has(name)) terminate('process.kill', `a signal that ends the process (${name})`, null, name)
      return 0
    }
    if (target < 0) return -3
    const children = (globalThis as unknown as Record<symbol, PidSlot | undefined>)[Symbol.for('orivon.process.pids')]
    if (children?.signalChild(target, 0) !== true) return -3
    if (invalid) return -22
    return name === 0 || children.signalChild(target, name) === true ? 0 : -3
  }

  function kill (pid: unknown, signal?: unknown): true {
    if ((pid as number) != ((pid as number) | 0)) throw invalidTypeArg('pid', 'number', pid)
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
    if (typeof directory !== 'string') throw invalidTypeArg('directory', 'string', directory)
    if (directory === '') throw chdirError('ENOENT', directory)
    const resolved = resolveDirectory(currentDirectory, directory)
    if (resolved !== root && !resolved.startsWith(`${root}/`)) {
      throw Object.assign(new Error(`EACCES: permission denied (outside this app's files, which live under ${root}), chdir '${directory}'`), { errno: -13, code: 'EACCES', syscall: 'chdir', path: directory })
    }
    const fs = (globalThis as unknown as Record<symbol, { statSync: (path: string, options: { throwIfNoEntry: false }) => { isDirectory: () => boolean } | undefined } | undefined>)[Symbol.for('orivon.process.fs')]
    if (fs !== undefined) {
      let found: { isDirectory: () => boolean } | undefined
      try {
        found = fs.statSync(resolved, { throwIfNoEntry: false })
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        if (code === 'ENOENT' || code === 'ENOTDIR') throw chdirError(code, directory)
        // A realm with no synchronous fs cannot ask: the directory is taken as given.
        if (code !== 'ERR_ORIVON_FS_SYNC_UNSUPPORTED') throw error
        currentDirectory = resolved
        return
      }
      if (found === undefined) throw chdirError('ENOENT', directory)
      if (!found.isDirectory()) throw chdirError('ENOTDIR', directory)
    }
    currentDirectory = resolved
  }

  // process-a end

  // process-b begin
  // process-b end

  // process-c begin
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
    stdout: stdio(1, (text) => { console.log(text) }),
    stderr: stdio(2, (text) => { console.error(text) }),
    nextTick,
    emitWarning,
    hrtime,
    uptime: () => performance.now() / 1000,
    memoryUsage,
    umask,

    // process-a begin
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
      if (typeof count !== 'number') throw invalidTypeArg('setMaxListeners', 'number', count)
      if (count < 0 || Number.isNaN(count)) throw rangeErrorArg('setMaxListeners', '>= 0', count)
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
    // process-a end

    // process-b begin
    // process-b end

    // process-c begin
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
