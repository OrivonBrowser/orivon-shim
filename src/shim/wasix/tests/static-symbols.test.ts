// `dlsym` in a program linked statically (../guest/local/static-symbols.ts), on a hand-built module: every thread gives a
// function the same address, and one that starts reads none of its table.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { placeStaticExports, staticSymbol } from '../guest/local/static-symbols.js'
import type { Guest } from '../guest/types.js'

const text = (name: string): number[] => [name.length, ...new TextEncoder().encode(name)]
const TABLE = '__indirect_function_table'
// Three functions: `kept` is in the table at 1 with its address taken, `free` is only exported, the third is neither.
const module = new WebAssembly.Module(new Uint8Array([
  0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
  1, 4, 1, 0x60, 0, 0,
  3, 4, 3, 0, 0, 0,
  4, 4, 1, 0x70, 0, 3,
  ...[[3, ...text(TABLE), 1, 0, ...text('kept'), 0, 0, ...text('free'), 0, 1]].flatMap((body) => [7, body.length, ...body]),
  9, 8, 1, 0, 0x41, 1, 0x0b, 2, 0, 2,
  10, 10, 3, 2, 0, 0x0b, 2, 0, 0x0b, 2, 0, 0x0b
]))

function thread (): { guest: Guest, table: WebAssembly.Table } {
  const instance = new WebAssembly.Instance(module)
  const info = { imports: [{ module: 'wasix_32v1', name: 'dlsym', kind: 'function' }], exports: ['kept', 'free'].map((name) => ({ name })) }
  return { guest: { wasm: WebAssembly, instance, run: { info } } as unknown as Guest, table: instance.exports[TABLE] as WebAssembly.Table }
}

afterEach(() => { vi.restoreAllMocks() })

describe('dlsym in a static program', () => {
  it('gives the address the program itself takes, else a slot that is one in every thread', () => {
    const threads = [thread(), thread()]
    for (const { guest } of threads) placeStaticExports(guest)
    for (const { guest, table } of threads) {
      expect(staticSymbol(guest, 'kept')).toBe(1)
      const free = staticSymbol(guest, 'free') as number
      expect(free).toBe(staticSymbol((threads[0] as { guest: Guest }).guest, 'free'))
      expect(free).toBeGreaterThanOrEqual(3)
      expect(table.get(free)).toBe(guest.instance.exports.free)
      expect(staticSymbol(guest, 'none')).toBeUndefined()
    }
  })

  it('reads no slot of the table when a thread starts', () => {
    const { guest, table } = thread()
    const read = vi.spyOn(table, 'get')
    placeStaticExports(guest)
    expect(read).not.toHaveBeenCalled()
  })
})
