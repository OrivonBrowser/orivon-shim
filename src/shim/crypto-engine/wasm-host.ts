// What the two OpenSSL modules of this folder share as hosts: the WASI calls the library asks for, the generated
// module's bytes, and the room in a module's memory that a call borrows. A view of that memory is taken again after
// every call into the module, because a call may grow the memory and detach the old buffer.

import { inflateRaw } from 'pako'

/** `__WASI_ERRNO_BADF`: the library has no file to open, read or write here. */
const BADF = 8

export function importsFor (memoryOf: () => WebAssembly.Memory): WebAssembly.Imports {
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
        throw new Error(`the crypto engine stopped itself with exit code ${String(code)}`)
      }
    }
  }
}

/** A generated module's bytes: its base64 text, decoded and inflated. */
export function inflatedModule (base64: string): Uint8Array {
  const text = atob(base64)
  const deflated = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) deflated[i] = text.charCodeAt(i)
  return inflateRaw(deflated)
}

/** A module's memory, as the classes over each module read it. */
export class ModuleMemory {
  #heap: Uint8Array | undefined
  #view: DataView | undefined

  constructor (readonly memory: WebAssembly.Memory) {}

  /** The memory as bytes. Taken again after a call into the module: a call may grow the memory. */
  heap (): Uint8Array {
    const { buffer } = this.memory
    if (this.#heap === undefined || this.#heap.buffer !== buffer) this.#heap = new Uint8Array(buffer)
    return this.#heap
  }

  view (): DataView {
    const { buffer } = this.memory
    if (this.#view === undefined || this.#view.buffer !== buffer) this.#view = new DataView(buffer)
    return this.#view
  }

  copy (pointer: number, length: number): Uint8Array {
    return this.heap().slice(pointer, pointer + length)
  }
}
