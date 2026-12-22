// What one thread has done to the libraries of its program, as every other thread must repeat it: the kernel keeps the
// entries in order, and a thread that applies them all, in order, has the same libraries at the same places and the same
// functions at the same table slots.

export interface Placed {
  readonly handle: number
  /** The path the library was found at. */
  readonly path: string
  readonly memoryBase: number
  readonly tableBase: number
}

export type LinkEntry =
  /** Libraries loaded together, needed ones first. The first entry of a program is what its main module needs. */
  | { readonly op: 'load', readonly libraries: readonly Placed[] }
  /** A function's address was taken by name (`dlsym`): it has a table slot. */
  | { readonly op: 'symbol', readonly handle: number, readonly name: string }
  /** Table slots were taken for something other than a library (closures). */
  | { readonly op: 'slots', readonly count: number, readonly closures: boolean }
  /** A function was made in a slot: every thread makes its own. `null` once a later entry for the slot replaced it. */
  | { readonly op: 'closure', readonly slot: number, readonly description: unknown }
  | null

/** A library to place: found and read by the kernel, not yet in any thread's instance. */
export interface Planned {
  readonly handle: number
  readonly path: string
}

export interface LoadPlan {
  /** The handle the call asked for; 0 when it only loads what the main module needs. */
  readonly root: number
  readonly libraries: readonly Planned[]
}

/** `__WASI_DL_FLAGS_NOLOAD`. */
export const RTLD_NOLOAD = 1 << 3

/** The handle of the main program, as `dlopen(NULL)` answers it. */
export const MAIN_HANDLE = 1
