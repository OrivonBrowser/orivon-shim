// What the parts of a guest share. A guest is a Worker that runs one thread of a program: it builds the program's
// imports, instantiates its module over the shared memory, and calls its entry. A function that needs nobody else (a
// clock, a random number, a futex, a stack switch) is answered here; every other one is a call to the kernel.

import type { GuestMemory } from '../../wasi/memory.js'
import type { AnyCallName } from '../abi.js'
import type { GuestChannel } from '../channel.js'
import type { Entry, RunMessage } from '../messages.js'
import type { ScalarKind } from './wasm-writer.js'

export type ImportFunction = (...args: never[]) => unknown
/** The functions one part answers without the kernel, by the name a program imports them under. */
export type LocalFamily = (guest: Guest) => Readonly<Partial<Record<AnyCallName, ImportFunction | object>>>

/**
 * The table slots that are closures. Every thread of a program has its own table, so a program with several needs one
 * store that lays them out alike and tells each thread what a slot holds (local/closures.ts, `applyClosure`).
 */
export interface ClosureStore {
  /** A free slot, growing the table when there is none; undefined when the table cannot grow. */
  allocate(): number | undefined
  /** Makes a slot reusable. A slot that is not an allocated closure is left as it is. */
  free(slot: number): void
  /** Whether the slot is one set aside for closures, used or not. */
  has(slot: number): boolean
  /** Told after a closure is prepared, so the other threads can prepare theirs. */
  prepared(slot: number, closure: ClosureDescription): void
}

export interface ClosureDescription {
  readonly backing: number
  readonly environment: number
  readonly parameters: readonly ScalarKind[]
  readonly results: readonly ScalarKind[]
}

export interface Guest {
  readonly run: RunMessage
  readonly channel: GuestChannel
  readonly memory: GuestMemory
  /** The namespace the program is instantiated with. */
  readonly wasm: typeof WebAssembly
  /** Set once the module is instantiated, before its entry runs. */
  instance: WebAssembly.Instance
  /**
   * Makes a kernel call and answers its errno. Before it returns, attends to what the kernel has flagged: it runs the
   * program's signal handlers, brings its libraries level, or ends the program (and then never returns).
   */
  call (name: AnyCallName, ...args: ReadonlyArray<number | bigint>): number
  /** Attends to the flags without a call: after a futex wait, and before a wait begins. */
  attend (): void
  /**
   * Leaves the program for good, past any handler of its own: a WebAssembly trap, because a program's `catch_all` catches a
   * JavaScript exception thrown through it and never a trap.
   */
  end (): never
  /** Set by the part that answers it; called by `attend`. */
  onSignals: (signals: readonly number[]) => void
  onLibraries: () => void
  /**
   * The function table and the stack pointer of a program that imports them rather than exporting them (a dynamically
   * linked main program), set by whoever links it. Undefined where the instance exports its own.
   */
  table?: WebAssembly.Table
  stackPointer?: WebAssembly.Global
  /** How closures are shared between the threads of one program. Undefined keeps them in this thread's table. */
  closureStore?: ClosureStore
  /**
   * Set by a function that unwound the program's stack (`fork`, `setjmp`, `longjmp`): what to do once the entry function has
   * returned with its frames saved. It answers how to go on: `again` calls the entry once more to rewind, `left` ends here.
   */
  onUnwound: (() => 'again' | 'left') | undefined
  /** Set by the part that unwinds stacks: puts a saved stack back before the entry of a copied program is called. */
  onRewind: ((entry: Extract<Entry, { readonly kind: 'rewind' }>) => void) | undefined
  /** True once `end` has been called, so what it threw is expected. */
  readonly left: boolean
}
