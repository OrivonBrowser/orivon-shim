// Functions made while the program runs, and calls whose types are known only then. A closure is a table slot holding a
// function made for its type (trampoline.ts). It needs a table that can grow and the stack pointer: a program with
// libraries has both, and one linked statically exports both when it asks for them (the C library's linker does, where
// libffi is linked). The rest are told it is not supported, as by Wasmer.

import { forgetCasts } from '../casts.js'
import type { ClosureDescription, Guest, LocalFamily } from '../types.js'
import { closureModule, instantiateClosure, signatureKey, type Signature } from '../trampoline.js'
import type { ScalarKind } from '../wasm-writer.js'
import { closureRecordOf, growsTable } from './closure-record.js'
import { closureSlotsOf } from './closure-slots.js'
import { dynamicCallFunctions } from './dynamic-call.js'
import { Errno } from './errnos.js'
import { linkOf, signaturesOf, stackPointerOf, tableOf } from './functions.js'
import { VALUE_TYPES } from './value-types.js'

/** The most values a WebAssembly function may take or return. */
const MOST_VALUES = 1000

const modules = new WeakMap<Guest, Map<string, WebAssembly.Module>>()

/** Puts the closure into this thread's table: what a preparing thread does, and every other thread of the program. */
export function applyClosure (guest: Guest, slot: number, description: ClosureDescription): number {
  const table = tableOf(guest)
  const pointer = stackPointerOf(guest)
  if (table === undefined || pointer === undefined) return Errno.NOTSUP
  if (guest.run.info.dynamic === undefined) closureRecordOf(guest).reach(slot + 1)
  if (slot >= table.length) return Errno.INVAL
  const type: Signature = { parameters: description.parameters, results: description.results }
  const link = linkOf(guest, table)
  let compiled = modules.get(guest)
  if (compiled === undefined) modules.set(guest, compiled = new Map())
  let module = compiled.get(signatureKey(type))
  if (module === undefined) compiled.set(signatureKey(type), module = new guest.wasm.Module(closureModule(link, type) as unknown as ArrayBuffer))
  const fn = instantiateClosure(link, module, pointer, description)
  // The slot may have held a function of another type, which the caches of its type would still say.
  forgetCasts(table)
  table.set(slot, fn)
  signaturesOf(guest).note(fn, type)
  return Errno.SUCCESS
}

export const closuresFunctions: LocalFamily = (guest) => {
  const dynamic = guest.run.info.dynamic !== undefined
  const exported = (name: string): boolean => guest.instance.exports[name] !== undefined
  const linked = (): boolean => dynamic || (exported('__indirect_function_table') && exported('__stack_pointer'))
  // A program with libraries has its own session for the threads to agree through (dynamic/index.ts).
  if (!dynamic && growsTable(guest)) {
    guest.onLibraries = () => { closureRecordOf(guest).attend() }
    guest.publishClosure = (...args) => closureRecordOf(guest).publish('$dl_closure', ...args)
    guest.publishClear = (slots) => closureRecordOf(guest).clear(slots)
    guest.publishClosureFree = (slot) => closureRecordOf(guest).publish('$dl_closure_free', slot)
  }
  // What another thread of the program prepared, put into this one's table.
  guest.onClosure = (slot, description) => {
    closureSlotsOf(guest).note(slot)
    applyClosure(guest, slot, description)
  }
  guest.onClosuresClear = (slots) => {
    const table = tableOf(guest)
    if (table === undefined) return
    for (const slot of slots) if (slot < table.length) table.set(slot, null)
  }
  guest.onClosureFree = (slot) => { closureSlotsOf(guest).free(slot) }

  const allocate = (at: number): number => {
    guest.attend()
    if (!linked()) return Errno.NOTSUP
    const slot = closureSlotsOf(guest).allocate()
    if (slot === undefined) return dynamic ? Errno.FAULT : Errno.NOTSUP
    try {
      const bytes = guest.memory.bytes(at >>> 0, 4)
      new DataView(bytes.buffer, bytes.byteOffset, 4).setUint32(0, slot, true)
    } catch {
      closureSlotsOf(guest).free(slot)
      return Errno.MEMVIOLATION
    }
    return Errno.SUCCESS
  }

  const free = (slot: number): number => {
    guest.attend()
    if (!linked()) return Errno.NOTSUP
    const slots = closureSlotsOf(guest)
    if (slots.owns(slot >>> 0)) {
      slots.free(slot >>> 0)
      return Errno.SUCCESS
    }
    // Another thread's, or no closure's at all: its owner is told, and a number past the table is nobody's.
    if (slot >>> 0 >= (dynamic ? tableOf(guest)?.length ?? 0 : closureRecordOf(guest).length)) return Errno.SUCCESS
    return guest.publishClosureFree?.(slot >>> 0) ?? Errno.SUCCESS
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
    return read.every((kind) => kind !== undefined) ? read : Errno.INVAL
  }

  const prepare = (backing: number, slot: number, argumentsAt: number, argumentCount: number, resultsAt: number, resultCount: number, environment: number): number => {
    guest.attend()
    if (!linked()) return Errno.NOTSUP
    const parameters = kinds(argumentsAt >>> 0, argumentCount >>> 0)
    if (typeof parameters === 'number') return parameters
    const results = kinds(resultsAt >>> 0, resultCount >>> 0)
    if (typeof results === 'number') return results
    const description: ClosureDescription = { backing: backing >>> 0, environment: environment | 0, parameters, results }
    const errno = applyClosure(guest, slot >>> 0, description)
    if (errno !== Errno.SUCCESS) return errno
    // A record that is full refuses it: other threads would not have the closure.
    return guest.publishClosure?.(slot >>> 0, description.backing, description.environment, argumentsAt, argumentCount, resultsAt, resultCount) ?? errno
  }

  return { closure_allocate: allocate, closure_free: free, closure_prepare: prepare, ...dynamicCallFunctions(guest) }
}
