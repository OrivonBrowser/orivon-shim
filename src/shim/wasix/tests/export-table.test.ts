// A program of many exports is compiled with one table in their place (export-table.ts), and every name is still found.

import { describe, expect, it } from 'vitest'
import { exportByTable, withNames } from '../export-table.js'
import { readModuleInfo } from '../module-info.js'
import { leb } from '../wasm-code.js'

const COUNT = 400
const name = (text: string): number[] => [text.length, ...new TextEncoder().encode(text)]
const section = (id: number, content: number[]): number[] => [id, ...leb(content.length), ...content]

/** `count` functions that answer their own number, exported as `f<n>`, and the first as `_start` too; with a table of its own or none. */
function program (count: number, table: boolean): Uint8Array {
  const each = Array.from({ length: count }, (_, index) => index)
  return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 0, 1, 0x7f]),
    ...section(3, [...leb(count), ...each.map(() => 0)]),
    ...(table ? section(4, [1, 0x70, 0, 2]) : []),
    ...section(7, [...leb(count + 1), ...name('_start'), 0, 0, ...each.flatMap((index) => [...name(`f${index}`), 0, ...leb(index)])]),
    ...(table ? section(9, [1, 0, 0x41, 0, 0x0b, 1, 1]) : []),
    ...section(10, [...leb(count), ...each.flatMap((index) => { const body = [0, 0x41, index & 63, 0x0b]; return [body.length, ...body] })])])
}

function made (count: number, table: boolean): { plain: WebAssembly.Instance, named: WebAssembly.Instance, bytes: Uint8Array, own: Uint8Array } {
  const own = program(count, table)
  const info = readModuleInfo(own)
  const bytes = exportByTable(own, info)
  const plain = new WebAssembly.Instance(new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>))
  return { plain, named: withNames(plain, info), bytes, own }
}

describe('a module of many exported functions', () => {
  it.each([true, false])('has them in a table and under their names (a table of its own: %s)', (table) => {
    const { plain, named } = made(COUNT, table)
    expect(Object.keys(plain.exports).sort()).toEqual(['__orivon_exports', '_start'])
    const exports = named.exports as Record<string, () => number>
    expect([0, 7, 63, 399].map((index) => exports[`f${index}`]!())).toEqual([0, 7, 63, 399 & 63])
    // One function is one object, however it is reached.
    expect(exports.f0).toBe(exports._start)
    expect(exports.f9).toBe(exports.f9)
    expect([exports.nothing, exports.__nothing, exports.constructor, exports.toString]).toEqual([undefined, undefined, undefined, undefined])
    expect('f3' in exports && !('f400' in exports)).toBe(true)
    expect(Object.values(exports).filter((value) => typeof value === 'function')).toHaveLength(COUNT + 1)
    expect(Object.entries(exports).find(([, value]) => value === exports.f200)?.[0]).toBe('f200')
  })

  it('is left as it came where they are few', () => {
    const { bytes, own, plain, named } = made(100, true)
    expect(bytes).toBe(own)
    expect(named).toBe(plain)
  })
})
