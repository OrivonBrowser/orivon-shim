// The types of the functions a module's element segments put in its table: what a call through a pointer can meet in a
// program that neither loads libraries nor makes closures.

import { MalformedModule, type ModuleInfo, MOST_ITEMS, Reader } from './module-info.js'
import { SECTION, type Section, sections, Unknown } from './wasm-code.js'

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

/** Where a plain segment begins, or undefined for a place that is worked out. */
function plainOffset (reader: Reader): number | undefined {
  const from = reader.at
  if (reader.byte() === 0x41) {
    const at = reader.unsigned()
    // The number is signed, by bit 6 of its last byte: no table reaches where a negative one is.
    const negative = ((reader.bytes[reader.at - 1] as number) & 0x40) !== 0
    if (reader.byte() === END && !negative) return at
  }
  reader.at = from
  expression(reader)
  return undefined
}

/**
 * ModuleInfo's `table`: what each slot holds as the program starts. Undefined where a segment's place or kind is one this does not
 * read, or the program loads libraries.
 */
export function placedFunctions (bytes: Uint8Array, info: ModuleInfo): Int32Array | undefined {
  if (info.dynamic !== undefined) return undefined
  try {
    const found = sections(bytes).find((entry) => entry.id === SECTION.ELEMENT)
    if (found === undefined) return undefined
    const reader = new Reader(bytes, found.body, found.end)
    const slots: number[] = []
    for (let left = reader.unsigned(); left > 0; left--) {
      const flags = reader.unsigned()
      if (flags !== 0 && flags !== 4) return undefined
      const at = plainOffset(reader)
      const count = reader.unsigned()
      if (at === undefined || at + count > MOST_ITEMS) return undefined
      while (slots.length < at * 2) slots.push(-1)
      for (let slot = at; slot < at + count; slot++) {
        const index = flags === 0 ? reader.unsigned() : expression(reader)
        slots[slot * 2] = index ?? -1
        slots[slot * 2 + 1] = index === undefined ? -1 : info.functions[index] ?? -1
      }
    }
    return Int32Array.from(slots)
  } catch (error) {
    if (error instanceof Unknown || error instanceof MalformedModule) return undefined
    throw error
  }
}

/** The type indices in the table, or undefined where more may come to stand in it than the module says. */
export function tableTypes (bytes: Uint8Array, info: ModuleInfo, all: readonly Section[]): ReadonlySet<number> | undefined {
  // A library brings types of its own, and a closure and installed code have ones made while the program runs.
  if (info.dynamic !== undefined || info.imports.some((entry) => entry.name.startsWith('closure_') || entry.name === 'code_install' || entry.name === 'code_keep')) return undefined
  const found = all.find((entry) => entry.id === SECTION.ELEMENT)
  if (found === undefined) return undefined
  return new Set(functionsOf(bytes, found).map((index) => info.functions[index] as number))
}
