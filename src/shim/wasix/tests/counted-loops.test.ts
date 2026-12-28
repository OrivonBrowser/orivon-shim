import { describe, expect, it } from 'vitest'
import { Loops } from '../counted-loops.js'

const OP = { BLOCK: 0x02, LOOP: 0x03, END: 0x0b, BR_IF: 0x0d, GET: 0x20, SET: 0x21, CONST: 0x41, ADD: 0x6a, NE: 0x47 } as const
const COUNTER = 0
const TARGET = 3

/** The loop's own tail: step the counter by 1, go round while it is not TARGET. */
const step = [[OP.GET, COUNTER], [OP.CONST, 1], [OP.ADD], [OP.SET, COUNTER]] as const
const round = [[OP.GET, COUNTER], [OP.CONST, TARGET], [OP.NE], [OP.BR_IF, 0]] as const

/** How many loops of the code must look for signals. */
function asking (body: ReadonlyArray<readonly [number, number?]>): number {
  const loops = new Loops()
  const code: ReadonlyArray<readonly [number, number?]> = [[OP.LOOP], ...body, [OP.END]]
  code.forEach(([op, value = 0], at) => { loops.step(op, value, at, op === OP.BR_IF ? [value] : undefined) })
  return loops.sorted().length
}

describe('which loops only count', () => {
  it('takes a counter stepped each round for one', () => {
    expect(asking([...step, ...round])).toBe(0)
  })

  it('asks a loop that steps its counter inside a block, where a round may pass it by', () => {
    expect(asking([[OP.BLOCK], [OP.BR_IF, 0], ...step, [OP.END], ...round])).toBe(1)
  })

  it('asks a loop that sets a local from another one, read anew each round, plus a constant', () => {
    const value = 1
    const next = 2
    expect(asking([[OP.GET, value], [OP.CONST, 8], [OP.ADD], [OP.SET, next], [OP.GET, next], [OP.CONST, TARGET], [OP.NE], [OP.BR_IF, 0]])).toBe(1)
  })

  it('asks a loop that also sets its counter elsewhere', () => {
    expect(asking([[OP.BLOCK], [OP.CONST, 0], [OP.SET, COUNTER], [OP.END], ...step, ...round])).toBe(1)
  })
})
