// Functions made while the program runs, and calls whose types are known only then. A closure is a table slot holding a
// function made for its type (trampoline.ts). Only a dynamically linked program has a table that can grow, so only there
// can a program allocate one: the rest are told it is not supported, as by Wasmer.

import type { ClosureDescription, ClosureStore, Guest, LocalFamily } from '../types.js'
import { sharedClosureStore, watchLibraries } from '../dynamic/shared.js'
import { closureModule, instantiateClosure, signatureKey, type Signature } from '../trampoline.js'
import type { ScalarKind } from '../wasm-writer.js'
import { dynamicCallFunctions, isKind, VALUE_TYPES } from './dynamic-call.js'
import { Errno } from './errnos.js'
import { addTypes, linkOf, signaturesOf, stackPointerOf, tableOf } from './functions.js'

/** The most values a WebAssembly function may take or return. */
const MOST_VALUES = 1000
/** Slots reserved at once: a table grows in one step for many closures. */
const BATCH = 100

/** Slots kept in this thread's table alone. */
class LocalClosureStore implements ClosureStore {
  readonly #guest: Guest
  readonly #used = new Map<number, boolean>()
  readonly #free: number[] = []

  constructor (guest: Guest) {
    this.#guest = guest
  }

  allocate (): number | undefined {
    let slot = this.#free.pop()
    if (slot === undefined) {
      const table = tableOf(this.#guest)
      if (table === undefined) return undefined
      try {
        slot = table.grow(BATCH)
      } catch {
        return undefined
      }
      for (let next = slot + 1; next < slot + BATCH; next++) {
        this.#used.set(next, false)
        this.#free.push(next)
      }
    }
    this.#used.set(slot, true)
    return slot
  }

  free (slot: number): void {
    if (this.#used.get(slot) !== true) return
    this.#used.set(slot, false)
    this.#free.push(slot)
  }

  has (slot: number): boolean {
    return this.#used.has(slot)
  }

  prepared (): void {}
}

const modules = new WeakMap<Guest, Map<string, WebAssembly.Module>>()

/** Puts the closure into this thread's table: what a preparing thread does, and every other thread of the program. */
export function applyClosure (guest: Guest, slot: number, description: ClosureDescription): number {
  const table = tableOf(guest)
  const pointer = stackPointerOf(guest)
  if (table === undefined || pointer === undefined) return Errno.NOTSUP
  if (slot >= table.length) return Errno.INVAL
  const type: Signature = { parameters: description.parameters, results: description.results }
  const link = linkOf(guest, table)
  let compiled = modules.get(guest)
  if (compiled === undefined) modules.set(guest, compiled = new Map())
  let module = compiled.get(signatureKey(type))
  if (module === undefined) compiled.set(signatureKey(type), module = new guest.wasm.Module(closureModule(link, type) as unknown as ArrayBuffer))
  const fn = instantiateClosure(link, module, pointer, description)
  table.set(slot, fn)
  signaturesOf(guest).note(fn, type)
  return Errno.SUCCESS
}

export const closuresFunctions: LocalFamily = (guest) => {
  const linked = guest.run.info.dynamic !== undefined
  if (linked) {
    // Every thread of a program that loads libraries has its own table, so its slots are recorded for all of them.
    guest.closureStore ??= sharedClosureStore(guest, applyClosure, new LocalClosureStore(guest))
    watchLibraries(guest, (info) => { addTypes(guest, info.types) })
  }
  const supported = (): ClosureStore | undefined => linked ? guest.closureStore : undefined

  const allocate = (at: number): number => {
    guest.attend()
    const store = supported()
    if (store === undefined) return Errno.NOTSUP
    const slot = store.allocate()
    if (slot === undefined) return Errno.FAULT
    try {
      const bytes = guest.memory.bytes(at >>> 0, 4)
      new DataView(bytes.buffer, bytes.byteOffset, 4).setUint32(0, slot, true)
    } catch {
      store.free(slot)
      return Errno.MEMVIOLATION
    }
    return Errno.SUCCESS
  }

  const free = (slot: number): number => {
    guest.attend()
    const store = supported()
    if (store === undefined) return Errno.NOTSUP
    store.free(slot >>> 0)
    return Errno.SUCCESS
  }

  const kinds = (at: number, count: number): ScalarKind[] | number => {
    if (count > MOST_VALUES) return Errno.INVAL
    let codes: Uint8Array
    try {
      codes = guest.memory.bytes(at, count).slice()
    } catch {
      return Errno.MEMVIOLATION
    }
    const read = Array.from(codes, (code) => VALUE_TYPES[code])
    return read.every(isKind) ? read : Errno.INVAL
  }

  const prepare = (backing: number, slot: number, argumentsAt: number, argumentCount: number, resultsAt: number, resultCount: number, environment: number): number => {
    guest.attend()
    const store = supported()
    if (store === undefined) return Errno.NOTSUP
    const parameters = kinds(argumentsAt >>> 0, argumentCount >>> 0)
    if (typeof parameters === 'number') return parameters
    const results = kinds(resultsAt >>> 0, resultCount >>> 0)
    if (typeof results === 'number') return results
    const description: ClosureDescription = { backing: backing >>> 0, environment: environment | 0, parameters, results }
    const errno = applyClosure(guest, slot >>> 0, description)
    if (errno === Errno.SUCCESS) store.prepared(slot >>> 0, description)
    return errno
  }

  return { closure_allocate: allocate, closure_free: free, closure_prepare: prepare, ...dynamicCallFunctions(guest) }
}
