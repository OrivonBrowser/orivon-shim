// The HTTP/2 engine: nghttp2 compiled to WebAssembly (engine-wasm.generated.ts), one instance for the page. It loads
// asynchronously (loadHttp2Engine) before the first session needs it, or synchronously where the host allows a
// synchronous compile (a Worker, or Node). Every pointer is an unsigned address into the module's memory, and a view of
// that memory is taken again after each call into the module, because a call may grow it and detach the old buffer.
//
// The module's callbacks are imports: `host` holds the functions of the sessions' side (binding.ts) they call.

import browserifyZlib from 'browserify-zlib'
import { NGHTTP2_ENGINE_DEFLATED_BASE64 } from './engine-wasm.generated.js'

/** What the module exports (glue.c). */
export interface Nghttp2Exports {
  readonly memory: WebAssembly.Memory
  readonly _initialize: () => void
  readonly h2_alloc: (size: number) => number
  readonly h2_release: (pointer: number) => void
  readonly h2_session_new: (user: number, server: number, options: number) => number
  readonly h2_session_free: (session: number) => void
  readonly h2_memory: (session: number) => number
  readonly h2_recv: (session: number, data: number, length: number) => number
  readonly h2_send: (session: number, out: number) => number
  readonly h2_want_read: (session: number) => number
  readonly h2_want_write: (session: number) => number
  readonly h2_submit_request: (session: number, parent: number, weight: number, exclusive: number, block: number, length: number, count: number, hasData: number) => number
  readonly h2_submit_response: (session: number, id: number, block: number, length: number, count: number, hasData: number) => number
  readonly h2_submit_headers: (session: number, id: number, block: number, length: number, count: number) => number
  readonly h2_submit_trailer: (session: number, id: number, block: number, length: number, count: number) => number
  readonly h2_submit_end: (session: number, id: number) => number
  readonly h2_submit_push_promise: (session: number, id: number, block: number, length: number, count: number) => number
  readonly h2_submit_priority: (session: number, id: number, parent: number, weight: number, exclusive: number, silent: number) => number
  readonly h2_submit_rst_stream: (session: number, id: number, code: number) => number
  readonly h2_submit_goaway: (session: number, last: number, code: number, data: number, length: number) => number
  readonly h2_submit_ping: (session: number, payload: number) => number
  readonly h2_submit_settings: (session: number, pairs: number, count: number) => number
  readonly h2_submit_altsvc: (session: number, id: number, origin: number, originLength: number, value: number, valueLength: number) => number
  readonly h2_submit_origin: (session: number, block: number, length: number, count: number) => number
  readonly h2_consume_stream: (session: number, id: number, size: number) => number
  readonly h2_resume_data: (session: number, id: number) => number
  readonly h2_terminate: (session: number, code: number) => number
  readonly h2_set_next_stream_id: (session: number, id: number) => number
  readonly h2_set_local_window_size: (session: number, size: number) => number
  readonly h2_local_setting: (session: number, id: number) => number
  readonly h2_remote_setting: (session: number, id: number) => number
  readonly h2_session_state: (session: number, out: number) => void
  readonly h2_stream_state: (session: number, id: number, out: number) => void
  readonly h2_strerror: (code: number) => number
  readonly h2_version: () => number
}

/** The functions the module calls, by the name glue.c imports them under; `user` is a session's number. */
export type Nghttp2Host = Record<string, (...args: number[]) => number | undefined>

export class Nghttp2Engine {
  #bytes: Uint8Array | undefined

  constructor (readonly exports: Nghttp2Exports) {
    exports._initialize()
  }

  /** The module's memory as bytes. Taken again after each call into the module. */
  heap (): Uint8Array {
    const buffer = this.exports.memory.buffer
    if (this.#bytes === undefined || this.#bytes.buffer !== buffer) this.#bytes = new Uint8Array(buffer)
    return this.#bytes
  }

  view (): DataView {
    return new DataView(this.exports.memory.buffer)
  }

  alloc (size: number): number {
    const pointer = this.exports.h2_alloc(size) >>> 0
    if (pointer === 0) throw new RangeError(`Array buffer allocation failed: the HTTP/2 engine has no room for ${String(size)} bytes`)
    return pointer
  }

  /** A copy of `bytes` in the module's memory, which the caller releases. */
  copyIn (bytes: Uint8Array): number {
    const pointer = this.alloc(bytes.length)
    this.heap().set(bytes, pointer)
    return pointer
  }

  release (pointer: number): void {
    if (pointer !== 0) this.exports.h2_release(pointer)
  }

  /** The bytes at `pointer`, copied out. */
  bytes (pointer: number, length: number): Uint8Array {
    return this.heap().slice(pointer, pointer + length)
  }

  /** Bytes read as Latin-1, as Node turns header names and values into strings. */
  latin1 (pointer: number, length: number): string {
    const heap = this.heap()
    let text = ''
    for (let at = pointer; at < pointer + length; at += 8192) {
      text += String.fromCharCode.apply(null, heap.subarray(at, Math.min(at + 8192, pointer + length)) as unknown as number[])
    }
    return text
  }

  text (pointer: number): string {
    const heap = this.heap()
    let end = pointer
    while (heap[end] !== 0) end++
    return this.latin1(pointer, end - pointer)
  }
}

let host: Nghttp2Host = {}

/** Names the functions the module calls. Set once, by the module that owns the sessions. */
export function setNghttp2Host (functions: Nghttp2Host): void {
  host = functions
}

function importsFor (memoryOf: () => WebAssembly.Memory): WebAssembly.Imports {
  const names = [
    'on_begin_headers', 'on_header', 'on_frame_recv', 'on_goaway', 'on_ping', 'on_settings', 'on_priority', 'on_altsvc',
    'on_origin', 'on_invalid_frame', 'on_frame_not_send', 'on_frame_send', 'on_stream_close', 'on_data_chunk', 'on_error',
    'data_read'
  ]
  const h2: Record<string, (...args: number[]) => number | undefined> = {}
  for (const name of names) h2[name] = (...args) => host[name]!(...args)
  return {
    h2,
    wasi_snapshot_preview1: {
      clock_time_get (_clock: number, _precision: bigint, result: number): number {
        new DataView(memoryOf().buffer).setBigUint64(result, BigInt(Date.now()) * 1000000n, true)
        return 0
      },
      // What the C library's stdio would use to print; the engine prints nothing.
      fd_close: () => 8,
      fd_seek: () => 8,
      fd_write: () => 8
    }
  }
}

function engineBytes (): Uint8Array {
  const sample = browserifyZlib.deflateSync('') as unknown as { constructor: { from: (text: string, encoding: string) => Uint8Array } }
  return browserifyZlib.inflateRawSync(sample.constructor.from(NGHTTP2_ENGINE_DEFLATED_BASE64, 'base64') as unknown as Buffer)
}

let engine: Nghttp2Engine | undefined
let loading: Promise<Nghttp2Engine> | undefined
let syncRefused = false

export function loadedHttp2Engine (): Nghttp2Engine {
  if (engine === undefined) throw new Error('the HTTP/2 engine is used before it was loaded')
  return engine
}

/** Loads the engine once; a load that fails is forgotten, so the next call tries again. */
export function loadHttp2Engine (): Promise<Nghttp2Engine> {
  if (engine !== undefined) return Promise.resolve(engine)
  loading ??= (async () => {
    let memory: WebAssembly.Memory | undefined
    const module = await WebAssembly.compile(engineBytes() as unknown as BufferSource)
    const instance = await WebAssembly.instantiate(module, importsFor(() => memory!))
    const exports = instance.exports as unknown as Nghttp2Exports
    memory = exports.memory
    engine ??= new Nghttp2Engine(exports)
    return engine
  })().catch((error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}

/** The engine when it is there, or can be instantiated synchronously here; `undefined` where only loadHttp2Engine() can. */
export function tryHttp2Engine (): Nghttp2Engine | undefined {
  if (engine !== undefined || syncRefused) return engine
  let memory: WebAssembly.Memory | undefined
  try {
    const module = new WebAssembly.Module(engineBytes() as unknown as BufferSource)
    const instance = new WebAssembly.Instance(module, importsFor(() => memory!))
    const exports = instance.exports as unknown as Nghttp2Exports
    memory = exports.memory
    engine = new Nghttp2Engine(exports)
  } catch {
    syncRefused = true
  }
  return engine
}
