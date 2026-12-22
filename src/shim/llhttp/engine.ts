// The llhttp engine: the HTTP parser Node embeds, compiled to WebAssembly (engine-wasm.generated.ts), one instance for
// the realm. llhttp calls its callbacks only while it executes or finishes, so the one that is running is set here for
// the length of that call and the imports hand each callback to it. A page that may not compile a module of this size
// synchronously refuses by name until `loadLlhttpEngine()` has resolved.

import { inflateRaw } from 'pako'
import { refuseShim } from '../errors.js'
import { LLHTTP_ENGINE_DEFLATED_BASE64 } from './engine-wasm.generated.js'

/** What the module exports: llhttp's functions and its allocator (scripts/build-llhttp-engine.ts lists them). */
export interface LlhttpExports {
  readonly memory: WebAssembly.Memory
  readonly _initialize?: () => void
  readonly malloc: (size: number) => number
  readonly free: (pointer: number) => void
  readonly orivon_parser_new: () => number
  readonly orivon_parser_init: (parser: number, type: number) => void
  readonly llhttp_execute: (parser: number, data: number, length: number) => number
  readonly llhttp_finish: (parser: number) => number
  readonly llhttp_pause: (parser: number) => void
  readonly llhttp_resume: (parser: number) => void
  readonly llhttp_resume_after_upgrade: (parser: number) => void
  readonly llhttp_should_keep_alive: (parser: number) => number
  readonly llhttp_get_method: (parser: number) => number
  readonly llhttp_get_status_code: (parser: number) => number
  readonly llhttp_get_http_major: (parser: number) => number
  readonly llhttp_get_http_minor: (parser: number) => number
  readonly llhttp_get_upgrade: (parser: number) => number
  readonly llhttp_get_errno: (parser: number) => number
  readonly llhttp_get_error_pos: (parser: number) => number
  readonly llhttp_get_error_reason: (parser: number) => number
  readonly llhttp_errno_name: (error: number) => number
  readonly llhttp_set_lenient_headers: (parser: number, on: number) => void
  readonly llhttp_set_lenient_chunked_length: (parser: number, on: number) => void
  readonly llhttp_set_lenient_keep_alive: (parser: number, on: number) => void
  readonly llhttp_set_lenient_transfer_encoding: (parser: number, on: number) => void
  readonly llhttp_set_lenient_version: (parser: number, on: number) => void
  readonly llhttp_set_lenient_data_after_close: (parser: number, on: number) => void
  readonly llhttp_set_lenient_optional_lf_after_cr: (parser: number, on: number) => void
  readonly llhttp_set_lenient_optional_crlf_after_chunk: (parser: number, on: number) => void
  readonly llhttp_set_lenient_optional_cr_before_lf: (parser: number, on: number) => void
  readonly llhttp_set_lenient_spaces_after_chunk_size: (parser: number, on: number) => void
}

/** The callbacks of the parser that is executing. Each answers llhttp's return code. */
export interface LlhttpCallbacks {
  messageBegin: () => number
  url: (at: number, length: number) => number
  status: (at: number, length: number) => number
  headerField: (at: number, length: number) => number
  headerValue: (at: number, length: number) => number
  chunkExtension: (at: number, length: number) => number
  headersComplete: () => number
  body: (at: number, length: number) => number
  messageComplete: () => number
  chunkHeader: () => number
  chunkComplete: () => number
}

let running: LlhttpCallbacks | undefined

/** Runs `step` with `callbacks` answering the parser, and puts back the ones that were running (a callback may execute another parser). */
export function withCallbacks<T> (callbacks: LlhttpCallbacks, step: () => T): T {
  const before = running
  running = callbacks
  try {
    return step()
  } finally {
    running = before
  }
}

function imports (): WebAssembly.Imports {
  const env: Record<string, (parser: number, at: number, length: number) => number> = {
    on_message_begin: () => running!.messageBegin(),
    on_url: (_parser, at, length) => running!.url(at, length),
    on_status: (_parser, at, length) => running!.status(at, length),
    on_header_field: (_parser, at, length) => running!.headerField(at, length),
    on_header_value: (_parser, at, length) => running!.headerValue(at, length),
    on_chunk_extension: (_parser, at, length) => running!.chunkExtension(at, length),
    on_headers_complete: () => running!.headersComplete(),
    on_body: (_parser, at, length) => running!.body(at, length),
    on_message_complete: () => running!.messageComplete(),
    on_chunk_header: () => running!.chunkHeader(),
    on_chunk_complete: () => running!.chunkComplete()
  }
  return {
    env,
    wasi_snapshot_preview1: {
      proc_exit (code: number): never {
        throw new Error(`the llhttp engine stopped itself (exit ${String(code)})`)
      }
    }
  }
}

/** The module's bytes: the generated file's base64 text, decoded and inflated. */
function moduleBytes (): Uint8Array<ArrayBuffer> {
  const text = atob(LLHTTP_ENGINE_DEFLATED_BASE64)
  const deflated = new Uint8Array(text.length)
  for (let at = 0; at < text.length; at++) deflated[at] = text.charCodeAt(at)
  return inflateRaw(deflated) as Uint8Array<ArrayBuffer>
}

function started (instance: WebAssembly.Instance): LlhttpExports {
  const exports = instance.exports as unknown as LlhttpExports
  exports._initialize?.()
  return exports
}

let engine: LlhttpExports | undefined
let loading: Promise<LlhttpExports> | undefined
let synchronousStartFailed = false

/** Switches the synchronous start off, so a test can do what a page does when its platform refuses it. */
export function refuseSynchronousStart (refused: boolean): void {
  synchronousStartFailed = refused
}

/** Forgets the started engine. For tests only. */
export function forgetLlhttpEngine (): void {
  engine = undefined
  loading = undefined
  synchronousStartFailed = false
}

/** Starts the engine asynchronously; every caller gets the same one. */
export function loadLlhttpEngine (): Promise<LlhttpExports> {
  if (engine !== undefined) return Promise.resolve(engine)
  loading ??= WebAssembly.instantiate(moduleBytes(), imports()).then(({ instance }) => {
    engine ??= started(instance)
    return engine
  }, (error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}

/** The engine, started now where the host compiles synchronously; where it does not, the load begins and `api` refuses by name. */
export function llhttpEngine (api: string): LlhttpExports {
  if (engine !== undefined) return engine
  if (!synchronousStartFailed) {
    try {
      engine = started(new WebAssembly.Instance(new WebAssembly.Module(moduleBytes()), imports()))
      return engine
    } catch {
      synchronousStartFailed = true
    }
  }
  // A failed load is reported by the next call, which finds no engine and tries again.
  loadLlhttpEngine().catch(() => {})
  throw refuseShim(api, 'not-built',
    'the HTTP parser is WebAssembly and this host refuses to compile it synchronously. It is loading now: call again from a later task')
}
