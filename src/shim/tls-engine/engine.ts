// The TLS engine: OpenSSL compiled to WebAssembly (engine-wasm.generated.ts) with ./glue.c, one instance for the
// page, instantiated on first use and always asynchronously (a page's main thread refuses a large synchronous
// compile, and every handshake is asynchronous already). This file is the memory and the errors; ./connection.ts
// drives a connection and ./context.ts configures a context.

import browserifyZlib from 'browserify-zlib'
import { Buffer } from 'buffer'
import { OPENSSL_ENGINE_DEFLATED_BASE64 } from './engine-wasm.generated.js'

/** The callbacks OpenSSL makes while it runs, answered synchronously. `conn` is the connection's handle. */
export interface ConnectionCallbacks {
  pskClient?: (hint: string | null) => { identity: string, psk: Uint8Array } | null
  pskServer?: (identity: string) => Uint8Array | null
  /** The offset in the offered list (wire format) of the protocol chosen, or -1 to refuse. */
  alpnSelect?: (offered: Uint8Array) => number
  /** What a callback threw: OpenSSL cannot carry it, so the connection keeps it for the caller. */
  thrown?: unknown
}

export interface EngineExports {
  readonly memory: WebAssembly.Memory
  readonly _initialize: () => void
  readonly [name: string]: unknown
}

type Call = (...args: number[]) => number

const OSSL_PARTS: Record<string, string> = {
  'PEM routines': '_PEM', 'x509 certificate routines': '_X509', 'asn1 encoding routines': '_ASN1', 'digital envelope routines': '_EVP',
  'PKCS12 routines': '_PKCS12', 'rsa routines': '_RSA', 'elliptic curve routines': '_EC', 'Diffie-Hellman routines': '_DH',
  'BIO routines': '_BIO', 'object identifier routines': '_OBJ'
}

/** Node's error for an OpenSSL failure: `code` from the reason, `library` and `reason` as OpenSSL words them. */
export function opensslError (entry: { code: number, library: string, reason: string, line: string }): Error {
  const error = new Error(`${entry.line}\n`) as Error & { code?: string, library?: string, reason?: string }
  error.library = entry.library
  error.reason = entry.reason
  const reason = entry.reason.toUpperCase().replaceAll(' ', '_')
  // Node's code names OpenSSL's part for every library but the TLS one.
  const part = entry.library === 'SSL routines' ? 'SSL' : `OSSL${OSSL_PARTS[entry.library] ?? ''}`
  if (entry.reason !== '') error.code = `ERR_${part}_${reason}`
  return error
}

const textDecoder = new TextDecoder()
const textEncoder = new TextEncoder()

export class TlsEngine {
  readonly exports: EngineExports
  readonly connections = new Map<number, ConnectionCallbacks>()
  #bytes: Uint8Array | undefined

  constructor (exports: EngineExports) {
    this.exports = exports
    exports._initialize()
  }

  call (name: string, ...args: number[]): number {
    return (this.exports[`orv_${name}`] as Call)(...args)
  }

  /** The module's memory. Taken again after each call into the module: a call may grow the memory. */
  heap (): Uint8Array {
    const buffer = this.exports.memory.buffer
    if (this.#bytes === undefined || this.#bytes.buffer !== buffer) this.#bytes = new Uint8Array(buffer)
    return this.#bytes
  }

  /** `bytes` copied into the module for the length of `use`. */
  withBytes<T> (bytes: Uint8Array, use: (pointer: number, length: number) => T): T {
    const pointer = this.call('alloc', bytes.length) >>> 0
    if (pointer === 0) throw new RangeError('Array buffer allocation failed: the TLS engine has no memory left')
    this.heap().set(bytes, pointer)
    try {
      return use(pointer, bytes.length)
    } finally {
      this.call('free', pointer)
    }
  }

  /** `text` as a NUL-terminated string in the module for the length of `use`; 0 for undefined. */
  withString<T> (text: string | undefined, use: (pointer: number) => T): T {
    if (text === undefined) return use(0)
    const encoded = textEncoder.encode(`${text}\0`)
    return this.withBytes(encoded, (pointer) => use(pointer))
  }

  /** The result buffer's first `length` bytes, copied out. */
  result (length: number): Buffer {
    const pointer = this.call('result') >>> 0
    return Buffer.from(this.heap().slice(pointer, pointer + length))
  }

  /** What a call that answers bytes answered, or undefined for -1. */
  bytes (name: string, ...args: number[]): Buffer | undefined {
    const length = this.call(name, ...args)
    return length < 0 ? undefined : this.result(length)
  }

  text (name: string, ...args: number[]): string | undefined {
    const found = this.bytes(name, ...args)
    return found === undefined ? undefined : textDecoder.decode(found)
  }

  /** The oldest queued error as Node's, or undefined; the queue is emptied. */
  takeError (): Error | undefined {
    const first = this.text('error_pop')
    this.call('error_clear')
    if (first === undefined) return undefined
    const [code = '0', library = '', reason = '', ...line] = first.split('\n')
    return opensslError({ code: Number(code), library, reason, line: line.join('\n') })
  }

  clearErrors (): void {
    this.call('error_clear')
  }

  /** A NUL-terminated string of the module's memory. */
  cString (pointer: number): string {
    const heap = this.heap()
    let end = pointer
    while (heap[end] !== 0) end++
    return textDecoder.decode(heap.slice(pointer, end))
  }

  version (): string {
    return this.text('version') ?? ''
  }
}

/** The WASI calls OpenSSL's C library makes: randomness, the clock and nothing on disk. */
function wasiImports (memory: () => WebAssembly.Memory): Record<string, (...args: never[]) => unknown> {
  const view = (): DataView => new DataView(memory().buffer)
  const EBADF = 8
  const ENOENT = 44
  const imports: Record<string, (...args: never[]) => unknown> = {
    random_get: ((pointer: number, length: number) => {
      // getRandomValues takes 65536 bytes at most, and a view of shared memory is refused by some hosts.
      for (let at = 0; at < length;) {
        const part = new Uint8Array(Math.min(65536, length - at))
        globalThis.crypto.getRandomValues(part)
        new Uint8Array(memory().buffer).set(part, pointer + at)
        at += part.length
      }
      return 0
    }) as never,
    clock_time_get: ((_clock: number, _precision: bigint, result: number) => {
      view().setBigUint64(result, BigInt(Date.now()) * 1000000n, true)
      return 0
    }) as never,
    environ_sizes_get: ((count: number, size: number) => {
      view().setUint32(count, 0, true)
      view().setUint32(size, 0, true)
      return 0
    }) as never,
    environ_get: (() => 0) as never,
    proc_exit: ((code: number) => { throw new Error(`the TLS engine stopped itself with exit code ${String(code)}`) }) as never,
    fd_write: ((_fd: number, vectors: number, count: number, written: number) => {
      let total = 0
      for (let at = 0; at < count; at++) total += view().getUint32(vectors + at * 8 + 4, true)
      view().setUint32(written, total, true)
      return 0
    }) as never,
    path_open: (() => ENOENT) as never,
    path_filestat_get: (() => ENOENT) as never,
    fd_prestat_get: (() => EBADF) as never
  }
  for (const name of ['fd_close', 'fd_fdstat_get', 'fd_fdstat_set_flags', 'fd_prestat_dir_name', 'fd_read', 'fd_readdir', 'fd_seek']) {
    imports[name] = (() => EBADF) as never
  }
  return imports
}

/** The imports of the module: WASI above and the three callbacks of ./glue.c. */
function callbackImports (engine: () => TlsEngine): Record<string, (...args: never[]) => unknown> {
  const callbacks = (conn: number): ConnectionCallbacks | undefined => engine().connections.get(conn >>> 0)
  const guard = (conn: number, run: (handlers: ConnectionCallbacks) => number): number => {
    const handlers = callbacks(conn)
    if (handlers === undefined) return -1
    try {
      return run(handlers)
    } catch (thrown) {
      handlers.thrown = thrown
      return -1
    }
  }
  return {
    psk_client: ((conn: number, hint: number, identity: number, identityMax: number, psk: number, pskMax: number) => guard(conn, (handlers) => {
      const answer = handlers.pskClient?.(hint === 0 ? null : engine().cString(hint))
      if (answer === undefined || answer === null) return 0
      const encoded = textEncoder.encode(answer.identity)
      if (encoded.length >= identityMax || answer.psk.length > pskMax) return 0
      const heap = engine().heap()
      heap.set(encoded, identity)
      heap[identity + encoded.length] = 0
      heap.set(answer.psk, psk)
      return answer.psk.length
    })) as never,
    psk_server: ((conn: number, identity: number, psk: number, pskMax: number) => guard(conn, (handlers) => {
      const answer = handlers.pskServer?.(engine().cString(identity))
      if (answer === undefined || answer === null || answer.length > pskMax) return 0
      engine().heap().set(answer, psk)
      return answer.length
    })) as never,
    alpn_select: ((conn: number, offered: number, length: number) => guard(conn, (handlers) =>
      handlers.alpnSelect?.(engine().heap().slice(offered, offered + length)) ?? -1)) as never
  }
}

/** The module's bytes: its raw-deflated form inflated through the page's own zlib. */
function engineBytes (): Uint8Array {
  const sample = browserifyZlib.deflateSync('') as unknown as { constructor: { from: (text: string, encoding: string) => Uint8Array } }
  return browserifyZlib.inflateRawSync(sample.constructor.from(OPENSSL_ENGINE_DEFLATED_BASE64, 'base64') as unknown as Buffer)
}

let engine: TlsEngine | undefined
let loading: Promise<TlsEngine> | undefined

/** The engine when it is loaded; the calls that run after a handshake use it. */
export function loadedTlsEngine (): TlsEngine {
  if (engine === undefined) throw new Error('the TLS engine is not loaded')
  return engine
}

let memory: WebAssembly.Memory | undefined

const imports = (): WebAssembly.Imports => ({
  wasi_snapshot_preview1: wasiImports(() => memory!),
  orivon: callbackImports(() => engine!)
} as unknown as WebAssembly.Imports)

/** The engine over an instance, unless another load got there first. */
function adopt (instance: WebAssembly.Instance): TlsEngine {
  if (engine !== undefined) return engine
  const exports = instance.exports as unknown as EngineExports
  memory = exports.memory
  engine = new TlsEngine(exports)
  return engine
}

/** Loads and instantiates the engine once. A load that fails is forgotten, so the next call tries again. */
export function loadTlsEngine (): Promise<TlsEngine> {
  loading ??= (async () => {
    if (engine !== undefined) return engine
    const module = await WebAssembly.compile(engineBytes() as unknown as BufferSource)
    if (engine !== undefined) return engine
    return adopt(await WebAssembly.instantiate(module, imports()))
  })().catch((error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}

/**
 * The engine at once, for what Node answers synchronously (a SecureContext it refuses). A page's main thread compiles a
 * module of this size synchronously.
 */
export function loadTlsEngineSync (): TlsEngine {
  return engine ?? adopt(new WebAssembly.Instance(new WebAssembly.Module(engineBytes() as unknown as BufferSource), imports()))
}
