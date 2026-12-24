// What a program may ask about its own modules: which one an address is in, and the nearest name it exports below it.
// An address of a function is its slot in the table; any other address is a place in memory.

import { Symbol as Flags } from './module-symbols.js'
import type { PlacedModule } from './linker.js'

export interface Address {
  readonly handle: number
  readonly name: string
  /** Where that name is; 0 when no name is known for the address. */
  readonly address: number
}

/** Names the toolchain exports for its own use, which no C program declared. */
const internal = (name: string): boolean => name.startsWith('__') || name.startsWith('_initialize')

/** The name a C program knows a function by: the compiler renames `main`. */
const known = (name: string): string => name === '__main_argc_argv' || name === '__main_void' ? 'main' : name

export function functionAt (modules: readonly PlacedModule[], table: WebAssembly.Table, slot: number): Address | undefined {
  const fn = slot < table.length ? table.get(slot) as unknown : null
  if (typeof fn !== 'function') return undefined
  for (const module of modules) {
    for (const [name, value] of Object.entries(module.exports)) {
      if (value === fn && (!internal(name) || known(name) === 'main')) return { handle: module.handle, name: known(name), address: slot }
    }
  }
  const owner = modules.find((module) => slot >= module.tableBase && slot < module.tableBase + module.tableSize)
  return owner === undefined ? undefined : { handle: owner.handle, name: '', address: 0 }
}

export function dataAt (modules: readonly PlacedModule[], address: number): Address | undefined {
  const owner = modules.find((module) => address >= module.memoryBase && address < module.memoryBase + module.memorySize)
  if (owner === undefined) return undefined
  let best: Address = { handle: owner.handle, name: '', address: 0 }
  for (const [name, value] of Object.entries(owner.exports)) {
    if (!(value instanceof WebAssembly.Global) || internal(name) || (owner.symbols.flags(name) & Flags.TLS) !== 0) continue
    const at = (owner.memoryBase + (Number(value.value) >>> 0)) >>> 0
    if (at <= address && at >= best.address) best = { handle: owner.handle, name, address: at }
  }
  return best
}
