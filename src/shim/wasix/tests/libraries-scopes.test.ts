// Where a library's names are looked for, what stays when one is closed, the places a closed one leaves, and the rewriting that lets
// another module's function take the place of a library's own.

import { describe, expect, it } from 'vitest'
import { packed, type LinkEntry } from '../guest/dynamic/log.js'
import { Ranges } from '../guest/dynamic/ranges.js'
import { Scopes } from '../guest/dynamic/scopes.js'
import { INTERPOSED, interposable } from '../interposed.js'
import { readModuleInfo } from '../module-info.js'

const PROGRAM = 1
const lib = (handle: number, ...needs: number[]): { handle: number, needs: number[] } => ({ handle, needs })

describe('the scopes of a program\'s libraries', () => {
  it('has what is open to all before the library and what it needs, breadth first', () => {
    const scopes = new Scopes()
    scopes.start([lib(3), lib(2, 3)], [2])
    scopes.add([lib(6), lib(5, 6), lib(7), lib(4, 5, 7)], { root: 4, global: false })
    expect(scopes.order(PROGRAM)).toEqual([1, 2, 3])
    expect(scopes.order(6)).toEqual([1, 2, 3, 4, 5, 7, 6])
    expect(scopes.group(5)).toEqual([5, 6])
    scopes.add([lib(8)], { root: 8, global: false })
    expect(scopes.order(8)).toEqual([1, 2, 3, 8])
    scopes.open(5)
    expect(scopes.isOpen(5)).toBe(true)
    expect(scopes.isOpen(4)).toBe(false)
    expect(scopes.order(8)).toEqual([1, 2, 3, 5, 6, 8])
  })

  it('turns the two round for RTLD_DEEPBIND, and has LD_PRELOAD before the program', () => {
    const scopes = new Scopes()
    scopes.start([{ handle: 2, needs: [], preload: true }, lib(3)], [3])
    scopes.add([lib(5), lib(4, 5)], { root: 4, global: false, deep: true })
    expect(scopes.order(PROGRAM)).toEqual([2, 1, 3])
    expect(scopes.order(4)).toEqual([4, 5, 2, 1, 3])
  })

  it('keeps what an open library needs or found a name in', () => {
    const scopes = new Scopes()
    scopes.start([lib(2)], [2])
    scopes.add([lib(4), lib(3, 4)], { root: 3, global: false })
    scopes.add([lib(5)], { root: 5, global: true })
    scopes.add([lib(6)], { root: 6, global: false })
    const uses = (handle: number): number[] => handle === 6 ? [5] : []
    expect([...scopes.kept([6], uses)].sort()).toEqual([1, 2, 5, 6])
    scopes.delete(new Set([3, 4]))
    expect(scopes.order(6)).toEqual([1, 2, 5, 6])
    // A forked child's own.
    const copy = new Scopes(scopes)
    copy.delete(new Set([5]))
    expect(scopes.order(6)).toEqual([1, 2, 5, 6])
  })
})

describe('the places closed libraries leave', () => {
  it('are joined where they meet, and given from the smallest run that holds as many', () => {
    const ranges = new Ranges()
    ranges.give(100, 10)
    ranges.give(120, 5)
    ranges.give(110, 10)
    ranges.give(200, 8)
    expect(ranges.list(9)).toEqual([[100, 25], [200, 8]])
    expect(ranges.take(6)).toBe(200)
    expect(ranges.take(8, 8)).toBe(104)
    expect(ranges.take(40)).toBeUndefined()
    ranges.claim(101)
    expect(ranges.list(9)).toEqual([[100, 1], [102, 2], [112, 13], [206, 2]])
  })

  it('are told of in one entry however many there were', () => {
    const log: LinkEntry[] = [{ op: 'nothing', count: 1 }, { op: 'nothing', count: 1 }, { op: 'free', slot: 3 }, { op: 'nothing', count: 1 }]
    expect(packed(log)).toEqual([{ op: 'nothing', count: 2 }, { op: 'free', slot: 3 }, { op: 'nothing', count: 1 }])
    expect(packed(log, 1)[0]).toEqual({ op: 'nothing', count: 1 })
  })
})

const text = (value: string): number[] => [value.length, ...new TextEncoder().encode(value)]
const section = (id: number, ...body: number[]): number[] => [id, body.length, ...body]
/** `who (i32) -> i32` adds 1; `ask` and what `at` answers the slot of call it, the one directly and the other through a table. */
const library = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
  ...section(1, 1, 0x60, 1, 0x7f, 1, 0x7f),
  ...section(3, 3, 0, 0, 0),
  ...section(4, 1, 0x70, 0, 1),
  ...section(7, 3, ...text('who'), 0, 0, ...text('ask'), 0, 1, ...text('through'), 0, 2),
  ...section(9, 1, 0, 0x41, 0, 0x0b, 1, 0),
  ...section(10, 3, 7, 0, 0x20, 0, 0x41, 1, 0x6a, 0x0b, 6, 0, 0x20, 0, 0x10, 0, 0x0b, 9, 0, 0x20, 0, 0x41, 0, 0x11, 0, 0, 0x0b)
])

describe('a library whose function another module defines first', () => {
  it('calls the one it is given, and still exports its own', () => {
    const made = interposable(library, ['who'])
    expect(readModuleInfo(made).interposed).toEqual(['who'])
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(made as Uint8Array<ArrayBuffer>))
    const call = (name: string): number => (exports[name] as (value: number) => number)(5)
    ;(exports[INTERPOSED] as WebAssembly.Table).set(0, exports.who as unknown as null)
    expect([call('who'), call('ask'), call('through')]).toEqual([6, 6, 6])
    ;(exports[INTERPOSED] as WebAssembly.Table).set(0, new WebAssembly.Instance(new WebAssembly.Module(adding(32))).exports.f as unknown as null)
    expect([call('who'), call('ask'), call('through')]).toEqual([6, 37, 37])
  })

  it('stays as it came where no name is one of its own', () => {
    expect(interposable(library, [])).toBe(library)
    expect(interposable(library, ['nothing'])).toBe(library)
  })
})

/** A module whose `f` adds `amount`, below 64. */
function adding (amount: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, 1, 0x60, 1, 0x7f, 1, 0x7f), ...section(3, 1, 0), ...section(7, 1, ...text('f'), 0, 0),
    ...section(10, 1, 7, 0, 0x20, 0, 0x41, amount, 0x6a, 0x0b)])
}
