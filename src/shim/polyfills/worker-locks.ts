// `worker_threads.locks`: the platform's own `navigator.locks` where the page has one (a secure context), which every tab
// and worker of the same origin shares, behind a manager that checks a `request`'s arguments as Node does (the platform's
// errors carry no `code` and other texts) and, in a thread or a forked child, holds the realm's liveness from the call
// until the platform has called back or refused, as Node's thread stays until a free lock's callback has run. Where
// there is no platform manager (an insecure context), `fallbackLockManager()` is a small
// `LockManager` for this realm: the Web Locks algorithm over a held list and a request queue, with the checks, errors
// and result shapes Node 24.11.1's own `request` and `query` give (measured). It coordinates the callers of this realm
// only, never another tab or worker. The ordering, as in Node: a request waits behind every earlier request for its
// name that conflicts with it (two shared requests never conflict), `steal` takes the name at once and rejects the
// holders with an `AbortError`, `ifAvailable` calls back with `null` instead of waiting, and an aborted `signal`
// rejects a pending request with the signal's reason.

import { invalidArgType, invalidOption } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { boundHere } from '../async-context/handle-frame.js'
import { FORK_LIVENESS_SYMBOL } from '../worker/symbols.js'

type Mode = 'exclusive' | 'shared'

interface Request {
  readonly name: string
  readonly mode: Mode
  readonly callback: (lock: Lock | null) => unknown
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
  withdraw: (() => void) | undefined
}

interface LockInfo {
  name: string
  mode: Mode
  clientId: string
}

const CONSTRUCT = Symbol('orivon.lock-manager')

class Lock {
  readonly #name: string
  readonly #mode: Mode

  constructor (name: string, mode: Mode) {
    this.#name = name
    this.#mode = mode
  }

  get name (): string { return this.#name }
  get mode (): Mode { return this.#mode }
  get [Symbol.toStringTag] (): string { return 'Lock' }
}

function notSupported (message: string): DOMException {
  return new DOMException(message, 'NotSupportedError')
}

/** A lock name as the Web IDL `DOMString` conversion reads it: a Symbol is refused, anything else is its string. */
function lockName (value: unknown): string {
  if (typeof value === 'symbol') throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'value' is invalid. Received ${String(value)}`)
  return String(value)
}

/** The options of `request`, checked in Node's order; every failure is thrown to become a rejection. */
function requestOptions (given: unknown): { mode: Mode, ifAvailable: boolean, steal: boolean, signal: AbortSignal | undefined } {
  if (given !== undefined && given !== null && typeof given !== 'object' && typeof given !== 'function') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Value cannot be converted to a dictionary')
  }
  const options = (given ?? {}) as { mode?: unknown, ifAvailable?: unknown, steal?: unknown, signal?: unknown }
  const mode = options.mode === undefined ? 'exclusive' : String(options.mode)
  if (mode !== 'exclusive' && mode !== 'shared') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `mode value '${mode}' is not a valid enum value of type LockMode.`)
  }
  const ifAvailable = Boolean(options.ifAvailable)
  const steal = Boolean(options.steal)
  const signal = options.signal
  if (signal !== undefined && ((typeof signal !== 'object' && typeof signal !== 'function') || signal === null)) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Value is not an object')
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw invalidOption('signal', 'an instance of AbortSignal', signal)
  if (ifAvailable && steal) throw notSupported('ifAvailable and steal are mutually exclusive')
  if (mode === 'shared' && steal) throw notSupported('mode: "shared" and steal are mutually exclusive')
  if (signal !== undefined && (steal || ifAvailable)) throw notSupported('signal cannot be used with steal or ifAvailable')
  return { mode, ifAvailable, steal, signal }
}

interface Checked {
  readonly lockId: string
  readonly wanted: ReturnType<typeof requestOptions>
  readonly callback: (lock: Lock | null) => unknown
}

/** What `request(name, options, callback)` checks before it queues anything, in Node's order; every failure is thrown to become a rejection. */
function checkRequest (name: unknown, options: unknown, callback: unknown): Checked {
  if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
  const wanted = requestOptions(options)
  const lockId = lockName(name)
  if (lockId.startsWith('-')) throw notSupported('Lock name may not start with hyphen')
  if (wanted.signal?.aborted === true) throw wanted.signal.reason
  return { lockId, wanted, callback: callback as Checked['callback'] }
}

class LockManager {
  readonly #clientId = `orivon-${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  readonly #held: Array<{ request: Request, lock: Lock }> = []
  readonly #queue: Request[] = []

  constructor (token?: unknown) {
    if (token !== CONSTRUCT) throw new TypeError('Illegal constructor')
  }

  get [Symbol.toStringTag] (): string { return 'LockManager' }

  /** Held first and then queued, in the order they were taken or asked for. */
  async query (): Promise<{ held: LockInfo[], pending: LockInfo[] }> {
    const info = ({ name, mode }: { name: string, mode: Mode }): LockInfo => ({ name, mode, clientId: this.#clientId })
    return { held: this.#held.map(({ request }) => info(request)), pending: this.#queue.map(info) }
  }

  async request (name: unknown, options: unknown, callback: unknown = undefined): Promise<unknown> {
    // `request(name, callback)` and `request(name, options, callback)`.
    if (callback === undefined) { callback = options; options = undefined }
    const { lockId, wanted, callback: run } = checkRequest(name, options, boundHere(callback))
    const { signal } = wanted

    return new Promise((resolve, reject) => {
      const request: Request = { name: lockId, mode: wanted.mode, callback: run, resolve, reject, withdraw: undefined }
      const stolen: Request[] = []
      if (wanted.steal) {
        for (const held of this.#held.filter(({ request: other }) => other.name === lockId)) {
          this.#held.splice(this.#held.indexOf(held), 1)
          stolen.push(held.request)
        }
        this.#queue.unshift(request)
      } else if (wanted.ifAvailable && !this.#grantable(request, this.#queue.length)) {
        queueMicrotask(() => { void this.#run(request, null) })
        return
      } else {
        this.#queue.push(request)
      }
      if (signal !== undefined) {
        const abort = (): void => {
          const at = this.#queue.indexOf(request)
          if (at === -1) return
          this.#queue.splice(at, 1)
          reject(signal.reason)
          this.#grant()
        }
        signal.addEventListener('abort', abort, { once: true })
        request.withdraw = () => { signal.removeEventListener('abort', abort) }
      }
      this.#grant()
      // The thief's callback starts before the holders hear they lost the lock, as in Node.
      for (const holder of stolen) queueMicrotask(() => { holder.reject(new DOMException('The operation was aborted', 'AbortError')) })
    })
  }

  /** Whether nothing held, and nothing queued before position `before`, conflicts with `request`. */
  #grantable (request: Request, before: number): boolean {
    const conflicts = (other: { name: string, mode: Mode }): boolean => other.name === request.name && (request.mode === 'exclusive' || other.mode === 'exclusive')
    return !this.#held.some(({ request: held }) => conflicts(held)) && !this.#queue.slice(0, before).some(conflicts)
  }

  /** Starts every queued request that can run now, in order. */
  #grant (): void {
    for (let at = 0; at < this.#queue.length;) {
      const request = this.#queue[at] as Request
      if (!this.#grantable(request, at)) { at++; continue }
      this.#queue.splice(at, 1)
      request.withdraw?.()
      const lock = new Lock(request.name, request.mode)
      this.#held.push({ request, lock })
      queueMicrotask(() => { void this.#run(request, lock) })
    }
  }

  /** Calls the callback and keeps the lock until what it returned has settled; a lock stolen meanwhile has nothing left to release. */
  async #run (request: Request, lock: Lock | null): Promise<void> {
    const { callback } = request
    try {
      const value = await callback(lock)
      request.resolve(value)
    } catch (error) {
      request.reject(error)
    } finally {
      const at = this.#held.findIndex((held) => held.request === request)
      if (at !== -1) this.#held.splice(at, 1)
      this.#grant()
    }
  }
}

/** What `navigator.locks` is to the code below: the two members of the platform's `LockManager` this module calls. */
interface PlatformLocks {
  request (name: string, options: object, callback: (lock: unknown) => unknown): Promise<unknown>
  query (): Promise<unknown>
}

/** What a realm that can end on its own publishes to count what keeps it running (`worker/liveness.ts`). */
interface Holding {
  ref (): void
  unref (): void
}

/**
 * The platform's manager as `worker_threads.locks`: `request` checks its arguments as Node's does before the platform
 * sees them, and the realm's liveness is held from the call until the platform has called back or refused, so a thread
 * whose only work is a request for a free lock is still there when the callback runs. A request that waits for a lock
 * another holder keeps holds the thread too, where Node's thread ends.
 */
class PlatformLockManager {
  readonly #platform: PlatformLocks

  constructor (platform: PlatformLocks, token?: unknown) {
    if (token !== CONSTRUCT) throw new TypeError('Illegal constructor')
    this.#platform = platform
  }

  get [Symbol.toStringTag] (): string { return 'LockManager' }

  async query (): Promise<unknown> {
    return await this.#platform.query()
  }

  async request (name: unknown, options: unknown, callback: unknown = undefined): Promise<unknown> {
    if (callback === undefined) { callback = options; options = undefined }
    const { lockId, wanted, callback: run } = checkRequest(name, options, boundHere(callback))
    const liveness = (globalThis as unknown as Record<symbol, Holding | undefined>)[FORK_LIVENESS_SYMBOL]
    liveness?.ref()
    let holding = true
    const release = (): void => {
      if (!holding) return
      holding = false
      liveness?.unref()
    }
    const asked = { mode: wanted.mode, ...(wanted.ifAvailable ? { ifAvailable: true } : {}), ...(wanted.steal ? { steal: true } : {}), ...(wanted.signal === undefined ? {} : { signal: wanted.signal }) }
    try {
      // What the callback starts holds the realm itself by the time it returns, so the reference this call took can go.
      return await this.#platform.request(lockId, asked, (lock) => { try { return run(lock as Lock | null) } finally { release() } })
    } finally {
      release()
    }
  }
}

// Kept under Node's name: a bundle renames a class whose name another module of the bundle already holds.
Object.defineProperty(PlatformLockManager, 'name', { value: 'LockManager', configurable: true })

/** The platform's manager as `worker_threads.locks` (see `PlatformLockManager`). */
export function platformLockManager (platform: PlatformLocks): PlatformLockManager {
  return new PlatformLockManager(platform, CONSTRUCT)
}

/** A manager of its own, with no lock held: what a realm without `navigator.locks` is given once (`lockManager`). */
export function fallbackLockManager (): LockManager {
  return new LockManager(CONSTRUCT)
}

/** The one manager of this realm, shared by every bundle's copy of this module. */
const FALLBACK = Symbol.for('orivon.worker_threads.locks')

/** The managers made over each platform manager of this realm, shared by every bundle's copy of this module. */
const WRAPPERS = Symbol.for('orivon.worker_threads.platform-locks')

/** The realm's own manager over `navigator.locks` where the platform has it (a browser with no Web Locks answers `undefined`, and a DOM stand-in such as happy-dom's `null`), else a manager of the realm's own. */
export function lockManager (): LockManager | PlatformLockManager {
  const platform = (globalThis.navigator as unknown as { locks?: PlatformLocks } | undefined)?.locks
  const holder = globalThis as unknown as Record<symbol, WeakMap<object, PlatformLockManager> | LockManager | undefined>
  if (platform !== undefined && platform !== null) {
    const made = (holder[WRAPPERS] ??= new WeakMap<object, PlatformLockManager>()) as WeakMap<object, PlatformLockManager>
    let wrapper = made.get(platform)
    if (wrapper === undefined) { wrapper = platformLockManager(platform); made.set(platform, wrapper) }
    return wrapper
  }
  return (holder[FALLBACK] ??= fallbackLockManager()) as LockManager
}
