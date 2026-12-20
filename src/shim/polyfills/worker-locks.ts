// `worker_threads.locks`: the platform's own `navigator.locks` where the page has one (a secure context), which every tab
// and worker of the same origin shares. Where there is none (an insecure context), `fallbackLockManager()` is a small
// `LockManager` for this realm: the Web Locks algorithm over a held list and a request queue, with the checks, errors
// and result shapes Node 24.11.1's own `request` and `query` give (measured). It coordinates the callers of this realm
// only, never another tab or worker. The ordering, as in Node: a request waits behind every earlier request for its
// name that conflicts with it (two shared requests never conflict), `steal` takes the name at once and rejects the
// holders with an `AbortError`, `ifAvailable` calls back with `null` instead of waiting, and an aborted `signal`
// rejects a pending request with the signal's reason.

import { invalidArgType, invalidOption } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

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
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw invalidOption('signal', 'an instance of AbortSignal', signal)
  if (ifAvailable && steal) throw notSupported('ifAvailable and steal are mutually exclusive')
  if (mode === 'shared' && steal) throw notSupported('mode: "shared" and steal are mutually exclusive')
  if (signal !== undefined && (steal || ifAvailable)) throw notSupported('signal cannot be used with steal or ifAvailable')
  return { mode, ifAvailable, steal, signal }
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
    if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
    const wanted = requestOptions(options)
    const lockId = lockName(name)
    if (lockId.startsWith('-')) throw notSupported('Lock name may not start with hyphen')
    const { signal } = wanted
    if (signal?.aborted) throw signal.reason

    return new Promise((resolve, reject) => {
      const request: Request = { name: lockId, mode: wanted.mode, callback: callback as Request['callback'], resolve, reject, withdraw: undefined }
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

/** A manager of its own, with no lock held: what a realm without `navigator.locks` is given once (`lockManager`). */
export function fallbackLockManager (): LockManager {
  return new LockManager(CONSTRUCT)
}

/** The one manager of this realm, shared by every bundle's copy of this module. */
const FALLBACK = Symbol.for('orivon.worker_threads.locks')

/** `navigator.locks` where the platform has it, else the realm's own manager. */
export function lockManager (): LockManager {
  const platform = (globalThis.navigator as unknown as { locks?: unknown } | undefined)?.locks
  if (platform !== undefined) return platform as LockManager
  const holder = globalThis as unknown as Record<symbol, LockManager | undefined>
  return holder[FALLBACK] ??= fallbackLockManager()
}
