// What the kernel's Worker and a guest's Worker post to each other. Everything a running program asks for goes over its
// channel (channel.ts); messages start a guest, ring the kernel, and say how a guest ended.

import type { ModuleInfo } from './module-info.js'

/** Where a guest begins. */
export type Entry =
  /** The program's `_start`. */
  | { readonly kind: 'main' }
  /** `wasi_thread_start(tid, start)`. */
  | { readonly kind: 'thread', readonly start: number }
  /** A copy of a running program: `entry` is called again with its stack put back, and the call it stopped in answers `value`. */
  | { readonly kind: 'rewind', readonly entry: Entry, readonly stack: SavedStack, readonly value: number }

/** A stack that asyncify unwound: everything needed to go on from there, in this memory or in a copy of it. */
export interface SavedStack {
  /** The program's stack in memory from the stack pointer up, or undefined when the memory already holds it. */
  readonly memory: Uint8Array | undefined
  /** What asyncify wrote while it unwound. */
  readonly frames: Uint8Array
  /** The exported globals that change, by name: the stack pointer, the base of thread-local storage. */
  readonly globals: Readonly<Record<string, number | bigint>>
}

/** A library a process has loaded, as every one of its threads must place it. */
export interface PlacedLibrary {
  readonly handle: number
  readonly path: string
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
  readonly memoryBase: number
  readonly tableBase: number
}

export interface RunMessage {
  readonly type: 'run'
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
  readonly memory: WebAssembly.Memory
  readonly channel: SharedArrayBuffer
  readonly pid: number
  readonly tid: number
  readonly entry: Entry
  readonly libraries: readonly PlacedLibrary[]
  /** Four i64, one for each clock id: what `clock_time_set` added to that clock, shared by the threads of the process. */
  readonly clockOffsets: SharedArrayBuffer
  /** When the program started, in milliseconds since the epoch: what its processor-time clock counts from. */
  readonly startedAt: number
  /** Set where the kernel has no `Atomics.waitAsync`: each call is then told with a message too. */
  readonly ringByMessage?: boolean
}

export type ToGuest = RunMessage

export type FromGuest =
  /** The Worker's script has loaded. */
  | { readonly type: 'ready' }
  /** A call is written in the channel of the program this Worker runs. */
  | { readonly type: 'call' }
  /** The program has left the Worker, which may run another. `trap` is set when it did not leave by returning or by a call that ends it. */
  | { readonly type: 'idle', readonly trap?: { readonly message: string, readonly stack: string } }

/** A guest's Worker as the kernel uses it: a Web Worker, or what stands for one in a test. */
export interface GuestWorker {
  onmessage: ((event: { readonly data: FromGuest }) => void) | null
  onerror: ((event: { readonly message?: string, preventDefault?: () => void }) => void) | null
  postMessage (message: ToGuest): void
  terminate (): void
}
