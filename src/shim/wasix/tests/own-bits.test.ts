// The bits number 1000000 of `orivon_32v1.syscall` answers. Two things that take one bit would each be told that the host
// has them when it has the other, and a program would call what is not there: README.md holds the one table of them.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { OWN_BITS, linuxOwn } from '../kernel/calls/linux-own.js'
import type { Call } from '../kernel/types.js'

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const table = readme.slice(readme.indexOf('| Bit |')).split('\n\n', 1)[0] ?? ''
const rows = [...table.matchAll(/^\| (\d+) \| (.*) \|$/gm)].map(([, bit, what]) => ({ bit: Number(bit), what: what ?? '' }))
const never = rows.filter(({ what }) => what.includes('never answered'))

/** What is wrong with a list of bits: none may be given twice, and each is one bit. */
function faults (bits: readonly number[]): string[] {
  return bits.flatMap((bit, index) => [
    ...(bits.indexOf(bit) === index ? [] : [`${String(bit)} is given twice`]),
    ...(bit > 0 && (bit & (bit - 1)) === 0 ? [] : [`${String(bit)} is not one bit`])
  ])
}

describe('the bits a program asks the host for', () => {
  it('are each given once, in the table and in the host', () => {
    expect(rows.length).toBeGreaterThan(0)
    expect(faults(rows.map(({ bit }) => bit))).toEqual([])
    expect(faults(Object.values(OWN_BITS))).toEqual([])
    expect(faults([1, 16, 16, 6])).toEqual(['16 is given twice', '6 is not one bit'])
  })

  it('are all in the table, which says of the others that this host never answers them', () => {
    expect(never.map(({ bit }) => bit)).toEqual([8, 16])
    expect(rows.filter((row) => !never.includes(row)).map(({ bit }) => bit)).toEqual(Object.values(OWN_BITS))
  })

  it('are what the host answers, and no other', () => {
    const answer = linuxOwn[1_000_000]?.({} as Call, 0n, 0n, 0n, 0n, 0n, 0n)
    expect(answer).toBe(rows.filter((row) => !never.includes(row)).reduce((sum, { bit }) => sum + bit, 0))
  })
})
