// The engine's stacks that contexts run on: one is made for as many as wait at once, and each is counted for the page.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jspiWebAssembly } from '../../wasi/tests/support/jspi.js'
import { KeptStacks } from '../guest/local/kept-stacks.js'
import { STACK, type Tab, tabForStart, TabShare } from '../tab-share.js'

const realm = globalThis as unknown as Record<string | symbol, unknown>
/** (func (export "f") (call $wait)) */
const CALLS = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 2, 7, 1, 1, 109, 1, 119, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 1, 10, 6, 1, 4, 0, 0x10, 0, 0x0b])
const wasm = jspiWebAssembly
let tab: Tab
let stacks: KeptStacks
let free: number
const counted = (): number => (free - new TabShare(tab).room) / STACK.pages

beforeEach(() => {
  realm['crossOriginIsolated'] = true
  tab = tabForStart(16) as Tab
  free = new TabShare(tab).room
  stacks = new KeptStacks()
  stacks.countIn(tab, undefined)
})
afterEach(() => { delete realm['crossOriginIsolated']; delete realm[Symbol.for('orivon.wasix.tab')]; vi.restoreAllMocks() })

interface One { readonly over: Promise<string>, readonly go: () => void, readonly drop: (catchable: boolean) => void }

/** A context that waits once, until `go` or `drop`. */
function one (): One {
  let go!: () => void
  let fail!: (error: unknown) => void
  let how!: (catchable: boolean) => unknown
  const { Suspending } = wasm as unknown as { Suspending: new (fn: () => Promise<void>) => WebAssembly.ImportValue }
  const waits = new Suspending(async () => { await new Promise<void>((resolve, reject) => { go = resolve; fail = reject }) })
  const { f } = new wasm.Instance(new wasm.Module(CALLS), { m: { w: waits } }).exports
  expect(stacks.promise()).toBe(true)
  let ended = 'waits'
  const over = stacks.run(wasm, f as () => void, (drop) => { how = drop }).then(() => 'returned', (error: unknown) => String(error))
  void over.then((said) => { ended = said })
  return { over: Promise.race([over, new Promise<string>((resolve) => { setTimeout(() => { resolve(ended) }, 200) })]), go: () => { go() }, drop: (catchable) => { fail(how(catchable)) } }
}
const turn = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }

describe('the stacks of contexts', () => {
  it('are as many as waited at once, whether a context returned or was dropped', async () => {
    for (let round = 0; round < 20; round++) {
      const all = Array.from({ length: 10 }, one)
      await turn()
      all.forEach((each, at) => { if (at % 2 === 0) each.go(); else each.drop(true) })
      await turn()
    }
    expect(counted()).toBe(10)
  })

  it('hold nothing of the programs whose contexts they ran, while they wait for the next', async () => {
    setFlagsFromString('--expose-gc')
    const collect = runInNewContext('gc') as () => void
    const { Suspending } = wasm as unknown as { Suspending: new (fn: () => Promise<void>) => WebAssembly.ImportValue }
    // More rounds than an engine notes callees of one call, and two stacks: what one ran first and what it ran last are both let go.
    const ran = async (): Promise<WeakRef<object>> => {
      const { f } = new wasm.Instance(new wasm.Module(CALLS), { m: { w: new Suspending(turn) } }).exports
      expect(stacks.promise()).toBe(true)
      await stacks.run(wasm, f as () => void, () => {})
      return new WeakRef(f as object)
    }
    for (const rounds of [1, 2, 3, 12]) {
      const functions: Array<WeakRef<object>> = []
      for (let round = 0; round < rounds; round++) functions.push(...await Promise.all([ran(), ran()]))
      await expect.poll(() => { collect(); return functions.filter((each) => each.deref() !== undefined).length }).toBe(0)
    }
    expect(counted()).toBe(2)
  })

  it('go with a trap where the program could catch an exception, and are the engine\'s until it collects', async () => {
    const dropped = one()
    await turn()
    dropped.drop(false)
    await turn()
    expect(counted()).toBe(1)
    const next = one()
    await turn()
    expect(counted()).toBe(1)
    next.go()
    expect(await next.over).toBe('returned')
  })

  it('are refused past what the page holds, and given back unmade', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let made = 0
    while (stacks.promise()) made++
    expect([made > 4500, counted()]).toEqual([true, made])
    for (let at = 0; at < made; at++) stacks.unpromise()
    expect(counted()).toBe(0)
  })

  it('end where the page wants them back', async () => {
    const all = [one(), one(), one()]
    await turn()
    for (const each of all) each.go()
    await turn()
    stacks.letGo()
    await turn()
    // The next finds one of the engine's.
    expect(stacks.promise()).toBe(true)
    expect(counted()).toBe(3)
  })

  /** So many that waited at once and are over. */
  const recursed = async (count: number): Promise<void> => {
    const all = Array.from({ length: count }, one)
    await turn()
    for (const each of all) each.go()
    await turn()
  }
  const collected = async (): Promise<number> => {
    setFlagsFromString('--expose-gc')
    ;(runInNewContext('gc') as () => void)()
    await turn()
    return counted()
  }

  it('go but for 64 once none has come or gone for ten seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    setFlagsFromString('--expose-gc')
    const collect = runInNewContext('gc') as () => void
    const real = async (): Promise<void> => { for (let at = 0; at < 20; at++) await new Promise((resolve) => { setImmediate(resolve) }) }
    const all = Array.from({ length: 100 }, one)
    await real()
    for (const each of all) each.go()
    await real()
    await vi.advanceTimersByTimeAsync(9000)
    const again = one()
    await real()
    again.go()
    await vi.advanceTimersByTimeAsync(9000)
    await real()
    collect()
    await real()
    expect(counted()).toBe(100)
    await vi.advanceTimersByTimeAsync(12_000)
    await real()
    collect()
    await real()
    expect(counted()).toBe(64)
    vi.useRealTimers()
  })

  it('go at once, but for as many as it wants, where the program says so', async () => {
    await recursed(100)
    expect(await collected()).toBe(100)
    const rested = stacks.rest(10)
    await turn()
    await collected()
    await rested
    expect(await collected()).toBe(10)
    // There as before for the next.
    await recursed(20)
    expect(counted()).toBe(20)
  })

  it('stay where a quarter of the mappings are taken, which each that goes would leave one of', async () => {
    await recursed(20)
    new TabShare(tab).give({ pages: 0, maps: 0, left: 8 }, 14_000)
    await stacks.rest(0)
    expect(await collected()).toBe(20)
  })

  it('throw on what the context threw', async () => {
    const failing = one()
    await turn()
    failing.drop(false)
    expect(await failing.over).toBe('waits')
    const { f } = new wasm.Instance(new wasm.Module(CALLS), { m: { w: () => { throw new Error('its own') } } }).exports
    stacks.promise()
    await expect(stacks.run(wasm, f as () => void, () => {})).rejects.toThrow('its own')
  })
})
