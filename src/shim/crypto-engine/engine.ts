// The cipher engine: OpenSSL's ciphers compiled to WebAssembly (engine-wasm.generated.ts), one instance for the page.
// It is inflated and compiled at the first cipher a program makes, synchronously, as `createCipheriv` is: Chromium
// compiles a module of this size on a page's main thread.
// Every pointer here is an unsigned address into the module's memory, and a view of that memory is taken again after
// every call into the module, because a call may grow the memory and detach the old buffer.

import browserifyZlib from 'browserify-zlib'
import { CRYPTO_ENGINE_DEFLATED_BASE64 } from './engine-wasm.generated.js'

/** What the module exports (./glue.c). */
export interface CryptoExports {
  readonly memory: WebAssembly.Memory
  readonly _initialize: () => void
  readonly orv_malloc: (length: number) => number
  readonly orv_release: (pointer: number, length: number) => void
  readonly orv_new: (name: number, encrypt: number, wrap: number) => number
  readonly orv_free: (context: number) => void
  readonly orv_iv_length: (context: number, length: number) => number
  readonly orv_key_length: (context: number, length: number) => number
  readonly orv_key: (context: number, key: number, iv: number) => number
  readonly orv_update: (context: number, out: number, outLength: number, input: number, length: number) => number
  readonly orv_final: (context: number, out: number, outLength: number) => number
  readonly orv_tag_get: (context: number, tag: number, length: number) => number
  readonly orv_tag_set: (context: number, tag: number, length: number) => number
  readonly orv_padding: (context: number, padding: number) => void
  readonly orv_errors: (text: number, room: number) => number
}

/** One error of the library's queue: its packed code, the part of the library it came from and what it says. */
export interface OpensslError {
  readonly code: number
  readonly library: string
  readonly reason: string
}

const ERROR_ROOM = 1024
/** `__WASI_ERRNO_BADF`: the library has no file to open, read or write here. */
const BADF = 8

function importsFor (memoryOf: () => WebAssembly.Memory): WebAssembly.Imports {
  const word = (at: number, value: number): void => { new DataView(memoryOf().buffer).setUint32(at, value, true) }
  const none = (): number => BADF
  return {
    wasi_snapshot_preview1: {
      environ_sizes_get (count: number, size: number): number {
        word(count, 0)
        word(size, 0)
        return 0
      },
      environ_get: () => 0,
      clock_time_get (_clock: number, _precision: bigint, result: number): number {
        new DataView(memoryOf().buffer).setBigUint64(result, BigInt(Date.now()) * 1000000n, true)
        return 0
      },
      random_get (at: number, length: number): number {
        const bytes = new Uint8Array(memoryOf().buffer, at, length)
        for (let done = 0; done < length; done += 65536) globalThis.crypto.getRandomValues(bytes.subarray(done, done + 65536))
        return 0
      },
      fd_close: none,
      fd_fdstat_get: none,
      fd_fdstat_set_flags: none,
      fd_prestat_get: none,
      fd_prestat_dir_name: none,
      fd_read: none,
      fd_readdir: none,
      fd_seek: none,
      fd_write: none,
      path_filestat_get: none,
      path_open: none,
      proc_exit (code: number): never {
        throw new Error(`the cipher engine stopped itself with exit code ${String(code)}`)
      }
    }
  }
}

/** The module's bytes: its raw-deflated form inflated through the page's own zlib. */
function engineBytes (): Uint8Array {
  const sample = browserifyZlib.deflateSync('') as unknown as { constructor: { from: (text: string, encoding: string) => Uint8Array } }
  return browserifyZlib.inflateRawSync(sample.constructor.from(CRYPTO_ENGINE_DEFLATED_BASE64, 'base64') as unknown as Buffer)
}

/** A cipher context of the library, and what passes through it. `free` wipes the key schedule. */
export class CipherContext {
  private constructor (private readonly engine: CryptoEngine, private pointer: number) {}

  static create (engine: CryptoEngine, name: string, encrypt: boolean, wrap: boolean): CipherContext | undefined {
    const pointer = engine.withBytes([ascii(name + '\0')], ([at]) => engine.exports.orv_new(at!, encrypt ? 1 : 0, wrap ? 1 : 0))
    if (pointer === 0) return undefined
    const context = new CipherContext(engine, pointer >>> 0)
    // A cipher the program drops before `final` still has its key wiped.
    dropped?.register(context, context.pointer, context)
    return context
  }

  setIvLength (length: number): boolean {
    return this.engine.exports.orv_iv_length(this.pointer, length) === 1
  }

  setKeyLength (length: number): boolean {
    return this.engine.exports.orv_key_length(this.pointer, length) === 1
  }

  init (key: Uint8Array, iv: Uint8Array): boolean {
    return this.engine.withBytes([key, iv], ([keyAt, ivAt]) => this.engine.exports.orv_key(this.pointer, keyAt!, iv.length === 0 ? 0 : ivAt!)) === 1
  }

  /**
   * One `EVP_CipherUpdate`. With `output` the bytes it wrote come back; without, only the count. `input` left out is the
   * length a counter-with-CBC-MAC message is told to be before its associated data.
   */
  update (input: Uint8Array | number, output: boolean): { result: number, bytes: Uint8Array, length: number } {
    const length = typeof input === 'number' ? input : input.length
    // Padded or wrapped output is at most two blocks longer than what went in.
    const room = output ? length + 64 : 0
    const { engine } = this
    return engine.withBytes([typeof input === 'number' ? new Uint8Array(0) : input], ([at]) => engine.withRoom(room + 4, (out) => {
      const lengthAt = out + room
      engine.view().setInt32(lengthAt, 0, true)
      const result = engine.exports.orv_update(this.pointer, output ? out : 0, lengthAt, typeof input === 'number' ? 0 : at!, length)
      const made = engine.view().getInt32(lengthAt, true)
      return { result, length: made, bytes: output && made > 0 ? engine.copy(out, Math.min(made, room)) : new Uint8Array(0) }
    }))
  }

  final (): { ok: boolean, bytes: Uint8Array } {
    const { engine } = this
    const room = 64
    return engine.withRoom(room + 4, (out) => {
      const lengthAt = out + room
      engine.view().setInt32(lengthAt, 0, true)
      const ok = engine.exports.orv_final(this.pointer, out, lengthAt) === 1
      const made = engine.view().getInt32(lengthAt, true)
      return { ok, bytes: ok && made > 0 ? engine.copy(out, made) : new Uint8Array(0) }
    })
  }

  getTag (length: number): Uint8Array | undefined {
    const { engine } = this
    return engine.withRoom(length, (at) => engine.exports.orv_tag_get(this.pointer, at, length) === 1 ? engine.copy(at, length) : undefined)
  }

  setTagLength (length: number): boolean {
    return this.engine.exports.orv_tag_set(this.pointer, 0, length) === 1
  }

  setTag (tag: Uint8Array): boolean {
    return this.engine.withBytes([tag], ([at]) => this.engine.exports.orv_tag_set(this.pointer, at!, tag.length)) === 1
  }

  setPadding (padding: boolean): void {
    this.engine.exports.orv_padding(this.pointer, padding ? 1 : 0)
  }

  free (): void {
    if (this.pointer === 0) return
    dropped?.unregister(this)
    this.engine.exports.orv_free(this.pointer)
    this.pointer = 0
  }
}

function ascii (text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0))
}

/** An instantiated engine. */
export class CryptoEngine {
  constructor (readonly exports: CryptoExports) {
    exports._initialize()
  }

  view (): DataView {
    return new DataView(this.exports.memory.buffer)
  }

  copy (pointer: number, length: number): Uint8Array {
    return new Uint8Array(this.exports.memory.buffer, pointer, length).slice()
  }

  /** `use` with `length` bytes of the module's memory, wiped and given back after. */
  withRoom<T> (length: number, use: (pointer: number) => T): T {
    const pointer = this.exports.orv_malloc(length) >>> 0
    if (pointer === 0) throw new RangeError(`Array buffer allocation failed: the cipher engine has no room for ${String(length)} bytes`)
    try {
      return use(pointer)
    } finally {
      this.exports.orv_release(pointer, length)
    }
  }

  /** `use` with each of `pieces` copied into the module's memory, wiped and given back after. */
  withBytes<T> (pieces: readonly Uint8Array[], use: (pointers: number[]) => T): T {
    const pointers: number[] = []
    const next = (at: number): T => {
      const piece = pieces[at]
      if (piece === undefined) return use(pointers)
      return this.withRoom(piece.length, (pointer) => {
        new Uint8Array(this.exports.memory.buffer, pointer, piece.length).set(piece)
        pointers.push(pointer)
        return next(at + 1)
      })
    }
    return next(0)
  }

  /** The errors the library has queued since it was last asked, oldest first. */
  takeErrors (): OpensslError[] {
    const text = this.withRoom(ERROR_ROOM, (at) => {
      const length = this.exports.orv_errors(at, ERROR_ROOM)
      return String.fromCharCode(...this.copy(at, length))
    })
    const lines = text.split('\n')
    const errors: OpensslError[] = []
    for (let at = 0; at + 2 < lines.length; at += 3) errors.push({ code: Number(lines[at]), library: lines[at + 1]!, reason: lines[at + 2]! })
    return errors
  }
}

let engine: CryptoEngine | undefined
let dropped: FinalizationRegistry<number> | undefined

/** The engine, inflated and instantiated at its first use. */
export function cryptoEngine (): CryptoEngine {
  if (engine !== undefined) return engine
  let memory: WebAssembly.Memory | undefined
  const module = new WebAssembly.Module(engineBytes() as unknown as BufferSource)
  const exports = new WebAssembly.Instance(module, importsFor(() => memory!)).exports as unknown as CryptoExports
  memory = exports.memory
  const made = new CryptoEngine(exports)
  if (typeof FinalizationRegistry === 'function') dropped = new FinalizationRegistry((pointer) => { made.exports.orv_free(pointer) })
  engine = made
  return made
}
