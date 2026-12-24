// What one thread has done to the libraries of its program, as every other thread must repeat it: the kernel keeps the
// entries in order, and a thread that applies them all, in order, has the same libraries at the same places and the same
// functions at the same table slots.

export interface Placed {
  readonly handle: number
  /** The path the library was found at. */
  readonly path: string
  readonly memoryBase: number
  readonly tableBase: number
  /** Named by LD_PRELOAD: its names are taken before the program's. */
  readonly preload?: boolean | undefined
  /** Opened without RTLD_GLOBAL: `dlsym` on the program's handle does not look in it. */
  readonly local?: boolean | undefined
}

export type LinkEntry =
  /** Libraries loaded together, needed ones first. The first entry of a program is what its main module needs. */
  | { readonly op: 'load', readonly libraries: readonly Placed[] }
  /** A library opened before without RTLD_GLOBAL was opened again with it. */
  | { readonly op: 'global', readonly handle: number }
  /** A function's address was taken by name (`dlsym`): it has a table slot. */
  | { readonly op: 'symbol', readonly handle: number, readonly name: string }
  /** Table slots were taken for something other than a library (a closure). */
  | { readonly op: 'slots', readonly count: number }
  /** A closure was prepared in a slot; the types are wasm_value_type_t numbers. */
  | { readonly op: 'closure', readonly slot: number, readonly backing: number, readonly environment: number, readonly parameters: readonly number[], readonly results: readonly number[] }
  /** A closure slot was freed by a thread that had not reserved it. */
  | { readonly op: 'free', readonly slot: number }
  /** An entry that a later one replaced. */
  | { readonly op: 'nothing' }

/** A library to place: found and read by the kernel, not yet in any thread's instance. */
export interface Planned {
  readonly handle: number
  readonly path: string
  readonly preload?: boolean | undefined
}

export interface LoadPlan {
  /** The handle the call asked for; 0 when it only loads what the main module needs. */
  readonly root: number
  readonly libraries: readonly Planned[]
}

/** `__WASI_DL_FLAGS_GLOBAL`. */
export const RTLD_GLOBAL = 1 << 2

/** `__WASI_DL_FLAGS_NOLOAD`. */
export const RTLD_NOLOAD = 1 << 3

/** The handle of the main program, as `dlopen(NULL)` answers it. */
export const MAIN_HANDLE = 1
