// The guest's own functions without a program around them: closures, which only a dynamically linked program may make,
// the types found for what a table slot holds, and a switch asked for by a signal handler.

import { describe, expect, it } from 'vitest'
import { jspiWebAssembly } from '../../wasi/tests/support/jspi.js'
import { GuestMemory } from '../../wasi/memory.js'
import { closuresFunctions } from '../guest/local/closures.js'
import { contextsFunctions } from '../guest/local/contexts.js'
import type { Guest } from '../guest/types.js'
import { functionType, imports, load, Op, store, writeModule } from '../guest/wasm-writer.js'
import type { FunctionType } from '../module-info.js'

const NOTSUP = 58
const INVAL = 28

type Fn = (...args: Array<number | bigint>) => number
const wasm = jspiWebAssembly
const THREE = ['i32', 'i32', 'i32'] as const

function fakeGuest (dynamic: boolean) {
  const memory = new wasm.Memory({ initial: 2, maximum: 32, shared: true })
  const table = new wasm.Table({ element: 'anyfunc', initial: 4 })
  const view = new GuestMemory()
  view.bind(memory)
  const stackPointer = new wasm.Global({ value: 'i32', mutable: true }, 65536)
  const guest = {
    wasm,
    memory: view,
    table,
    stackPointer,
    run: { memory, libraries: [], info: { types: [], imports: [], dynamic: dynamic ? {} : undefined } },
    instance: { exports: {} },
    attend: () => {},
    onSignals: () => {}
  } as unknown as Guest
  const put = (slot: number, parameters: Parameters<typeof functionType>[0], results: Parameters<typeof functionType>[1], code: number[]): void => {
    const bytes = writeModule({
      types: [functionType(parameters, results)],
      imports: [imports.memory('env', 'memory', true)],
      body: { type: 0, locals: [], code },
      exportName: 'f'
    })
    const made = new wasm.Instance(new wasm.Module(bytes as unknown as ArrayBuffer), { env: { memory } })
    table.set(slot, made.exports.f as never)
  }
  const declare = (...types: FunctionType[]): void => { (guest.run.info.types as FunctionType[]).push(...types) }
  return { guest, memory, table, stackPointer, put, declare }
}

const functions = (guest: Guest): Record<string, Fn> => ({ ...closuresFunctions(guest) }) as unknown as Record<string, Fn>
const bytes = (memory: WebAssembly.Memory, at: number, length: number): Uint8Array => new Uint8Array(memory.buffer, at, length)

// void backing(values, results, environment): results[0] = values[0] + *environment
const ADD = [Op.LOCAL_GET, 1, Op.LOCAL_GET, 0, ...load('i32', 0), Op.LOCAL_GET, 2, ...load('i32', 0), Op.I32_ADD, ...store('i32', 0)]
// void backing(values, results, environment): copies 20 bytes from values to results
const COPY = [Op.LOCAL_GET, 1, Op.LOCAL_GET, 0, Op.I32_CONST, 20, 0xfc, 0x0a, 0, 0]

describe('closures', () => {
  it('are refused to a program that is not dynamically linked, as by Wasmer', () => {
    const { guest } = fakeGuest(false)
    const call = functions(guest)
    expect(call.closure_allocate!(100)).toBe(NOTSUP)
    expect(call.closure_free!(0)).toBe(NOTSUP)
    expect(call.closure_prepare!(0, 0, 0, 0, 0, 0, 0)).toBe(NOTSUP)
  })

  it('call their backing function with their arguments and their environment', () => {
    const { guest, memory, table, stackPointer, put } = fakeGuest(true)
    const call = functions(guest)
    put(1, [...THREE], [], ADD)
    expect(call.closure_allocate!(100)).toBe(0)
    const slot = new DataView(memory.buffer).getUint32(100, true)
    bytes(memory, 200, 1).set([0]) // i32
    new DataView(memory.buffer).setInt32(300, 40, true)
    expect(call.closure_prepare!(1, slot, 200, 1, 200, 1, 300)).toBe(0)
    expect((table.get(slot) as Fn)(2)).toBe(42)
    expect(stackPointer.value).toBe(65536)
    // reflect_signature says it may change, being a closure.
    expect(call.reflect_signature!(slot, 500, 4, 504, 4, 508)).toBe(0)
    expect([...bytes(memory, 508, 6)]).toEqual([0, 0, 1, 0, 1, 0])
    // A slot that was allocated but never prepared holds nothing.
    expect(call.closure_allocate!(104)).toBe(0)
    expect(call.reflect_signature!(new DataView(memory.buffer).getUint32(104, true), 500, 4, 504, 4, 508)).toBe(INVAL)
    expect(call.closure_free!(slot)).toBe(0)
  })

  it('keep every bit of a float and a 128-bit vector through call_dynamic', () => {
    const { guest, memory, put } = fakeGuest(true)
    const call = functions(guest)
    put(1, [...THREE], [], COPY)
    call.closure_allocate!(100)
    const slot = new DataView(memory.buffer).getUint32(100, true)
    bytes(memory, 200, 2).set([2, 4]) // f32, v128
    expect(call.closure_prepare!(1, slot, 200, 2, 200, 2, 0)).toBe(0)
    const given = Uint8Array.from({ length: 20 }, (_, index) => index + 1)
    given.set([0x01, 0x00, 0xa0, 0x7f]) // a signalling NaN with a payload
    bytes(memory, 1000, 20).set(given)
    expect(call.call_dynamic!(slot, 1000, 20, 1100, 20, 1)).toBe(0)
    expect([...bytes(memory, 1100, 20)]).toEqual([...given])
    expect(call.call_dynamic!(slot, 1000, 19, 1100, 20, 1)).toBe(INVAL)
  })

  it('are told apart from a function of another type that takes as many values', () => {
    const { guest, memory, put, declare } = fakeGuest(true)
    const call = functions(guest)
    put(1, ['i32'], ['i32'], [Op.LOCAL_GET, 0])
    put(2, ['i64'], ['i64'], [Op.LOCAL_GET, 0])
    declare({ parameters: ['i32'], results: ['i32'] }, { parameters: ['i64'], results: ['i64'] })
    const typeOf = (slot: number): number => {
      expect(call.reflect_signature!(slot, 500, 4, 504, 4, 508)).toBe(0)
      return bytes(memory, 500, 1)[0]!
    }
    expect([typeOf(1), typeOf(2)]).toEqual([0, 1])
  })
})

describe('a switch asked for while a signal handler runs', () => {
  it('is refused, since that handler was entered from JavaScript', () => {
    const { guest, put, memory, declare } = fakeGuest(false)
    put(1, [], [], [])
    declare({ parameters: [], results: [] })
    let asked: number | undefined
    let switching: Fn
    guest.onSignals = () => { asked = switching(1n) }
    const contexts = { ...contextsFunctions(guest) } as unknown as { context_create: Fn }
    // The plain function, not the Suspending object, is what a JavaScript caller can reach.
    const plain = contextsFunctions({ ...guest, wasm: { ...wasm, Suspending: undefined } } as unknown as Guest) as unknown as { context_switch: Fn }
    switching = plain.context_switch
    expect(contexts.context_create(100, 1)).toBe(0)
    expect(new DataView(memory.buffer).getBigUint64(100, true)).toBe(1n)
    guest.onSignals([2])
    expect(asked).toBe(NOTSUP)
  })
})
