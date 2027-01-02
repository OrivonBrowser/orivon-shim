// What a page counts of what its renderer can hold, and that a start's row goes back whole.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followOwnGrowth } from '../memory-bounds.js'
import { made, program } from './support/growing-program.js'
import { Holdings } from '../kernel/holdings.js'
import type { Kernel } from '../kernel/types.js'
import { SharedReads } from '../shared-reads.js'
import { ends, letGo, mostWorkers, NEW_PAGES, REALM, STACK, startsUnder, type Tab, tabForRealm, tabForStart, TabShare, tabWithRoom, WORKER } from '../tab-share.js'

const realm = globalThis as unknown as Record<string | symbol, unknown>
beforeEach(() => { realm['crossOriginIsolated'] = true })
afterEach(() => { delete realm['crossOriginIsolated']; delete realm[Symbol.for('orivon.wasix.tab')]; delete realm[Symbol.for('orivon.wasix.tab.under')]; vi.restoreAllMocks() })

const taken = (share: TabShare, cost = WORKER): number => { let count = 0; while (share.take(cost)) count++; return count }

describe('a page\'s count', () => {
  it('has no bound where no page made it', () => {
    const share = new TabShare()
    expect([share.bounded, share.room, share.tight, share.take({ pages: 1e6, maps: 1e6, left: 0 })]).toEqual([false, Infinity, false, true])
    delete realm['crossOriginIsolated']
    expect(tabForStart(16)).toBeUndefined()
  })

  it('is one for all its starts, by what the computer has, and says once which bound was met', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const [one, other] = [new TabShare(tabForStart(16)), new TabShare(tabForStart(16))]
    // Each start's kernel has a Worker itself, and a large one.
    expect(mostWorkers(16) - taken(one)).toBe(4)
    expect([other.take(WORKER), other.tight]).toEqual([false, true])
    expect(warned.mock.calls.map(([line]) => String(line).startsWith('orivon WASIX host: the programs of this page may hold no more memory: '))).toEqual([true])
    one.give(WORKER)
    expect(other.take(WORKER)).toBe(true)
  })

  it('takes back what a start held, once, and not from the next that has its row', () => {
    const first = tabForStart(16)
    expect(taken(new TabShare(first), STACK)).toBeGreaterThan(4500)
    if (first === undefined) throw new Error('no row')
    letGo(first)
    const next = tabForStart(16)
    expect(next?.row).toBe(first.row)
    const share = new TabShare(next)
    const { room } = share
    letGo(first)
    expect(share.room).toBe(room)
  })

  it('counts the mappings that stacks leave for good, and keeps some for programs', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const share = new TabShare(tabForStart(16))
    let made = 0
    while (share.take(STACK)) { share.give(STACK); made++ }
    expect([made > 40_000, made < 65_000, share.admits(1), new TabShare(tabForStart(16)).take(STACK)]).toEqual([true, true, true, false])
  })

  it('has room for many thousand programs one after another, which leave less than a mapping for each Worker', () => {
    const share = new TabShare(tabForStart(16))
    let made = 0
    while (made < 100_000 && share.take(WORKER)) { share.give(WORKER); made++ }
    expect(made).toBe(100_000)
  })

  it('is as it was after starts it had no room for', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const first = tabForStart(8) as Tab
    const share = new TabShare(first)
    while (share.take(WORKER)) { /* until none is left */ }
    const words = new Int32Array(first.block)
    const before = [...words.subarray(2, 5)]
    for (let start = 0; start < 100; start++) await expect(tabWithRoom()).rejects.toMatchObject({ code: 'ENOMEM', errno: -12 })
    expect([...words.subarray(2, 5)]).toEqual(before)
    // One that is about to end is waited for.
    ends(first)
    const waits = tabWithRoom()
    setTimeout(() => { letGo(first) }, 120)
    expect(await waits).toBeDefined()
  })

  it('has what a forked child and its threads start in it, until the child is let go', () => {
    const { room } = new TabShare(tabForStart(16))
    const child = tabForRealm()
    if (child === undefined) throw new Error('no row')
    // In the child, whose realm has no block of its own yet.
    const block = Symbol.for('orivon.wasix.tab')
    delete realm[block]
    startsUnder(child)
    expect(realm[block]).toBe(child.block)
    const program = new TabShare(tabForStart(16))
    program.take(WORKER)
    startsUnder(tabForRealm())
    const last = new TabShare(tabForStart(16))
    last.take(WORKER)
    expect(room - last.room).toBe(4 * REALM.pages + 2 * WORKER.pages)
    letGo(child)
    // But for what the renderer keeps of Workers that are gone, which the next ones have again.
    const kept = room - last.room
    expect(kept).toBe(4 * (REALM.kept as number) + 2 * (WORKER.kept as number))
    const next = new TabShare(tabForStart(16))
    next.take(WORKER)
    expect(room - next.room).toBe(REALM.pages + WORKER.pages + kept - (REALM.kept as number) - (WORKER.kept as number))
  })

  it('knows of Workers that are about to be gone, until a start is let go', () => {
    const first = tabForStart(16)
    if (first === undefined) throw new Error('no row')
    const other = new TabShare(tabForStart(16))
    expect(other.soon).toBe(false)
    ends(first)
    new TabShare(first).ending(3)
    expect(other.soon).toBe(true)
    letGo(first)
    expect(other.soon).toBe(false)
    ends(first)
    expect(other.soon).toBe(false)
  })

  it('has room for what is there for a moment only, without refusing anybody for it', () => {
    const share = new TabShare(tabForStart(16))
    const { room } = share
    const ran: string[] = []
    const outer = share.briefly(room - 10, () => {
      ran.push(`${String(share.room === room)} ${String(share.briefly(11, () => { ran.push('never') }))} ${String(share.briefly(10, () => { ran.push('inner') }))}`)
    })
    expect([outer, ran, share.briefly(room, () => {})]).toEqual([true, ['inner', 'true false true'], true])
  })
})

describe('many starts at once', () => {
  /** What a start's kernel does once it has its row: a Worker for the first thread, then the program. */
  const begins = (tab: Tab): { readonly held: Holdings, readonly call: () => void, readonly end: () => void } => {
    const share = new TabShare(tab)
    expect(share.take(WORKER)).toBe(true)
    const channel = { bell: 0 }
    const process = { status: undefined, rawMemory: new WebAssembly.Memory({ initial: 3, maximum: 2000, shared: true }), program: { info: { sizePage: 2 } }, memory: {}, threads: new Map([[1, { channel }]]), fds: {} }
    const held = new Holdings({ processes: new Map([[1, process]]) } as unknown as Kernel, () => share)
    expect(held.admits(3)).toBe(true)
    held.begins()
    // It may grow as large as it is counted, the word its own `memory.grow` looks at says.
    expect(new Int32Array(process.rawMemory.buffer)[(2 * 65_536 + 4) / 4]).toBeGreaterThanOrEqual(NEW_PAGES)
    return { held, call: () => { channel.bell = 1; held.look() }, end: () => { held.stop(); letGo(tab) } }
  }

  it('waits no longer once nobody asks for it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const share = new TabShare(tabForStart(16))
    while (share.take(WORKER)) { /* until none is left */ }
    share.ending(1)
    const { room } = share
    let wanted = true
    const waits = tabWithRoom(() => wanted)
    setTimeout(() => { wanted = false }, 100)
    await expect(waits).rejects.toThrow('given up')
    expect(share.room).toBe(room)
  })

  it('each have the room of their program from when they are let begin, and the others wait until it is known what those take', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { room } = new TabShare(tabForStart(16))
      const rows: Tab[] = []
      let refused = 0
      const starts = Array.from({ length: 200 }, async () => { try { rows.push(await tabWithRoom() as Tab) } catch { refused++ } })
      await vi.advanceTimersByTimeAsync(10)
      const first = rows.length
      expect([first > 50, first < 60, refused]).toEqual([true, true, 0])
      const running = rows.splice(0).map(begins)
      await vi.advanceTimersByTimeAsync(3000)
      // Slow to run its first line, a program is counted as before; then as large as it is, a second later.
      expect(rows).toEqual([])
      // On a computer with much to do that is half a minute after the others asked, who wait for as long as it goes on.
      for (const { call } of running) { call(); await vi.advanceTimersByTimeAsync(500) }
      await vi.advanceTimersByTimeAsync(1300)
      expect([rows.length > 20, refused]).toEqual([true, 0])
      while (rows.length > 0) {
        const more = rows.splice(0).map(begins)
        for (const { call } of more) call()
        running.push(...more)
        await vi.advanceTimersByTimeAsync(1300)
      }
      await vi.advanceTimersByTimeAsync(20_000)
      await Promise.all(starts)
      expect([running.length > 100, running.length + refused]).toEqual([true, 200])
      for (const { end } of running) end()
      const after = new TabShare(tabForStart(16))
      expect(after.soon).toBe(false)
      expect(room - after.room).toBeLessThan(running.length * 300 + 600)
    } finally { vi.useRealTimers() }
  })
})

describe('what a family holds', () => {
  it('has the copies of files its threads read in it, until their program ends', () => {
    const share = new TabShare(tabForStart(16))
    const memory = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true })
    const reads = new SharedReads(undefined, true)
    const process = { status: undefined as number | undefined, rawMemory: memory, program: { info: {} }, memory: {}, threads: new Map([[1, { channel: { bell: 1 } }]]), fds: { reads } }
    const held = new Holdings({ processes: new Map([[1, process]]) } as unknown as Kernel, () => share)
    const { room } = share
    held.look()
    // A program that has just begun is counted larger than it is (kernel/holdings.ts).
    const later = Date.now() + 1000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    ;(reads.copies as SharedArrayBuffer & { grow: (length: number) => void }).grow(1 << 20)
    held.look()
    expect(room - share.room).toBe(32)
    process.status = 0
    held.look()
    expect(room - share.room).toBe(16)
    held.stop()
    expect(share.room).toBe(room)
  })

  it('has of a program what that one has, not what its memory was grown ahead', () => {
    const share = new TabShare(tabForStart(16))
    const { memory, sizePage, exports } = made(followOwnGrowth(program(65_536, 1)), 65_536)
    const process = { status: undefined, rawMemory: memory, program: { info: { sizePage } }, memory: {}, threads: new Map([[1, { channel: { bell: 1 } }]]), fds: {} }
    const held = new Holdings({ processes: new Map([[1, process]]) } as unknown as Kernel, () => share)
    // Less than a memory can have is left.
    share.resize(36_000)
    const { room } = share
    held.look()
    const later = Date.now() + 1000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    for (let page = 4; page < 9000; page++) exports.grow(1)
    expect(memory.grow(0)).toBeGreaterThan(9000)
    held.look()
    expect(room - share.room).toBe(9000)
    // It may have all the rest, to the page, and the engine's memory goes no further than that.
    expect([exports.grow(share.room + 1), exports.grow(share.room), exports.grow(1), memory.grow(0)]).toEqual([-1, 9000, -1, room])
    held.stop()
    expect(share.room).toBe(room)
  })
})
