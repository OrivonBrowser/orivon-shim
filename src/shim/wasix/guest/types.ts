// What the parts of a guest share. A guest is a Worker that runs one thread of a program: it builds the program's
// imports, instantiates its module over the shared memory, and calls its entry. A function that needs nobody else (a
// clock, a random number, a futex, a stack switch) is answered here; every other one is a call to the kernel.

import type { CpuTimes } from '../cpu-time.js'
import type { GuestMemory } from '../../wasi/memory.js'
import type { AnyCallName, GuestOnlyName } from '../abi.js'
import type { GuestChannel } from '../channel.js'
import type { Entry, Run } from '../messages.js'
import type { Session } from './dynamic/session.js'
import type { LibraryEntry } from './dynamic/log.js'
import type { ScalarKind } from './wasm-writer.js'

export type ImportFunction = (...args: never[]) => unknown
/** The functions one part answers without the kernel, by the name a program imports them under. */
export type LocalFamily = (guest: Guest) => Readonly<Partial<Record<AnyCallName | GuestOnlyName, ImportFunction | object>>>

/** A function made at run time: what it calls, with what, and its type. */
export interface ClosureDescription {
  readonly backing: number
  readonly environment: number
  readonly parameters: readonly ScalarKind[]
  readonly results: readonly ScalarKind[]
}

export interface Guest {
  readonly run: Run
  readonly channel: GuestChannel
  /** The program's processor time (cpu-time.ts); this thread's row is `run.cpuSlot`. */
  readonly cpu: CpuTimes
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
  attend (deliver?: (guest: Guest, signals: readonly number[]) => void): void
  /**
   * Repeats what other threads did to the function table and the libraries, and nothing else: no handler runs. Before a slot is taken
   * to hold nothing, as the thread that filled it waited for nobody.
   */
  level (): void
  /**
   * Leaves the program for good, past any handler of its own: a WebAssembly trap, because a program's `catch_all` catches a
   * JavaScript exception thrown through it and never a trap.
   */
  end (): never
  /** Set by the part that answers it; called by `attend`. */
  onSignals: (signals: readonly number[]) => void
  /** Whether a call goes on that a handler interrupted, by what the C library counted before it (HandlerFrame.goesOn). */
  goesOn?: (before: number | null) => boolean
  /** Set by the part that runs signal handlers: the signal that ends the program when it now exits with `code`. */
  endedBy?: (code: number) => number | undefined
  onLibraries: () => void
  /**
   * The function table and the stack pointer of a program that imports them rather than exporting them (a dynamically
   * linked main program), set by whoever links it. Undefined where the instance exports its own.
   */
  table?: WebAssembly.Table
  stackPointer?: WebAssembly.Global
  /** For a program that loads libraries: a symbol of it or of one of them, and the tag they all throw C++ exceptions with. */
  lookup?: (name: string) => unknown
  cppTag?: object
  /** Called after each module of such a program is instantiated, before its constructors run. */
  onPlaced?: () => void
  /** The modules placed so far, the program among them, and those it made itself (local/code.ts). */
  modules?: number
  /** With `stackPointer`: the lowest byte of the first thread's stack. */
  stackLow?: number
  /** Above zero while a library's constructors run, called by the host. */
  constructing: number
  /** Puts a closure another thread prepared into this one's table. */
  onClosure?: (slot: number, closure: ClosureDescription) => void
  /** Another thread freed a closure slot: the thread that reserved it may hand it out again. */
  onClosureFree?: (slot: number) => void
  /** Readies a program linked statically to open libraries; undefined where it is not linked for it (local/static-libraries.ts). */
  libraries?: () => Session | undefined
  /** Repeats what another thread did to the libraries of a program linked statically (local/static-libraries.ts). */
  onLibrary?: (entry: LibraryEntry) => void
  /** Records a closure this thread prepared, for every other thread; the types are read from the program's memory. */
  publishClosure?: (slot: number, backing: number, environment: number, argumentsAt: number, argumentCount: number, resultsAt: number, resultCount: number) => number
  /** Says that this thread gives up closure slots it reserved; answers how long the record is with that. */
  publishClear?: (slots: readonly number[]) => number
  /** Another thread gave up closure slots. */
  onClosuresClear?: (slots: readonly number[]) => void
  /** Records that this thread freed a slot it did not reserve, for the one that did. */
  publishClosureFree?: (slot: number) => number
  /**
   * Set by a function that unwound the program's stack (`fork`, `setjmp`, `longjmp`): what to do once the entry function has
   * returned with its frames saved. The entry is called once more after it, to rewind.
   */
  onUnwound: (() => void | Promise<void>) | undefined
  /** Set by the part that unwinds stacks: puts a saved stack back before the entry of a copied program is called. */
  onRewind: ((entry: Extract<Entry, { readonly kind: 'rewind' }>) => (() => Promise<unknown>) | undefined) | undefined
  /** Ends the program for something the host threw, which a program's `catch_all` would otherwise take. */
  abort (error: unknown): never
  /** What `abort` was given. */
  readonly failure: unknown
  /** True once `end` has been called, so what it threw is expected. */
  readonly left: boolean
}
