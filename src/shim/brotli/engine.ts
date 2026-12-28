// The Brotli engine: Google's reference library as WebAssembly (engine.generated.ts), brought up once for every
// Brotli stream of the page. A synchronous start is tried first, where the platform allows compiling a module of this
// size at that point (Node, a Worker, and a page that has been told to); where it does not, `loadBrotliEngine()` starts
// it asynchronously and the streams wait for it.

import { inflateRaw } from 'pako'
import { BROTLI_ENGINE, BROTLI_ENGINE_DEFLATED_BASE64 } from './engine.generated.js'

/** The exports of the module the shim calls (scripts/build-brotli-engine.mjs lists the same). */
export interface BrotliExports {
  readonly memory: WebAssembly.Memory
  readonly _initialize?: () => void
  readonly malloc: (size: number) => number
  readonly free: (pointer: number) => void
  readonly BrotliEncoderCreateInstance: (alloc: number, free: number, opaque: number) => number
  readonly BrotliEncoderSetParameter: (state: number, parameter: number, value: number) => number
  readonly BrotliEncoderCompressStream: (state: number, operation: number, availIn: number, nextIn: number, availOut: number, nextOut: number, totalOut: number) => number
  readonly BrotliEncoderDestroyInstance: (state: number) => void
  readonly BrotliDecoderCreateInstance: (alloc: number, free: number, opaque: number) => number
  readonly BrotliDecoderSetParameter: (state: number, parameter: number, value: number) => number
  readonly BrotliDecoderDecompressStream: (state: number, availIn: number, nextIn: number, availOut: number, nextOut: number, totalOut: number) => number
  readonly BrotliDecoderGetErrorCode: (state: number) => number
  readonly BrotliDecoderErrorString: (code: number) => number
  readonly BrotliDecoderDestroyInstance: (state: number) => void
}

/** A region of the module's memory that the shim grows when a call needs more, and keeps for the next. */
export class Scratch {
  pointer = 0
  capacity = 0

  constructor (private readonly exports: BrotliExports) {}

  /** A region of at least `size` bytes (never fewer than 1), at an address that stays valid until the next `ensure`. */
  ensure (size: number): number {
    const wanted = Math.max(size, 1)
    if (wanted > this.capacity) {
      if (this.pointer !== 0) this.exports.free(this.pointer)
      this.pointer = 0
      this.capacity = 0
      // Unsigned: a wasm i32 above 2 GiB reaches JavaScript negative.
      const pointer = this.exports.malloc(wanted) >>> 0
      if (pointer === 0) throw Object.assign(new RangeError('Array buffer allocation failed'), { code: 'ERR_MEMORY_ALLOCATION_FAILED' })
      this.pointer = pointer
      this.capacity = wanted
    }
    return this.pointer
  }
}

/** The module, with the regions its calls share. Calls never interleave (everything here is synchronous), so one set serves every stream. */
export class BrotliEngine {
  /** Where `avail_in`, `next_in`, `avail_out` and `next_out` live for a call: four 32-bit cells. */
  readonly cells: number
  readonly input: Scratch
  readonly output: Scratch
  private viewOf: ArrayBuffer | SharedArrayBuffer | undefined
  private bytes: Uint8Array | undefined
  private words: Uint32Array | undefined

  constructor (readonly exports: BrotliExports) {
    this.cells = exports.malloc(16) >>> 0
    this.input = new Scratch(exports)
    this.output = new Scratch(exports)
  }

  /** The module's memory as bytes. The view is remade whenever the memory has grown, so call this after every call into the module. */
  memoryBytes (): Uint8Array {
    this.refresh()
    return this.bytes as Uint8Array
  }

  /** The module's memory as 32-bit words (the four cells are aligned). */
  memoryWords (): Uint32Array {
    this.refresh()
    return this.words as Uint32Array
  }

  /** The text of the C string at `pointer`. */
  cString (pointer: number): string {
    const bytes = this.memoryBytes()
    let end = pointer
    while (bytes[end] !== 0) end += 1
    return new TextDecoder().decode(bytes.subarray(pointer, end))
  }

  private refresh (): void {
    const buffer = this.exports.memory.buffer
    if (this.viewOf !== buffer) {
      this.viewOf = buffer
      this.bytes = new Uint8Array(buffer)
      this.words = new Uint32Array(buffer)
    }
  }
}

/** The module's bytes: the generated file's base64 text, decoded and inflated. */
function moduleBytes (): Uint8Array<ArrayBuffer> {
  const text = atob(BROTLI_ENGINE_DEFLATED_BASE64)
  const deflated = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) deflated[i] = text.charCodeAt(i)
  const wasm = inflateRaw(deflated)
  if (wasm.length !== BROTLI_ENGINE.wasmBytes) throw new Error(`the embedded Brotli module is ${String(wasm.length)} bytes, not the recorded ${String(BROTLI_ENGINE.wasmBytes)}`)
  return wasm as Uint8Array<ArrayBuffer>
}

/** What the module imports: wasi-libc's `proc_exit`, which `abort` reaches. */
function moduleImports (): WebAssembly.Imports {
  return {
    wasi_snapshot_preview1: {
      proc_exit (code: number): never {
        throw new Error(`the Brotli engine stopped itself (exit ${String(code)})`)
      }
    }
  }
}

function started (instance: WebAssembly.Instance): BrotliEngine {
  const exports = instance.exports as unknown as BrotliExports
  exports._initialize?.()
  return new BrotliEngine(exports)
}

let engine: BrotliEngine | undefined
let loading: Promise<BrotliEngine> | undefined
let synchronousStartFailed = false

/** Switches the synchronous start off, so a test can exercise what a page does when its platform refuses it. */
export function refuseSynchronousStart (refused: boolean): void {
  synchronousStartFailed = refused
}

/** Forgets the started engine, so the next use starts it again. For tests only. */
export function forgetBrotliEngine (): void {
  engine = undefined
  loading = undefined
  synchronousStartFailed = false
}

/** The engine, started now if the platform lets this code compile the module synchronously; `undefined` when it does not (then `loadBrotliEngine()` is the way). */
export function brotliEngineNow (): BrotliEngine | undefined {
  if (engine !== undefined) return engine
  if (synchronousStartFailed) return undefined
  try {
    engine = started(new WebAssembly.Instance(new WebAssembly.Module(moduleBytes()), moduleImports()))
    return engine
  } catch {
    // A page may not compile a module of this size synchronously; the asynchronous start has no such limit.
    synchronousStartFailed = true
    return undefined
  }
}

/** Starts the engine, asynchronously; every caller gets the same engine. Once it resolves, `brotliEngineNow()` answers it. */
export function loadBrotliEngine (): Promise<BrotliEngine> {
  if (engine !== undefined) return Promise.resolve(engine)
  loading ??= WebAssembly.instantiate(moduleBytes(), moduleImports()).then(({ instance }) => {
    engine ??= started(instance)
    return engine
  }, (error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}
