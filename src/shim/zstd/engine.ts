// The zstd engine: the reference library compiled to WebAssembly (engine-wasm.generated.ts), one instance for the
// page until it is full, instantiated on first use. The asynchronous load is `loadZstdEngine()`; a synchronous call (`zstdCompressSync`)
// instantiates synchronously where the host allows a synchronous compile, and refuses by name where it does not.
// Every pointer here is an unsigned address into the module's memory, and a view of that memory is taken again after
// every call into the module, because a call may grow the memory and detach the old buffer.

import { inflateRaw } from 'pako'
import { refuseShim } from '../errors.js'
import { ZSTD_ENGINE_DEFLATED_BASE64 } from './engine-wasm.generated.js'

/** What the module exports: the library's own functions and its allocator (scripts/build-zstd-engine.ts lists them). */
export interface ZstdExports {
  readonly memory: WebAssembly.Memory
  readonly _initialize: () => void
  readonly malloc: (size: number) => number
  readonly free: (pointer: number) => void
  readonly ZSTD_versionString: () => number
  readonly ZSTD_isError: (code: number) => number
  readonly ZSTD_getErrorCode: (code: number) => number
  readonly ZSTD_getErrorName: (code: number) => number
  readonly ZSTD_createCCtx: () => number
  readonly ZSTD_freeCCtx: (cctx: number) => number
  readonly ZSTD_CCtx_setParameter: (cctx: number, parameter: number, value: number) => number
  readonly ZSTD_CCtx_setPledgedSrcSize: (cctx: number, size: bigint) => number
  readonly ZSTD_CCtx_reset: (cctx: number, directive: number) => number
  readonly ZSTD_CCtx_loadDictionary: (cctx: number, dictionary: number, size: number) => number
  readonly ZSTD_cParam_getBounds: (result: number, parameter: number) => void
  readonly ZSTD_compressStream2: (cctx: number, output: number, input: number, endOp: number) => number
  readonly ZSTD_createDCtx: () => number
  readonly ZSTD_freeDCtx: (dctx: number) => number
  readonly ZSTD_DCtx_setParameter: (dctx: number, parameter: number, value: number) => number
  readonly ZSTD_DCtx_reset: (dctx: number, directive: number) => number
  readonly ZSTD_DCtx_loadDictionary: (dctx: number, dictionary: number, size: number) => number
  readonly ZSTD_dParam_getBounds: (result: number, parameter: number) => void
  readonly ZSTD_decompressStream: (dctx: number, output: number, input: number) => number
}

/** An instantiated engine. */
export class ZstdEngine {
  readonly exports: ZstdExports
  #bytes: Uint8Array | undefined

  constructor (exports: ZstdExports) {
    this.exports = exports
    exports._initialize()
  }

  /** The module's memory as bytes. Taken again after each call into the module: a call may grow the memory. */
  heap (): Uint8Array {
    const buffer = this.exports.memory.buffer
    if (this.#bytes === undefined || this.#bytes.buffer !== buffer) this.#bytes = new Uint8Array(buffer)
    return this.#bytes
  }

  /** The module's memory as a DataView, for the library's structures (little-endian, 32-bit pointers and sizes). */
  view (): DataView {
    return new DataView(this.exports.memory.buffer)
  }

  /** `malloc`, as an unsigned address. A request the module cannot satisfy is a RangeError, as a failed allocation is in Node. */
  alloc (size: number): number {
    const pointer = this.exports.malloc(Math.max(size, 1)) >>> 0
    if (pointer === 0) throw new RangeError(`Array buffer allocation failed: the zstd engine has no room for ${String(size)} bytes`)
    return pointer
  }

  free (pointer: number): void {
    if (pointer !== 0) this.exports.free(pointer)
  }

  /** A NUL-terminated ASCII string of the module's memory. */
  text (pointer: number): string {
    const heap = this.heap()
    let end = pointer
    while (heap[end] !== 0) end++
    let text = ''
    for (let at = pointer; at < end; at++) text += String.fromCharCode(heap[at]!)
    return text
  }

  /** The library's version, as `1.5.7`. */
  version (): string {
    return this.text(this.exports.ZSTD_versionString() >>> 0)
  }
}

/** The one import of the module besides `proc_exit`: the wall clock the library's timing code reads. */
function importsFor (memoryOf: () => WebAssembly.Memory): WebAssembly.Imports {
  return {
    wasi_snapshot_preview1: {
      clock_time_get (_clock: number, _precision: bigint, result: number): number {
        new DataView(memoryOf().buffer).setBigUint64(result, BigInt(Date.now()) * 1000000n, true)
        return 0
      },
      proc_exit (code: number): never {
        throw new Error(`the zstd engine stopped itself with exit code ${String(code)}`)
      }
    }
  }
}

/** The module's bytes: the generated file's base64 text, decoded and inflated. */
function engineBytes (): Uint8Array {
  const text = atob(ZSTD_ENGINE_DEFLATED_BASE64)
  const deflated = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) deflated[i] = text.charCodeAt(i)
  return inflateRaw(deflated)
}

function exportsOf (instance: WebAssembly.Instance): ZstdExports {
  return instance.exports as unknown as ZstdExports
}

/**
 * Past this much memory an instance takes no new stream: its 4 GiB are one heap, which a few streams that declare a
 * large window can fill, and it never shrinks.
 */
export const FULL_ENGINE_BYTES = 2 ** 30

/** The instance new streams are made in. An earlier one lives as long as the streams made in it. */
let engine: ZstdEngine | undefined
let compiled: WebAssembly.Module | undefined
let loading: Promise<ZstdEngine> | undefined
/** Why the host refused a synchronous compile, kept so a later synchronous call refuses at once instead of inflating the module again. */
let syncRefusal: string | undefined

function instanceOf (module: WebAssembly.Module): ZstdEngine {
  let memory: WebAssembly.Memory | undefined
  const instance = new WebAssembly.Instance(module, importsFor(() => memory!))
  memory = exportsOf(instance).memory
  return new ZstdEngine(exportsOf(instance))
}

/** `current`, or a new instance where it is full; a host that will not make another at once leaves new streams in it. */
function withRoom (current: ZstdEngine): ZstdEngine {
  if (current.exports.memory.buffer.byteLength <= FULL_ENGINE_BYTES) return current
  try {
    engine = instanceOf(compiled!)
    return engine
  } catch {
    return current
  }
}

export function isZstdEngineLoaded (): boolean {
  return engine !== undefined
}

/** Loads and instantiates the engine once; later calls return the same promise. A load that fails is forgotten, so the next call tries again. */
export function loadZstdEngine (): Promise<ZstdEngine> {
  loading ??= (async () => {
    let memory: WebAssembly.Memory | undefined
    const module = await WebAssembly.compile(engineBytes() as unknown as BufferSource)
    const instance = await WebAssembly.instantiate(module, importsFor(() => memory!))
    memory = exportsOf(instance).memory
    compiled = module
    engine = new ZstdEngine(exportsOf(instance))
    return engine
  })().catch((error: unknown) => {
    loading = undefined
    throw error
  })
  return loading.then(() => withRoom(engine!))
}

/**
 * The engine, instantiated synchronously when it is not loaded yet. A host that refuses a synchronous compile (a
 * page's main thread, in Chromium) refuses here by name: `api` is the function that needed it, and one asynchronous
 * zstd call, awaited, loads the engine for every synchronous call after it.
 */
export function zstdEngineSync (api: string): ZstdEngine {
  if (engine !== undefined) return withRoom(engine)
  if (syncRefusal === undefined) {
    try {
      const module = new WebAssembly.Module(engineBytes() as unknown as BufferSource)
      engine = instanceOf(module)
      compiled = module
      return engine
    } catch (cause) {
      syncRefusal = cause instanceof Error ? cause.message : String(cause)
    }
  }
  throw refuseShim(api, 'not-built',
    `the zstd engine is WebAssembly and this host refuses to compile it synchronously (${syncRefusal}). ` +
    'Await one asynchronous zstd call first (for example zlib.zstdCompress), which loads the engine for every synchronous call after it')
}
