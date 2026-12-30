// What one thread has done to the libraries of its program, as every other thread must repeat it: the kernel keeps the
// entries in order, and a thread that applies them all, in order, has the same libraries at the same places and the same
// functions at the same table slots.

import type { Member, Opened } from './scopes.js'

export interface Placed extends Member {
  /** The path the library was found at. */
  readonly path: string
  /** Its bytes' digest. */
  readonly contents?: string | undefined
  readonly memoryBase: number
  readonly tableBase: number
}

/** A function whose address was taken: its slot, the module it is of, and which of that module's exports it is. */
export type TakenSlot = readonly [slot: number, handle: number, index: number]

export type LibraryEntry =
  /**
   * Libraries loaded together, needed ones first. The first of a program is what its main module needs, with `needs` its own list.
   */
  | { readonly op: 'load', readonly libraries: readonly Placed[], readonly needs?: readonly number[] | undefined } & Opened
  /** A library opened before without RTLD_GLOBAL was opened again with it. */
  | { readonly op: 'global', readonly handle: number }
  /** Functions whose addresses were taken by name (`dlsym`), or by a library; those of a library stand before the entry that loads it. */
  | { readonly op: 'functions', readonly slots: readonly TakenSlot[] }
  /** Libraries closed for the last time: their instances go, and their places are used again. */
  | { readonly op: 'unload', readonly handles: readonly number[], readonly tableEnd: number }

export type LinkEntry =
  | LibraryEntry
  /** Table slots were taken for something other than a library (a closure). */
  | { readonly op: 'slots', readonly base: number, readonly count: number }
  /** A closure was prepared in a slot; the types are wasm_value_type_t numbers. */
  | { readonly op: 'closure', readonly slot: number, readonly backing: number, readonly environment: number, readonly parameters: readonly number[], readonly results: readonly number[] }
  /** Closure slots whose thread will put others there once nobody holds the old ones. */
  | { readonly op: 'clear', readonly slots: readonly number[] }
  /** A closure slot was freed by a thread that had not reserved it. */
  | { readonly op: 'free', readonly slot: number }
  /** So many entries that later ones replaced, or that were of libraries that are gone. */
  | { readonly op: 'nothing', readonly count: number }

/** Entries as they are sent: what is nothing takes one, however long a run of it is. */
export function packed (log: readonly LinkEntry[], from = 0): LinkEntry[] {
  const out: LinkEntry[] = []
  for (let index = from; index < log.length; index++) {
    const entry = log[index] as LinkEntry
    const last = out.at(-1)
    if (entry.op === 'nothing' && last?.op === 'nothing') out[out.length - 1] = { op: 'nothing', count: last.count + entry.count }
    else out.push(entry)
  }
  return out
}

/** How many entries of the record this one stands for. */
export const entriesOf = (entry: LinkEntry): number => entry.op === 'nothing' ? entry.count : 1

/** A library to place: found and read by the kernel, not yet in any thread's instance. */
export interface Planned extends Member {
  readonly path: string
  readonly contents?: string | undefined
  /** Where a closed library left room for it. */
  readonly memoryBase?: number | undefined
  readonly tableBase?: number | undefined
}

export interface LoadPlan extends Opened {
  readonly libraries: readonly Planned[]
  /** What the main module needs, in the plan of a program that starts. */
  readonly needs?: readonly number[] | undefined
  /** Runs of table slots that nobody has. */
  readonly slots: ReadonlyArray<readonly [number, number]>
  /** How long the table is in the thread that has the longest: what is new begins there. */
  readonly tableEnd: number
  /** RTLD_NOW: every function it calls has a definition, or it does not open. */
  readonly now?: boolean | undefined
}

/** `__WASI_DL_FLAGS_NOW`. */
export const RTLD_NOW = 1 << 1

/** `__WASI_DL_FLAGS_GLOBAL`. */
export const RTLD_GLOBAL = 1 << 2

/** `__WASI_DL_FLAGS_NOLOAD`. */
export const RTLD_NOLOAD = 1 << 3

/** `__WASI_DL_FLAGS_NODELETE` and `__WASI_DL_FLAGS_DEEPBIND`. */
export const RTLD_NODELETE = 1 << 4
export const RTLD_DEEPBIND = 1 << 5

/** The handle of the main program, as `dlopen(NULL)` answers it. */
export const MAIN_HANDLE = 1
