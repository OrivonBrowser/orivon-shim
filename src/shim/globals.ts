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
  NativeTimers, ProcessListener, ShimProcess, ShimStdio, TimeoutHandle, TimeoutState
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
    if (origin !== 'warning' && emit('uncaughtException', error, 'uncaughtException')) return
    if (origin === 'warning' && emit('warning', error)) return
    if (options.reportError !== undefined) { options.reportError(error, origin); return }
    if (origin === 'warning') { console.warn(error); return }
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

  function exit (code?: number): never {
    if (code !== undefined) process.exitCode = code
    emit('exit', process.exitCode ?? 0)
    const error = new Error(`process.exit(${String(process.exitCode ?? 0)}) was called, but an app tab cannot end its own process.`)
    throw Object.assign(error, { name: 'OrivonShimError', api: 'process.exit', reason: 'not-applicable', code: 'ERR_ORIVON_PROCESS_EXIT' })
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
    exitCode: undefined,
    stdout: stdio(1, (text) => { console.log(text) }),
    stderr: stdio(2, (text) => { console.error(text) }),
    nextTick,
    emitWarning,
    cwd: () => root,
    hrtime,
    uptime: () => performance.now() / 1000,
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
