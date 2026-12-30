// The looks asked for ahead of a program that goes through a folder (kernel/vfs/stat-ahead.ts).

import { describe, expect, it } from 'vitest'
import { StatAhead } from '../kernel/vfs/stat-ahead.js'

const settle = async (): Promise<void> => { for (let turn = 0; turn < 400; turn++) await Promise.resolve() }

/** A folder of `listed`, and what was asked of it. */
function site (listed: readonly string[] | undefined) {
  const looks: string[] = []
  const known = new Set<string>()
  let [listings, underway, most] = [0, 0, 0]
  const ahead = new StatAhead({
    names: async () => { listings++; return listed },
    known: (path) => known.has(path),
    look: async (path) => {
      looks.push(path)
      most = Math.max(most, ++underway)
      await Promise.resolve()
      underway--
      known.add(path)
    }
  })
  /** The program looks at `name`: whether that was asked for already. */
  const visit = async (path: string): Promise<boolean> => {
    ahead.looks(path)
    const came = known.has(path)
    known.add(path)
    await settle()
    return came
  }
  return { visit, looks, counts: () => ({ listings, most }) }
}

const names = Array.from({ length: 300 }, (_, at) => `f${String(at)}`)
const SORTED = [...names].sort()

describe('looks ahead of a program', () => {
  it.each([['the folder lists them', names], ['of their names', SORTED]])('come before it does where it goes in the order %s, each once', async (_order, order) => {
    const { visit, looks, counts } = site(names)
    let late = 0
    for (const name of order) if (!await visit(`d/${name}`)) late++
    expect(late).toBeLessThan(10)
    expect(new Set(looks).size).toBe(looks.length)
    expect(looks.every((path) => names.includes(path.slice(2)))).toBe(true)
    expect(counts()).toEqual({ listings: 1, most: 4 })
  })

  it('are made for each of several threads that go through parts of one folder', async () => {
    const { visit } = site(names)
    let late = 0
    for (let at = 0; at < 100; at++) for (const from of [0, 100, 200]) if (!await visit(`d/${SORTED[from + at] as string}`)) late++
    expect(late).toBeLessThan(25)
  })

  it('go on past what the program does in other folders between two', async () => {
    const { visit } = site(names)
    let late = 0
    for (const [at, name] of names.entries()) { if (!await visit(`d/${name}`)) late++; await visit(`objects/${String(at * 7919 % 256)}/x`) }
    expect(late).toBeLessThan(10)
  })

  it('are none where it goes in no order, or the names cannot be said', async () => {
    const mixed = names.map((_, at) => names[at * 127 % 300] as string)
    for (const of of [site(names), site(undefined)]) {
      for (const name of mixed) await of.visit(`d/${name}`)
      expect(of.looks.length).toBeLessThan(5)
    }
  })

  it('stop at the end of the folder, and begin again with the next time through it', async () => {
    const { visit, looks } = site(['a', 'b', 'c', 'd', 'e'])
    for (const name of ['a', 'b', 'c', 'd', 'e', 'a', 'b', 'c', 'd', 'e']) await visit(name)
    expect(looks.every((path) => ['d', 'e'].includes(path))).toBe(true)
  })
})
