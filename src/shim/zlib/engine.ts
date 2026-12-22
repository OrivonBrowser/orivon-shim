// zlib compiled to WebAssembly (engine.generated.ts), one instance for the page. The module is small enough for a
// page's main thread to compile synchronously, so it is started at the first stream. A host that refuses that is asked
// again asynchronously, and the streams made meanwhile use pako (codecs.ts); a page whose policy refuses WebAssembly
// altogether stays on pako.

import { inflateRaw } from 'pako'
import { ZLIB_ENGINE_BYTES, ZLIB_ENGINE_DEFLATED_BASE64 } from './engine.generated.js'

/** What the module exports: the library's own functions and its allocator (scripts/build-zlib-engine.ts lists them). */
export interface ZlibExports {
  readonly memory: WebAssembly.Memory
  readonly _initialize?: () => void
  readonly malloc: (size: number) => number
  readonly free: (pointer: number) => void
  readonly zlibVersion: () => number
  readonly deflateInit2_: (strm: number, level: number, method: number, windowBits: number, memLevel: number, strategy: number, version: number, size: number) => number
  readonly deflate: (strm: number, flush: number) => number
  readonly deflateEnd: (strm: number) => number
  readonly deflateReset: (strm: number) => number
  readonly deflateParams: (strm: number, level: number, strategy: number) => number
  readonly deflateSetDictionary: (strm: number, dictionary: number, length: number) => number
  readonly inflateInit2_: (strm: number, windowBits: number, version: number, size: number) => number
  readonly inflate: (strm: number, flush: number) => number
  readonly inflateEnd: (strm: number) => number
  readonly inflateReset: (strm: number) => number
  readonly inflateSetDictionary: (strm: number, dictionary: number, length: number) => number
}

function moduleBytes (): Uint8Array<ArrayBuffer> {
  const text = atob(ZLIB_ENGINE_DEFLATED_BASE64)
  const deflated = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) deflated[i] = text.charCodeAt(i)
  const wasm = inflateRaw(deflated)
  if (wasm.length !== ZLIB_ENGINE_BYTES) throw new Error(`the embedded zlib module is ${String(wasm.length)} bytes, not the recorded ${String(ZLIB_ENGINE_BYTES)}`)
  return wasm
}

function started (instance: WebAssembly.Instance): ZlibExports {
  const exports = instance.exports as unknown as ZlibExports
  exports._initialize?.()
  return exports
}

let engine: ZlibExports | undefined
let refused = false

/** The library, compiled now if it is not yet; `undefined` where the host does not compile it here. */
export function zlibEngineNow (): ZlibExports | undefined {
  if (engine !== undefined || refused) return engine
  try {
    engine = started(new WebAssembly.Instance(new WebAssembly.Module(moduleBytes())))
  } catch {
    refused = true
    // A limit on synchronous compiles does not hold for this one; a policy against WebAssembly does, and pako stays.
    try {
      WebAssembly.instantiate(moduleBytes()).then(({ instance }) => { engine = started(instance) }, () => {})
    } catch {}
  }
  return engine
}
