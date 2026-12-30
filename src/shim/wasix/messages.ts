// What the kernel's Worker and a guest's Worker post to each other. Everything a running program asks for goes over its
// channel (channel.ts); messages start a guest, ring the kernel, and say how a guest ended.

import type { LinkEntry } from './guest/dynamic/log.js'
import type { ShippedNames } from './shipped-names.js'
import type { Tab } from './tab-share.js'
import type { ModuleInfo, ThreadInfo } from './module-info.js'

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
  /** The stack's frames and what goes with them, as guest/saved.ts writes them. */
  readonly frames: Uint8Array
}

/** A library a process has loaded, as every one of its threads must place it. */
export interface PlacedLibrary {
  readonly handle: number
  readonly path: string
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
  readonly memoryBase: number
  readonly tableBase: number
  readonly preload?: boolean | undefined
}

/** A library on its way to a thread. */
export interface SentLibrary extends Omit<PlacedLibrary, 'info'> {
  readonly info: ThreadInfo
}

export interface RunMessage {
  readonly type: 'run'
  readonly module: WebAssembly.Module
  readonly info: ThreadInfo
  readonly memory: WebAssembly.Memory
  /** The family's arena, for a program that has it (arena/layout.ts). */
  readonly arena?: WebAssembly.Memory | undefined
  readonly channel: SharedArrayBuffer
  readonly pid: number
  readonly tid: number
  readonly entry: Entry
  readonly libraries: readonly SentLibrary[]
  /** What the other threads of a program without libraries did to its function table before this one began (guest/dynamic/log.ts). */
  readonly record: readonly LinkEntry[]
  /** Four i64, one for each clock id: what `clock_time_set` added to that clock, shared by the threads of the process; and a fifth, when the computer started (clock-words.ts). */
  readonly clockOffsets: SharedArrayBuffer
  /** The latest time told by any thread of the family (latest-time.ts). */
  readonly clockLatest?: SharedArrayBuffer | undefined
  /** The program's table of processor time (cpu-time.ts), and this thread's row in it. */
  readonly cpuTimes: SharedArrayBuffer
  readonly cpuSlot: number
  /** What this program's threads read by themselves (shared-reads.ts): the block that says which descriptors, and the bytes of the files. */
  readonly reads?: SharedArrayBuffer | undefined
  readonly files?: readonly Uint8Array[] | undefined
  /** Every name the site ships (shipped-names.ts), and the folders of which the kernel alone says what is not there. */
  readonly shipped?: ShippedNames['shape'] | undefined
  readonly programFolders?: readonly string[] | undefined
  /** Whether what the thread was told of names still holds (names-known.ts). */
  readonly names?: ArrayBufferLike | undefined
  /** The family's count of posted writes. */
  readonly writes?: SharedArrayBuffer | undefined
  /** The memory the kernel keeps copies of the program's own files in, which grows. */
  readonly copies?: SharedArrayBuffer | undefined
  /** Where the thread counts the stacks of its contexts (tab-share.ts). */
  readonly tab?: Tab | undefined
  /** One i32: how many of them this Worker holds. */
  readonly stacks?: SharedArrayBuffer | undefined
  /** Set where the kernel has no `Atomics.waitAsync`: each call is then told with a message too. */
  readonly ringByMessage?: boolean
}

/** A start as the thread's own parts read it. */
export interface Run extends Omit<RunMessage, 'info' | 'libraries'> {
  readonly info: ModuleInfo
  readonly libraries: readonly PlacedLibrary[]
}

export type ToGuest =
  | RunMessage
  /** The memory of a program that has ended is to be collected (kernel/reclaim.ts), `now` before the next message is read. */
  | { readonly type: 'collect', readonly now: boolean }
  /** The lock the Worker is to hold for as long as it runs (kernel/launch.ts). */
  | { readonly type: 'hold', readonly name: string }

export type FromGuest =
  /** The Worker's script has loaded. */
  | { readonly type: 'ready' }
  /** It has asked for the lock it was told of. */
  | { readonly type: 'holds' }
  /** A call is written in the channel of the program this Worker runs. */
  | { readonly type: 'call' }
  /** The program trapped, and a handler of its own is about to run, which may end it by the same signal: then this says where. */
  | { readonly type: 'fault', readonly message: string, readonly stack: string }
  /** A line for the console, which the kernel says with its own: a thread's Worker has a console nobody may be looking at. */
  | { readonly type: 'note', readonly text: string }
  /**
   * The program has left the Worker, which may run another. `trap` is set when it did not leave by returning or by a call that ends it, `unused` when
   * the thread was over before anything of it ran.
   */
  | { readonly type: 'idle', readonly unused?: true, readonly trap?: { readonly message: string, readonly stack: string, readonly signal?: number } }

/** A guest's Worker as the kernel uses it: a Web Worker, or what stands for one in a test. */
export interface GuestWorker {
  onmessage: ((event: { readonly data: FromGuest }) => void) | null
  onerror: ((event: { readonly message?: string, preventDefault?: () => void }) => void) | null
  postMessage (message: ToGuest): void
  terminate (): void
  /** Once it was ended, where that can be told: resolves when it is gone, and its memory with it. */
  ended?: Promise<void> | undefined
}
