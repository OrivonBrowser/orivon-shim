// Calling a function of the table with its arguments and results in memory, and saying what type it has.

import { direct } from '../direct.js'
import { State } from '../asyncify.js'
import { reentrant, stackState, switcher, unwinding } from '../reentry.js'
import type { Guest, ImportFunction } from '../types.js'
import { byteLength, guardedImport, makeCaller, type Signature, signatureKey, SIZE } from '../trampoline.js'
import type { ScalarKind } from '../wasm-writer.js'
import { closureSlotsOf } from './closure-slots.js'
import { cannotSuspend } from './contexts.js'
import { Errno } from './errnos.js'
import { linkOf, signaturesOf, stackPointerOf, tableOf } from './functions.js'
import { VALUE_TYPES } from './value-types.js'

const align = (bytes: number): number => Math.ceil(bytes / 16) * 16

type Call = (slot: number, values: number, results: number) => void
type CallArguments = [slot: number, values: number, valuesLength: number, results: number, resultsLength: number, strict: number]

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
  const callers = new Map<string, Call>()
  const { Suspending, promising } = guest.wasm as unknown as {
    Suspending?: new (fn: (...args: never[]) => unknown) => object
    promising?: (fn: Call) => (...args: Parameters<Call>) => Promise<void>
  }
  const suspendable = Suspending !== undefined && promising !== undefined && guest.run.info.imports.some((entry) => entry.name === 'context_switch')

  const callerOf = (table: WebAssembly.Table, type: Signature): Call => {
    const key = signatureKey(type)
    let caller = callers.get(key)
    if (caller === undefined) callers.set(key, caller = makeCaller(linkOf(guest, table), type))
    return caller
  }

  // While a stack is rewound the program's handlers must not run: the flags are taken at its next call.
  const attend = (): void => {
    if (switcher(guest)?.state() !== State.REWINDING) guest.attend()
  }

  const call = (suspend: boolean, ...[slot, values, valuesLength, results, resultsLength, strict]: CallArguments): number | Promise<number> => {
    attend()
    // A handler that unwound the stack: nothing is called now, and this is made again once the stack is back.
    if (unwinding(guest)) {
      const frame = stackState(guest).handlers.at(-1)
      if (frame !== undefined) frame.again = true
      return Errno.SUCCESS
    }
    const table = tableOf(guest)
    const pointer = stackPointerOf(guest)
    if (table === undefined || pointer === undefined) return Errno.NOTSUP
    const found = signaturesOf(guest).of(slot >>> 0)
    if (found.state !== 'found') return Errno.INVAL
    const { type } = found
    const exact = strict !== 0
    const packed = readValues(guest, type, values >>> 0, valuesLength >>> 0, exact)
    if (typeof packed === 'number') return packed
    // The arguments and results lie below the stack pointer, which is moved down past them for the call.
    const current = pointer.value as number
    // Made again during a rewind, the pointer is the deepest one the stack had, not the one to give back.
    const state = stackState(guest)
    const before = state.passing ?? current
    state.passing = undefined
    const valuesAt = (current - align(packed.length) - align(byteLength(type.results))) & ~15
    const resultsAt = valuesAt + align(packed.length)
    try {
      guest.memory.bytes(valuesAt, packed.length).set(packed)
    } catch {
      return Errno.MEMVIOLATION
    }
    pointer.value = valuesAt
    const finish = (): number => {
      // A stack that asyncify is unwinding left no results; the rewind makes this call again.
      if (!unwinding(guest)) return writeResults(guest, type, resultsAt, results >>> 0, resultsLength >>> 0, exact)
      stackState(guest).handlers.push({ signals: [], result: undefined, through: before })
      return Errno.SUCCESS
    }
    const restore = (): void => { pointer.value = before }
    const caller = callerOf(table, type)
    // The function may switch contexts, which only a promising call allows. A call that failed leaves the pointer alone:
    // its context may have been destroyed turns ago, and whatever catches an exception sets the pointer itself.
    if (suspend) return (promising as NonNullable<typeof promising>)(caller)(slot >>> 0, valuesAt, resultsAt).then(() => { const answer = finish(); restore(); return answer })
    try {
      caller(slot >>> 0, valuesAt, resultsAt)
      return finish()
    } finally {
      restore()
    }
  }

  let import_: Function = (...args: CallArguments) => call(false, ...args)
  if (suspendable) {
    const ask = (...args: CallArguments): number => {
      attend()
      return cannotSuspend(guest) ? call(false, ...args) as number : -1
    }
    import_ = guardedImport(guest.wasm, Array<'i32'>(6).fill('i32'), reentrant(guest, ask as ImportFunction),
      new (Suspending as NonNullable<typeof Suspending>)((...args: CallArguments) => call(true, ...args)))
    direct.add(import_)
  }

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
