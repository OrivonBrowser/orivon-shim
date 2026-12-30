// The sections that name instructions by their place, in a module whose instructions a rewriter moved (code-metadata.ts).
// Each module here is written from instructions whose places are counted as they are put down, and what is read back is the
// instruction at each place: a section left as it was names something else.

import { describe, expect, it } from 'vitest'
import { addArena } from '../arena/rewrite.js'
import { addNullChecks } from '../arena/null-checks.js'
import { followMemoryGrowth } from '../memory-bounds.js'
import { Reader } from '../module-info.js'
import { joined, leb, SECTION, sections } from '../wasm-code.js'

const BR_IF = 0x0d
const HINTS = 'metadata.code.branch_hint'
const section = (id: number, ...parts: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array => {
  const body = joined(parts)
  return joined([[id, ...leb(body.length)], body])
}
const text = (value: string): number[] => [...leb(value.length), ...new TextEncoder().encode(value)]

const ADD = [0x20, 0, 0x20, 1, 0xfe, 0x1e, 2, 0, 0x1a] // i32.atomic.rmw.add, drop
const FILL = [0x20, 0, 0x41, 1, 0x41, 4, 0xfc, 11, 0]
const STORE = [0x20, 0, 0x20, 1, 0x36, 2, 0]
/** A branch out of the function, never or always taken; the last byte but one begins it. */
const BRANCH = [0x20, 1, BR_IF, 0]

/** `(func (param i32 i32))`s of these pieces over an imported shared memory, with a hint of `1 + how many came before` for each BRANCH. */
function moduleOf (name: string, bodies: ReadonlyArray<ReadonlyArray<readonly number[]>>): Uint8Array {
  let count = 0
  const functions: number[][] = []
  const code = bodies.map((pieces, index) => {
    const body: number[] = [1, 1, 0x7f]
    const places: number[] = []
    for (const piece of pieces) {
      if (piece === BRANCH) places.push(...leb(body.length + 2), 1, ++count)
      body.push(...piece)
    }
    body.push(0x0b)
    // One imported function comes before them.
    if (places.length > 0) functions.push([...leb(index + 1), ...leb(pieces.filter((piece) => piece === BRANCH).length), ...places])
    return [...leb(body.length), ...body]
  })
  return joined([
    [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    section(SECTION.TYPE, [1, 0x60, 2, 0x7f, 0x7f, 0]),
    section(SECTION.IMPORT, [2], text('e'), text('f'), [0, 0], text('e'), text('m'), [2, 3, 1, 0x80, 0x80, 4]),
    section(SECTION.FUNCTION, leb(bodies.length), bodies.map(() => 0)),
    section(SECTION.EXPORT, [1], text('last'), [0, ...leb(bodies.length)]),
    section(SECTION.CUSTOM, text(name), leb(functions.length), ...functions),
    section(SECTION.CODE, leb(bodies.length), ...code),
    section(SECTION.CUSTOM, text('other'), [9, 9, 9])
  ])
}

/** For each place the section names: its function, what it says, and the instruction there. Undefined with no such section. */
function read (bytes: Uint8Array, name: string): Array<{ of: number, says: number, there: number }> | undefined {
  const all = sections(bytes)
  const code = all.find(({ id }) => id === SECTION.CODE)
  const starts: number[] = []
  const bodies = new Reader(bytes, code?.body ?? 0, code?.end ?? 0)
  for (let left = bodies.unsigned(); left > 0; left--) { const size = bodies.unsigned(); starts.push(bodies.at); bodies.at += size }
  for (const { id, body, end } of all) {
    if (id !== SECTION.CUSTOM) continue
    const reader = new Reader(bytes, body, end)
    if (reader.name() !== name) continue
    return reader.list(() => {
      const of = reader.unsigned()
      return reader.list(() => {
        const place = reader.unsigned()
        expect(reader.byte()).toBe(1)
        return { of, says: reader.byte(), there: bytes[(starts[of - 1] as number) + place] as number }
      })
    }).flat()
  }
  return undefined
}

const many = (count: number, piece: readonly number[]): Array<readonly number[]> => Array.from({ length: count }, () => piece)
const BODIES = [[BRANCH, ADD, BRANCH, FILL, STORE, BRANCH], [BRANCH, BRANCH], [ADD, ...many(60, FILL), BRANCH, STORE, ADD, BRANCH], [STORE], [BRANCH, STORE, BRANCH]]
const WANTED = [1, 1, 1, 2, 2, 3, 3, 5, 5].map((of, index) => ({ of, says: index + 1, there: BR_IF }))

describe('what is said of an instruction by its place', () => {
  const bytes = moduleOf(HINTS, BODIES)
  it('names the branches as the module is written', () => {
    expect(new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>)).toBeDefined()
    expect(read(bytes, HINTS)).toEqual(WANTED)
  })

  it.each([
    ['its growth is followed', followMemoryGrowth],
    ['it reaches the arena', addArena],
    ['it reaches the arena through helpers', (made: Uint8Array) => addArena(made, 'helper')],
    ['both', (made: Uint8Array) => followMemoryGrowth(addArena(made))]
  ])('moves with it where %s', (_, rewrite) => {
    const changed = rewrite(bytes)
    expect(changed.length).not.toBe(bytes.length)
    expect(read(changed, HINTS)).toEqual(WANTED)
    expect(sections(changed).at(-1)).toMatchObject({ id: SECTION.CUSTOM })
    expect(new WebAssembly.Module(changed as Uint8Array<ArrayBuffer>)).toBeDefined()
  })

  it('moves in any section of the family', () => {
    const name = 'metadata.code.instr_freq'
    expect(read(followMemoryGrowth(moduleOf(name, BODIES)), name)).toEqual(WANTED)
  })

  it('goes where it cannot be read, or the rewriter does not say what it moved', () => {
    const cut = joined([bytes])
    const hints = sections(cut).find(({ id }) => id === SECTION.CUSTOM)
    // More functions than the section holds.
    cut[(hints?.body ?? 0) + 1 + HINTS.length] = 100
    expect(read(followMemoryGrowth(cut), HINTS)).toBeUndefined()
    expect(read(addNullChecks(bytes), HINTS)).toBeUndefined()
  })
})
