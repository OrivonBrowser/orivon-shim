// The program's function table as the guest sees it: which function a slot holds, and what type it has. A function
// read from a table is a JavaScript object that says nothing of its type, so the type is found by trying each type the
// program's modules declare against it (trampoline.ts, makeProbe). A closure's type is known from its making.

import { isScalar, type Link, makeProbe, type Signature, signatureKey } from '../trampoline.js'
import type { FunctionType } from '../../module-info.js'
import type { Guest } from '../types.js'

export function tableOf (guest: Guest): WebAssembly.Table | undefined {
  return guest.table ?? guest.instance.exports.__indirect_function_table as WebAssembly.Table | undefined
}

export function stackPointerOf (guest: Guest): WebAssembly.Global | undefined {
  return guest.stackPointer ?? guest.instance.exports.__stack_pointer as WebAssembly.Global | undefined
}

export function linkOf (guest: Guest, table: WebAssembly.Table): Link {
  return { wasm: guest.wasm, memory: guest.run.memory, table }
}

export type Found =
  | { readonly state: 'found', readonly fn: Function, readonly type: Signature }
  /** The slot is past the end of the table, or there is no table. */
  | { readonly state: 'absent' }
  | { readonly state: 'empty' }
  /** A function with a type that names a reference, which has no bytes to hold. */
  | { readonly state: 'unknown' }

class Signatures {
  readonly #guest: Guest
  readonly #types = new Map<string, Signature>()
  readonly #known = new WeakMap<Function, Signature>()
  #probe: { readonly candidates: readonly Signature[], readonly of: (slot: number) => number } | undefined

  constructor (guest: Guest) {
    this.#guest = guest
    this.add(guest.run.info.types)
    for (const library of guest.run.libraries) this.add(library.info.types)
  }

  add (types: readonly FunctionType[]): void {
    for (const type of types) {
      if (!isScalar(type)) continue
      const key = signatureKey(type)
      if (this.#types.has(key)) continue
      this.#types.set(key, type)
      this.#probe = undefined
    }
  }

  note (fn: Function, type: Signature): void {
    this.#known.set(fn, type)
    this.add([type])
  }

  of (slot: number): Found {
    const table = tableOf(this.#guest)
    if (table === undefined || slot >= table.length) return { state: 'absent' }
    const fn = table.get(slot) as Function | null
    if (fn === null) return { state: 'empty' }
    const type = this.#known.get(fn) ?? this.#test(table, slot)
    if (type === undefined) return { state: 'unknown' }
    this.#known.set(fn, type)
    return { state: 'found', fn, type }
  }

  #test (table: WebAssembly.Table, slot: number): Signature | undefined {
    if (this.#probe === undefined) {
      const candidates = [...this.#types.values()]
      this.#probe = { candidates, of: makeProbe(linkOf(this.#guest, table), candidates) }
    }
    return this.#probe.candidates[this.#probe.of(slot)]
  }
}

const all = new WeakMap<Guest, Signatures>()

export function signaturesOf (guest: Guest): Signatures {
  let signatures = all.get(guest)
  if (signatures === undefined) all.set(guest, signatures = new Signatures(guest))
  return signatures
}

/** For whoever adds functions of new types to the table: a library's module types. */
export function addTypes (guest: Guest, types: readonly FunctionType[]): void {
  signaturesOf(guest).add(types)
}
