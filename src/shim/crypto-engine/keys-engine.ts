// The key engine: OpenSSL's libcrypto compiled to WebAssembly (keys-wasm.generated.ts), whose public functions are
// called from here. Under MACs, key derivation and the operations that use a private key. It is inflated and compiled at
// the first call that needs it, synchronously, as those calls of `crypto` are.
//
// Every call borrows the module's memory and OpenSSL's objects through a `Scope`, which frees the objects and wipes
// every buffer (OPENSSL_cleanse) when the call ends, however it ends. Every return value is checked: a failure is a
// `KeysFailure` carrying the errors the library queued.

import type { OpensslError } from './engine.js'
import { KEYS_ENGINE_DEFLATED_BASE64 } from './keys-wasm.generated.js'
import { importsFor, inflatedModule, ModuleMemory } from './wasm-host.js'

type Call = (...args: Array<number | bigint>) => number

/** The library's functions, by their own names (scripts/build-crypto-keys-engine.ts lists what is exported). */
export type KeysExports = Readonly<Record<string, Call>> & { readonly memory: WebAssembly.Memory, readonly _initialize: () => void }

export class KeysFailure extends Error {
  constructor (readonly call: string, readonly errors: readonly OpensslError[]) {
    super(errors.length === 0 ? `OpenSSL's ${call} failed` : `${call}: ${errors.map((each) => each.reason).join(', ')}`)
  }
}

/** One OSSL_PARAM: its name, and the value in the form the library reads it. */
export type Param = readonly [name: string, value: string | Uint8Array | number]

const INTEGER = 1
const UNSIGNED = 2
const UTF8 = 4
const OCTETS = 5
const PARAM_BYTES = 20

/** What one call borrows from the module. */
export class Scope {
  #rooms: Array<readonly [pointer: number, length: number]> = []
  #owned: Array<() => void> = []

  constructor (readonly engine: KeysEngine) {}

  get x (): KeysExports { return this.engine.exports }

  /** `length` zeroed bytes of the module's memory. */
  room (length: number): number {
    const size = Math.max(length, 1)
    const pointer = this.x.malloc!(size) >>> 0
    if (pointer === 0) throw new RangeError(`Array buffer allocation failed: the crypto engine has no room for ${String(length)} bytes`)
    this.#rooms.push([pointer, size])
    this.engine.heap().fill(0, pointer, pointer + size)
    return pointer
  }

  bytes (data: Uint8Array): number {
    const pointer = this.room(data.length)
    this.engine.heap().set(data, pointer)
    return pointer
  }

  /** A C string. */
  text (value: string): number {
    const pointer = this.room(value.length + 1)
    const heap = this.engine.heap()
    for (let at = 0; at < value.length; at++) heap[pointer + at] = value.charCodeAt(at)
    return pointer
  }

  /** A `size_t` or a pointer's worth of room holding `value`. */
  word (value = 0): number {
    const pointer = this.room(4)
    this.engine.view().setUint32(pointer, value, true)
    return pointer
  }

  read (pointer: number): number {
    return this.engine.view().getUint32(pointer, true)
  }

  /** An `OSSL_PARAM` array: name, type, data, size and `return_size` for each, ended by an all-zero entry. */
  params (list: readonly Param[]): number {
    const array = this.room((list.length + 1) * PARAM_BYTES)
    list.forEach(([name, value], at) => {
      const key = this.text(name)
      const [type, data, size] = typeof value === 'string'
        ? [UTF8, this.text(value), value.length]
        : typeof value === 'number'
          ? [value < 0 ? INTEGER : UNSIGNED, this.word(value >>> 0), 4]
          : [OCTETS, this.bytes(value), value.length]
      const view = this.engine.view()
      const entry = array + at * PARAM_BYTES
      ;[key, type, data, size, 0xffffffff].forEach((word, index) => { view.setUint32(entry + index * 4, word, true) })
    })
    return array
  }

  /** A pointer a call returned, which `free` releases when the scope ends. A null one is the call's failure. */
  own (call: string, pointer: number, free: (pointer: number) => unknown): number {
    if (pointer === 0) this.fail(call)
    this.#owned.push(() => { free(pointer >>> 0) })
    return pointer >>> 0
  }

  /** Throws unless the call returned 1. */
  ok (call: string, result: number): void {
    if (result !== 1) this.fail(call)
  }

  fail (call: string): never {
    throw new KeysFailure(call, this.engine.takeErrors())
  }

  /** `length` bytes written by a call into room of at most `room`, whose length it wrote into a `size_t`. */
  output (room: number, call: string, make: (out: number, length: number) => number): Uint8Array {
    const out = this.room(room)
    const length = this.word(room)
    this.ok(call, make(out, length))
    return this.engine.copy(out, this.read(length))
  }

  close (): void {
    for (const release of this.#owned.reverse()) release()
    for (const [pointer, length] of this.#rooms) {
      this.x.OPENSSL_cleanse!(pointer, length)
      this.x.free!(pointer)
    }
  }
}

export class KeysEngine extends ModuleMemory {
  constructor (readonly exports: KeysExports) {
    super(exports.memory)
    exports._initialize()
  }

  /** `use` with a scope that ends with it. */
  with<T> (use: (scope: Scope) => T): T {
    const scope = new Scope(this)
    try {
      return use(scope)
    } finally {
      scope.close()
    }
  }

  private cString (pointer: number): string {
    if (pointer === 0) return ''
    const heap = this.heap()
    let text = ''
    for (let at = pointer >>> 0; heap[at] !== 0; at++) text += String.fromCharCode(heap[at]!)
    return text
  }

  /** The errors the library has queued since it was last asked, oldest first. */
  takeErrors (): OpensslError[] {
    const errors: OpensslError[] = []
    for (let code = this.exports.ERR_get_error!(); code !== 0; code = this.exports.ERR_get_error!()) {
      errors.push({ code: code >>> 0, library: this.cString(this.exports.ERR_lib_error_string!(code)), reason: this.cString(this.exports.ERR_reason_error_string!(code)) })
    }
    return errors
  }
}

let compiled: WebAssembly.Module | undefined
let engine: KeysEngine | undefined

/** An instance of its own, for a call whose memory is not to be kept: a module's memory never shrinks. */
export function freshKeysEngine (): KeysEngine {
  compiled ??= new WebAssembly.Module(inflatedModule(KEYS_ENGINE_DEFLATED_BASE64) as unknown as BufferSource)
  let memory: WebAssembly.Memory | undefined
  const exports = new WebAssembly.Instance(compiled, importsFor(() => memory!)).exports as unknown as KeysExports
  memory = exports.memory
  return new KeysEngine(exports)
}

/** The page's engine, instantiated at its first use. */
export function keysEngine (): KeysEngine {
  engine ??= freshKeysEngine()
  return engine
}
