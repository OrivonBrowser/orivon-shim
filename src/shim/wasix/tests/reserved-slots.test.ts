// When a thread's own table gets the slots the program reserved (guest/local/closure-record.ts, code.ts): not before it uses one.

import { describe, expect, it } from 'vitest'
import type { LinkEntry } from '../guest/dynamic/log.js'
import { codeFunctions } from '../guest/local/code.js'
import { closureRecordOf } from '../guest/local/closure-record.js'
import type { Guest } from '../guest/types.js'

/** `(module (import "e" "t" (table 0 funcref)) (func (type (func))) (elem (i32.const slot) 0))` */
const writes = (slot: number): number[] => [0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 2, 9, 1, 1, 101, 1, 116, 1, 0x70, 0, 0, 3, 2, 1, 0, 9, 7, 1, 0, 0x41, slot, 0x0b, 1, 0, 10, 4, 1, 2, 0, 0x0b]

/** A thread with a table of 10 that starts after 40 slots were reserved, and its own functions. */
function thread (): { table: WebAssembly.Table, guest: Guest, call: (name: string, ...args: number[]) => number } {
  const table = new WebAssembly.Table({ initial: 10, element: 'anyfunc' })
  const { buffer } = new WebAssembly.Memory({ initial: 1 })
  const guest = {
    run: { info: { imports: [], types: [], functions: [], dynamic: undefined }, libraries: [], memory: undefined, arena: undefined },
    table,
    wasm: WebAssembly,
    channel: { flags: 0 },
    rest: { left: () => {} },
    memory: { bytes: (at: number, length: number) => new Uint8Array(buffer, at, length) },
    left: false,
    level: () => {}
  } as unknown as Guest
  closureRecordOf(guest).start([{ op: 'slots', base: 10, count: 40 }] as unknown as LinkEntry[])
  const functions = codeFunctions(guest) as Record<string, (...args: number[]) => number>
  new Uint8Array(buffer).set(writes(45))
  return { table, guest, call: (name, ...args) => functions[name]!(...args) }
}

const nothing = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 4, 1, 2, 0, 0x0b]))).exports['f'] as Function

describe('slots a program reserved', () => {
  it('are not in the table of a thread that uses none, and are counted', () => {
    const { table, guest } = thread()
    expect(table.length).toBe(10)
    expect(closureRecordOf(guest).length).toBe(50)
  })

  it('come as far as they are named', () => {
    const { table, guest, call } = thread()
    table.set(1, nothing as never)
    expect(call('code_fill', 10, 5, 1)).toBe(0)
    expect(table.length).toBe(15)
    expect(table.get(14)).toBe(nothing)
    expect(closureRecordOf(guest).length).toBe(50)
    expect(call('code_fill', 49, 2, 1)).toBeLessThan(0)
  })

  it('come for a module that writes to them by itself', () => {
    const { table, call } = thread()
    expect(call('code_install', 0, writes(45).length, 0, 0, 0, 0)).toBe(0)
    expect(table.length).toBe(50)
    expect(typeof table.get(45)).toBe('function')
  })
})
