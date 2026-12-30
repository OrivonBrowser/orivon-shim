// Calling a function of the table with its arguments and results in memory, and saying what type it has.

import { direct } from '../direct.js'
import { State } from '../asyncify.js'
import { reentrant, stackState, switcher, unwinding } from '../reentry.js'
import type { Guest, ImportFunction } from '../types.js'
import { byteLength, type CallArguments, callThrough, makeCaller, type Signature, signatureKey, SIZE } from '../trampoline.js'
import type { ScalarKind } from '../wasm-writer.js'
import { closureSlotsOf } from './closure-slots.js'
import { Errno } from './errnos.js'
import { linkOf, signaturesOf, stackPointerOf, tableOf } from './functions.js'
import { VALUE_TYPES } from './value-types.js'

const align = (bytes: number): number => Math.ceil(bytes / 16) * 16

/** Zeros for a value the caller did not give, as Wasmer fills in when it is not strict. */
function readValues (guest: Guest, type: Signature, from: number, length: number, strict: boolean): Uint8Array | number {
  const values = new Uint8Array(byteLength(type.parameters))
  let read = 0
  let at = 0
  for (const kind of type.parameters) {
    const size = SIZE[kind]
    if (read + size <= length) {
      try {
        values.set(guest.memory.bytes(from + read, size), at)
      } catch {
        return Errno.MEMVIOLATION
      }
      read += size
    } else if (strict) return Errno.INVAL
    at += size
  }
  return strict && read !== length ? Errno.INVAL : values
}

function writeResults (guest: Guest, type: Signature, from: number, to: number, length: number, strict: boolean): number {
  let written = 0
  let at = 0
  for (const kind of type.results) {
    const size = SIZE[kind]
    if (written + size <= length) {
      try {
        guest.memory.bytes(to + written, size).set(guest.memory.bytes(from + at, size))
      } catch {
        return Errno.MEMVIOLATION
      }
      written += size
    }
    at += size
  }
  return strict && written !== length ? Errno.INVAL : Errno.SUCCESS
}

export function dynamicCallFunctions (guest: Guest): { call_dynamic: ImportFunction | object, reflect_signature: ImportFunction } {
  const numbers = new Map<string, number>()
  const types: Signature[] = []
  const { wasm } = guest
  const callers = new wasm.Table({ element: 'anyfunc', initial: 0 })
  const word = (): WebAssembly.Global => new wasm.Global({ value: 'i32', mutable: true }, 0)
  const [valuesAt, resultsAt, before] = [word(), word(), word()]

  const callerOf = (table: WebAssembly.Table, type: Signature): number => {
    const key = signatureKey(type)
    let caller = numbers.get(key)
    if (caller === undefined) {
      const made = makeCaller(linkOf(guest, table), type)
      caller = callers.grow(1)
      callers.set(caller, made as unknown as null)
      types[caller] = type
      numbers.set(key, caller)
    }
    return caller
  }

  /** What `callThrough` is told of a call that is not made. */
  const refused = (errno: number): number => -1 - errno

  const prepare = (...[slot, values, valuesLength, , , strict]: CallArguments): number => {
    // While a stack is rewound the program's handlers must not run: the flags are taken at its next call.
    if (switcher(guest)?.state() !== State.REWINDING) guest.attend()
    // A handler that unwound the stack: nothing is called now, and this is made again once the stack is back.
    if (unwinding(guest)) {
      const frame = stackState(guest).handlers.at(-1)
      if (frame !== undefined) frame.again = true
      return refused(Errno.SUCCESS)
    }
    const table = tableOf(guest)
    const pointer = stackPointerOf(guest)
    if (table === undefined || pointer === undefined) return refused(Errno.NOTSUP)
    const found = signaturesOf(guest).of(slot >>> 0)
    if (found.state !== 'found') return refused(Errno.INVAL)
    const { type } = found
    const packed = readValues(guest, type, values >>> 0, valuesLength >>> 0, strict !== 0)
    if (typeof packed === 'number') return refused(packed)
    // The arguments and results lie below the stack pointer, which is moved down past them for the call.
    const current = pointer.value as number
    const at = (current - align(packed.length) - align(byteLength(type.results))) & ~15
    try {
      guest.memory.bytes(at, packed.length).set(packed)
    } catch {
      return refused(Errno.MEMVIOLATION)
    }
    const caller = callerOf(table, type)
    // Made again during a rewind, the pointer is the deepest one the stack had, not the one to give back.
    const state = stackState(guest)
    before.value = state.passing ?? current
    state.passing = undefined
    pointer.value = valuesAt.value = at
    resultsAt.value = at + align(packed.length)
    return caller
  }

  // Not come to where the callee throws: whatever catches an exception sets the stack pointer itself.
  const finish = (caller: number, from: number, results: number, resultsLength: number, strict: number, pointer: number): number => {
    let answer: number = Errno.SUCCESS
    // A stack that asyncify is unwinding left no results; the rewind makes this call again.
    if (unwinding(guest)) stackState(guest).handlers.push({ signals: [], result: undefined, through: pointer })
    else answer = writeResults(guest, types[caller] as Signature, from, results >>> 0, resultsLength >>> 0, strict !== 0)
    ;(stackPointerOf(guest) as WebAssembly.Global).value = pointer
    return answer
  }

  const { info } = guest.run
  // A library may ask for it where the program does not.
  const asked = info.dynamic !== undefined || info.imports.some((entry) => entry.name === 'call_dynamic')
  const import_: Function = !asked ? () => Errno.NOTSUP : callThrough(wasm, { prepare: reentrant(guest, prepare as ImportFunction), finish, callers, valuesAt, resultsAt, before })
  direct.add(import_)

  const reflect = (slot: number, argumentsAt: number, argumentsRoom: number, resultsAt: number, resultsRoom: number, info: number): number => {
    guest.attend()
    if (tableOf(guest) === undefined) return Errno.NOTSUP
    const index = slot >>> 0
    const found = signaturesOf(guest).of(index)
    const type = found.state === 'found' ? found.type : undefined
    // What a slot holds stays, unless it is a closure or past the end, where the table may grow.
    const cacheable = found.state !== 'absent' && !closureSlotsOf(guest).has(index)
    try {
      const bytes = guest.memory.bytes(info >>> 0, 6)
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
      view.setUint8(0, cacheable ? 1 : 0)
      view.setUint16(2, type?.parameters.length ?? 0, true)
      view.setUint16(4, type?.results.length ?? 0, true)
      if (type === undefined) return Errno.INVAL
      if (type.parameters.length > (argumentsRoom & 0xffff) || type.results.length > (resultsRoom & 0xffff)) return Errno.OVERFLOW
      guest.memory.bytes(argumentsAt >>> 0, type.parameters.length).set(type.parameters.map((kind) => VALUE_TYPES.indexOf(kind)))
      guest.memory.bytes(resultsAt >>> 0, type.results.length).set(type.results.map((kind) => VALUE_TYPES.indexOf(kind)))
      return Errno.SUCCESS
    } catch {
      return Errno.MEMVIOLATION
    }
  }

  return {
    call_dynamic: import_,
    reflect_signature: reflect
  }
}
