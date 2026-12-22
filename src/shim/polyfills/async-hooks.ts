// `async_hooks` module target (module-map.ts): `createHook` over a registry of enabled hooks, `AsyncResource` and
// `AsyncLocalStorage` over one table of "current stores", and the ids of the code that is running.
//
// A page has no per-continuation context. A store set by `run()` is carried into a callback bound with
// `AsyncResource.bind` and, once something has enabled a hook or used an `AsyncLocalStorage`, into the callbacks of
// `setTimeout`, `setInterval`, `setImmediate`, `process.nextTick` and `queueMicrotask` (async-hooks-timers.ts); a
// continuation after an `await` or a `.then` sees none, and neither does a callback of an event, a fetch or a
// worker message. A native promise and every I/O resource are never reported to a hook either. README.md's Design
// notes say more. Derived from Node 24.11.1's lib/async_hooks.js and its AsyncContextFrame-based
// AsyncLocalStorage (MIT, Node.js contributors).

import { invalidArgType } from '../arg-errors.js'
import { nodeModule } from './module-proxy.js'
import { currentFrame, createHook, setStores } from './async-hooks-registry.js'
import { releaseStorage, retainStorage } from './async-hooks-timers.js'
import { AsyncResource } from './async-resource.js'
import { pinNames } from '../pin-names.js'

export type { AsyncHook } from './async-hooks-registry.js'
export { AsyncResource, createHook }

/** `process.binding('async_wrap').Providers` of Node 24.11.1: the names of the resources Node reports, as data (null prototype, frozen). */
export const asyncWrapProviders = Object.freeze({
  __proto__: null,
  NONE: 0, DIRHANDLE: 1, DNSCHANNEL: 2, ELDHISTOGRAM: 3, FILEHANDLE: 4, FILEHANDLECLOSEREQ: 5, BLOBREADER: 6, FSEVENTWRAP: 7,
  FSREQCALLBACK: 8, FSREQPROMISE: 9, GETADDRINFOREQWRAP: 10, GETNAMEINFOREQWRAP: 11, HEAPSNAPSHOT: 12, HTTP2SESSION: 13,
  HTTP2STREAM: 14, HTTP2PING: 15, HTTP2SETTINGS: 16, HTTPINCOMINGMESSAGE: 17, HTTPCLIENTREQUEST: 18, LOCKS: 19, JSSTREAM: 20,
  JSUDPWRAP: 21, MESSAGEPORT: 22, PIPECONNECTWRAP: 23, PIPESERVERWRAP: 24, PIPEWRAP: 25, PROCESSWRAP: 26, PROMISE: 27,
  QUERYWRAP: 28, QUIC_ENDPOINT: 29, QUIC_LOGSTREAM: 30, QUIC_PACKET: 31, QUIC_SESSION: 32, QUIC_STREAM: 33, QUIC_UDP: 34,
  SHUTDOWNWRAP: 35, SIGNALWRAP: 36, STATWATCHER: 37, STREAMPIPE: 38, TCPCONNECTWRAP: 39, TCPSERVERWRAP: 40, TCPWRAP: 41,
  TTYWRAP: 42, UDPSENDWRAP: 43, UDPWRAP: 44, SIGINTWATCHDOG: 45, WORKER: 46, WORKERCPUPROFILE: 47, WORKERCPUUSAGE: 48,
  WORKERHEAPPROFILE: 49, WORKERHEAPSNAPSHOT: 50, WORKERHEAPSTATISTICS: 51, WRITEWRAP: 52, ZLIB: 53, CHECKPRIMEREQUEST: 54,
  PBKDF2REQUEST: 55, KEYPAIRGENREQUEST: 56, KEYGENREQUEST: 57, KEYEXPORTREQUEST: 58, ARGON2REQUEST: 59, CIPHERREQUEST: 60,
  DERIVEBITSREQUEST: 61, HASHREQUEST: 62, RANDOMBYTESREQUEST: 63, RANDOMPRIMEREQUEST: 64, SCRYPTREQUEST: 65, SIGNREQUEST: 66,
  TLSWRAP: 67, VERIFYREQUEST: 68
}) as unknown as Readonly<Record<string, number>>

export interface AsyncLocalStorageOptions<T> {
  defaultValue?: T
  name?: string
}

export class AsyncLocalStorage<T> {
  static bind<F extends (...args: never[]) => unknown> (fn: F): F {
    return AsyncResource.bind(fn) as F
  }

  static snapshot (): <R, Args extends unknown[]> (fn: (...args: Args) => R, ...args: Args) => R {
    // `AsyncResource.bind` itself, as Node's does: the class body never names its own class, so a bundler keeps the class's `name`.
    return AsyncResource.bind(<R, Args extends unknown[]>(fn: (...args: Args) => R, ...args: Args): R => fn(...args))
  }

  readonly #defaultValue: T | undefined
  readonly #name: string | undefined
  /** True from the first store this storage set until it is disabled: the timers carry the stores for as long. */
  #held = false

  constructor (options: AsyncLocalStorageOptions<T> = {}) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
    this.#defaultValue = options.defaultValue
    if (options.name !== undefined) this.#name = `${options.name}`
  }

  get name (): string { return this.#name || '' }

  getStore (): T | undefined {
    const { stores } = currentFrame()
    return stores.has(this) ? stores.get(this) as T : this.#defaultValue
  }

  run<R, Args extends unknown[]> (store: T, fn: (...args: Args) => R, ...args: Args): R {
    const prior = this.getStore()
    if (Object.is(prior, store)) return Reflect.apply(fn, null, args) as R
    this.enterWith(store)
    try {
      return Reflect.apply(fn, null, args) as R
    } finally {
      this.enterWith(prior as T)
    }
  }

  exit<R, Args extends unknown[]> (fn: (...args: Args) => R, ...args: Args): R {
    return this.run(undefined as T, fn, ...args)
  }

  /** Sets the store until something restores the table: the end of an enclosing run() or bound callback. Outside one, it stays for the page's whole life, as long as no other call replaces it. */
  enterWith (store: T): void {
    if (!this.#held) {
      this.#held = true
      retainStorage()
    }
    setStores(new Map(currentFrame().stores).set(this, store))
  }

  /** Removes this storage's store from the table of the running scope, which every callback scheduled in that scope shares. */
  disable (): void {
    currentFrame().stores.delete(this)
    if (this.#held) {
      this.#held = false
      releaseStorage()
    }
  }
}

export function executionAsyncId (): number { return currentFrame().asyncId }
export function triggerAsyncId (): number { return currentFrame().triggerId }
export function executionAsyncResource (): object { return currentFrame().resource }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/async-hooks.js'

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('async_hooks', { AsyncResource, AsyncLocalStorage, executionAsyncId, triggerAsyncId, executionAsyncResource, createHook, asyncWrapProviders }), {
  AsyncLocalStorage: 'AsyncLocalStorage',
  AsyncResource: 'AsyncResource',
  createHook: 'createHook',
  executionAsyncId: 'executionAsyncId',
  executionAsyncResource: 'executionAsyncResource',
  triggerAsyncId: 'triggerAsyncId'
})
