// What keeps a forked child alive, as Node's event loop decides it: a Node
// child ends on its own once nothing is pending, with no timer, request or
// handle left and its IPC channel closed. Each source takes a reference while
// it is pending; when the count reaches zero, `onIdle` runs two turns later if
// nothing took a new one meanwhile.

import { isForChild } from './child-over.js'
import { keepTimers } from './own-timers.js'

export class Liveness {
  /** The child is over and its realm stays (child-over.ts): no timer of its code fires, and no orivon.* call of it is made. */
  over = false
  #refs = 0
  #taken = 0
  #checking = false
  readonly #onIdle: () => void
  readonly #later: (run: () => void) => void

  constructor (onIdle: () => void, later: (run: () => void) => void) {
    this.#onIdle = onIdle
    this.#later = later
  }

  ref (): void { this.#refs++; this.#taken++ }

  /** ClientActivity's (orivon-client.ts): what a program the child left asks is made all the same. */
  refuses (sync = false): Promise<never> | undefined {
    if (!this.over || isForChild()) return undefined
    if (sync) throw new Error('the child that asks is over')
    return new Promise(() => {})
  }

  /** How many references were ever taken: what tells whether anything was waited for between two moments. */
  get taken (): number { return this.#taken }

  unref (): void {
    this.#refs = Math.max(0, this.#refs - 1)
    this.#check()
  }

  get idle (): boolean { return this.#refs === 0 }

  // Two turns: Chromium reports a rejection nothing handled between one timer and the next, and a child that ended
  // after one would exit 0 where Node exits 1.
  #check (): void {
    if (this.#refs !== 0 || this.#checking) return
    this.#checking = true
    this.#later(() => {
      this.#later(() => {
        this.#checking = false
        if (this.#refs === 0) this.#onIdle()
      })
    })
  }
}

interface TimerScope {
  setTimeout?: (handler: () => void, ms?: number, ...args: unknown[]) => unknown
  clearTimeout?: (id: unknown) => void
  setInterval?: (handler: () => void, ms?: number, ...args: unknown[]) => unknown
  clearInterval?: (id: unknown) => void
  fetch?: (...args: never[]) => Promise<unknown>
  setImmediate?: (handler: () => void, ...args: unknown[]) => unknown
  clearImmediate?: (id: unknown) => void
  crypto?: { subtle?: object }
  WebAssembly?: object
  Blob?: { prototype: object }
  Response?: { prototype: object }
  Request?: { prototype: object }
}

/** What Node's loop waits for and the platform answers with a bare promise: WebCrypto, compiling WebAssembly, and reading a body or a blob. */
const SUBTLE = ['encrypt', 'decrypt', 'sign', 'verify', 'digest', 'generateKey', 'deriveKey', 'deriveBits', 'importKey', 'exportKey', 'wrapKey', 'unwrapKey']
const READS = ['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text']

const COMPILES = ['compile', 'compileStreaming', 'instantiate', 'instantiateStreaming']

/**
 * Holds the child while a read of `stream`, a body `fetch` answered, is pending, as the socket under it does in Node; a
 * body nobody reads holds nothing. What `tee` and `pipeThrough` make of it holds the same way.
 */
function holdStream (stream: unknown, liveness: Liveness): void {
  if (stream === null || typeof stream !== 'object') return
  const body = stream as ReadableStream & { values?: (options?: unknown) => AsyncIterableIterator<unknown> }
  if (typeof body.getReader !== 'function') return
  const getReader = body.getReader.bind(body) as (...args: unknown[]) => object
  const tee = body.tee.bind(body)
  const pipeThrough = body.pipeThrough.bind(body) as (...args: unknown[]) => unknown
  const iterate = (body.values ?? body[Symbol.asyncIterator as keyof typeof body]) as ((options?: unknown) => object) | undefined
  const values = (options?: unknown): object => {
    const iterator = Reflect.apply(iterate!, body, [options]) as object
    holdWhilePending(iterator, ['next', 'return'], liveness)
    return iterator
  }
  Object.assign(body, {
    getReader: (...args: unknown[]) => {
      const reader = getReader(...args)
      holdWhilePending(reader, ['read'], liveness)
      return reader
    },
    tee: () => {
      const branches = tee()
      for (const branch of branches) holdStream(branch, liveness)
      return branches
    },
    pipeThrough: (...args: unknown[]) => {
      const out = pipeThrough(...args)
      holdStream(out, liveness)
      return out
    }
  }, iterate === undefined ? {} : { values, [Symbol.asyncIterator]: values })
  holdWhilePending(body, ['pipeTo'], liveness)
}

/** `holdStream` on the body of what `fetch` answered, and on the two streams a `clone()` of it leaves. */
function holdBody<T> (response: T, liveness: Liveness): T {
  const answer = response as { body?: unknown, clone?: () => object } | null | undefined
  if (answer === null || typeof answer !== 'object') return response
  holdStream(answer.body, liveness)
  const clone = answer.clone?.bind(answer)
  if (clone !== undefined) {
    Object.assign(answer, {
      clone: () => {
        const copy = clone()
        // Cloning tees the body: the response's own is a new stream from here on.
        holdStream(answer.body, liveness)
        return holdBody(copy, liveness)
      }
    })
  }
  return response
}

/** Each of `names` on `target` holds the child while its promise is pending. */
function holdWhilePending (target: object | undefined, names: readonly string[], liveness: Liveness): void {
  const members = target as Record<string, unknown> | undefined
  for (const name of names) {
    const raw = members?.[name]
    if (members === undefined || typeof raw !== 'function') continue
    const held = function (this: unknown, ...args: unknown[]): unknown {
      const result = Reflect.apply(raw, this, args) as Promise<unknown>
      liveness.ref()
      const release = (): void => { liveness.unref() }
      // The caller's own promise: what rejects with nothing handling it is still reported.
      return result.then((value) => { release(); return value }, (error: unknown) => { release(); throw error })
    }
    // orivon:locked-global -- a method of the Worker's own SubtleCrypto, WebAssembly, body prototype or body stream, put back as writable and configurable as it was
    Object.defineProperty(members, name, { value: held, configurable: true, writable: true })
  }
}

/**
 * A timer, interval or immediate as Node returns it: `ref`, `unref`, `hasRef`, `refresh` (timers) and
 * `close`, and a number when asked for one. It counts towards the child's liveness while it is pending and
 * ref'd. Libraries call `timer.unref()` on a keep-alive and `timer.refresh()` on a ping, so a bare id
 * would throw in them.
 */
class Tracked {
  readonly #liveness: Liveness
  readonly #arm: () => unknown
  readonly #disarm: (raw: unknown) => void
  readonly #repeats: boolean
  readonly #registry: Map<number, Tracked>
  readonly #onFire: () => void
  readonly id: number
  #raw: unknown
  #pending = false
  #refed = true

  constructor (id: number, liveness: Liveness, repeats: boolean, arm: (fire: () => void) => unknown, disarm: (raw: unknown) => void, registry: Map<number, Tracked>, onFire: () => void) {
    this.id = id
    this.#liveness = liveness
    this.#repeats = repeats
    this.#registry = registry
    this.#onFire = onFire
    this.#disarm = disarm
    this.#arm = () => arm(() => { this.#fired() })
    this.#start()
  }

  #fired (): void {
    if (this.#liveness.over) { this.close(); return }
    if (!this.#repeats) this.#settle()
    this.#onFire()
  }

  #start (): void {
    this.#raw = this.#arm()
    this.#registry.set(this.id, this)
    if (this.#pending) return
    this.#pending = true
    if (this.#refed) this.#liveness.ref()
  }

  #settle (): void {
    if (!this.#pending) return
    this.#pending = false
    this.#registry.delete(this.id)
    if (this.#refed) this.#liveness.unref()
  }

  ref (): this {
    if (!this.#refed) {
      this.#refed = true
      if (this.#pending) this.#liveness.ref()
    }
    return this
  }

  unref (): this {
    if (this.#refed) {
      this.#refed = false
      if (this.#pending) this.#liveness.unref()
    }
    return this
  }

  hasRef (): boolean { return this.#refed }

  refresh (): this {
    if (this.#pending) this.#disarm(this.#raw)
    this.#start()
    return this
  }

  close (): this {
    if (this.#pending) this.#disarm(this.#raw)
    this.#settle()
    return this
  }

  [Symbol.toPrimitive] (): number { return this.id }
}

/**
 * Makes the scope's timers, fetch, WebCrypto, WebAssembly compiles and body reads take a reference while pending. Returns
 * the unwrapped setTimeout, for scheduling that must not keep the child alive.
 */
export function trackScope (scope: TimerScope, liveness: Liveness): (run: () => void) => void {
  const setTimeoutRaw = scope.setTimeout?.bind(scope)
  const clearTimeoutRaw = scope.clearTimeout?.bind(scope)
  const setIntervalRaw = scope.setInterval?.bind(scope)
  const clearIntervalRaw = scope.clearInterval?.bind(scope)
  const fetchRaw = scope.fetch?.bind(scope)
  const setImmediateRaw = scope.setImmediate
  const clearImmediateRaw = scope.clearImmediate
  // What `clearTimeout(Number(timer))` finds: every pending timer by the number it reports.
  const byId = new Map<number, Tracked>()
  let nextId = 1
  const make = (repeats: boolean, arm: (fire: () => void) => unknown, disarm: (raw: unknown) => void, handler: (...args: never[]) => void, args: unknown[]): Tracked => {
    return new Tracked(nextId++, liveness, repeats, arm, disarm, byId, () => { handler(...(args as [])) })
  }
  const find = (id: unknown): Tracked | undefined => id instanceof Tracked ? id : typeof id === 'number' || typeof id === 'string' ? byId.get(Number(id)) : undefined

  if (setTimeoutRaw !== undefined && clearTimeoutRaw !== undefined) {
    keepTimers(scope, setTimeoutRaw)
    scope.setTimeout = (handler, ms, ...args) => make(false, (fire) => setTimeoutRaw(fire, ms), clearTimeoutRaw, handler, args)
    scope.clearTimeout = (id) => { find(id)?.close() }
  }
  if (setIntervalRaw !== undefined && clearIntervalRaw !== undefined) {
    scope.setInterval = (handler, ms, ...args) => make(true, (fire) => setIntervalRaw(fire, ms), clearIntervalRaw, handler, args)
    scope.clearInterval = (id) => { find(id)?.close() }
  }
  if (setImmediateRaw !== undefined && clearImmediateRaw !== undefined) {
    scope.setImmediate = (handler, ...args) => make(false, (fire) => setImmediateRaw(fire), clearImmediateRaw, handler, args)
    scope.clearImmediate = (id) => { find(id)?.close() }
  }
  if (fetchRaw !== undefined) {
    scope.fetch = async (...args: never[]) => {
      liveness.ref()
      try {
        return holdBody(await fetchRaw(...args), liveness)
      } finally {
        liveness.unref()
      }
    }
  }
  holdWhilePending(scope.crypto?.subtle, SUBTLE, liveness)
  holdWhilePending(scope.WebAssembly, COMPILES, liveness)
  for (const type of [scope.Blob, scope.Response, scope.Request]) holdWhilePending(type?.prototype, READS, liveness)
  return (run) => { (setTimeoutRaw ?? ((next: () => void) => { queueMicrotask(next) }))(run, 0) }
}
