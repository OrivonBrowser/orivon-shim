// The types of the functions a module's element segments put in its table: what a call through a pointer can meet in a
// program that neither loads libraries nor makes closures.

import { type ModuleInfo, Reader } from './module-info.js'
import { SECTION, type Section, Unknown } from './wasm-code.js'

const END = 0x0b
const REF_FUNC = 0xd2

/** A constant expression: the function a `ref.func` in it names, if it is one. */
function expression (reader: Reader): number | undefined {
  let found: number | undefined
  for (;;) {
    const op = reader.byte()
    if (op === END) return found
    if (op === REF_FUNC) found = reader.unsigned()
    // i32.const, global.get and ref.null take one number; the extended-constant operators none.
    else if (op === 0x41 || op === 0x23 || op === 0xd0) reader.skipLeb()
    else if (op < 0x6a || op > 0x6c) throw new Unknown()
  }
}

/** The indices of the functions the segments hold. */
function functionsOf (bytes: Uint8Array, found: Section): number[] {
  const reader = new Reader(bytes, found.body, found.end)
  const functions: number[] = []
  for (let left = reader.unsigned(); left > 0; left--) {
    const flags = reader.unsigned()
    if (flags > 7) throw new Unknown()
    // Bit 0: passive or declared; bit 1: names a table (active) or is declared; bit 2: expressions, not indices.
    const active = (flags & 1) === 0
    if (active && (flags & 2) !== 0) reader.skipLeb()
    if (active) expression(reader)
    // The kind of element, or its type, is written by all but the plainest form.
    if ((flags & 3) !== 0) reader.skipLeb()
    for (let count = reader.unsigned(); count > 0; count--) {
      const index = (flags & 4) === 0 ? reader.unsigned() : expression(reader)
      if (index !== undefined) functions.push(index)
    }
  }
  return functions
}

/** The type indices in the table, or undefined where more may come to stand in it than the module says. */
export function tableTypes (bytes: Uint8Array, info: ModuleInfo, all: readonly Section[]): ReadonlySet<number> | undefined {
  // A library brings types of its own, and a closure has one made while the program runs.
  if (info.dynamic !== undefined || info.imports.some((entry) => entry.name.startsWith('closure_'))) return undefined
  const found = all.find((entry) => entry.id === SECTION.ELEMENT)
  if (found === undefined) return undefined
  return new Set(functionsOf(bytes, found).map((index) => info.functions[index] as number))
}
