// `dlsym` in a program linked statically, which loads no library: it finds what the program itself exports
// (`--export-dynamic`). A function needs a table slot, and a pointer one thread is given is called by others, so every
// thread places the same functions in the same order before it runs.

import { HEADER_NAMES } from '../dynamic/header-names.js'
import type { Guest } from '../types.js'
import { tableOf } from './functions.js'

/**
 * `most`: the table's length as it was linked. `placed`: each exported function's slot, past that. `own`: the linker's
 * slots, looked for at the first `dlsym`.
 */
interface Slots { readonly most: number, readonly placed: ReadonlyMap<Function, number>, own?: ReadonlyMap<Function, number> }

const slots = new WeakMap<Guest, Slots>()

/** Puts every exported function into the table, where the program calls `dlsym` and was linked so that the table grows. */
export function placeStaticExports (guest: Guest): void {
  if (!guest.run.info.imports.some((entry) => entry.kind === 'function' && entry.name === 'dlsym')) return
  const table = tableOf(guest)
  if (table === undefined) return
  const most = table.length
  const placed = new Map<Function, number>()
  // Which of them has a slot already is not asked here: reading a table of tens of thousands costs every thread tens of
  // milliseconds, and most threads never call `dlsym`.
  const functions = new Set(guest.run.info.exports.map((entry) => guest.instance.exports[entry.name]).filter((value) => typeof value === 'function'))
  try {
    let slot = functions.size === 0 ? 0 : table.grow(functions.size)
    for (const fn of functions) {
      table.set(slot, fn)
      placed.set(fn, slot++)
    }
  } catch (error) {
    // A table that may not grow: only what the program itself takes the address of has a slot.
    if (!(error instanceof RangeError)) throw error
  }
  slots.set(guest, { most, placed })
}

/** The slot of an exported function: the one the program's own pointers to it name, where it takes its address. */
export function staticSlotOf (guest: Guest, fn: Function): number | undefined {
  const found = slots.get(guest)
  const table = tableOf(guest)
  if (found === undefined || table === undefined) return undefined
  if (found.own === undefined) {
    const own = new Map<Function, number>()
    for (let slot = 1; slot < found.most; slot++) {
      const held = table.get(slot) as Function | null
      if (held !== null && !own.has(held)) own.set(held, slot)
    }
    found.own = own
  }
  return found.own.get(fn) ?? found.placed.get(fn)
}

/** The address `dlsym` gives for `name`: a function's slot, or where its data lies. Undefined where nothing is exported so. */
export function staticSymbol (guest: Guest, name: string): number | undefined {
  const { exports } = guest.instance
  const linked = HEADER_NAMES.get(name)
  const value = (linked === undefined ? undefined : exports[linked]) ?? exports[name]
  if (typeof value === 'function') return staticSlotOf(guest, value)
  if (value instanceof guest.wasm.Global && typeof value.value === 'number') return value.value
  return undefined
}
