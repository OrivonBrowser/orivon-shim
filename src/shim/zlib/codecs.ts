// Which library a new stream runs on: zlib in WebAssembly, or pako where that is not compiled. A stream keeps the one
// it was given.

import type { Codec } from './codec.js'
import { zlibEngineNow } from './engine.js'
import { PakoCodec } from './pako-codec.js'
import { WasmCodec } from './wasm-codec.js'

export function newCodec (): Codec {
  const engine = zlibEngineNow()
  return engine === undefined ? new PakoCodec() : new WasmCodec(engine)
}
