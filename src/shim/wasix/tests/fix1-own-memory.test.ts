// A module that defines its memory is rewritten to import it, shared (kernel/programs/own-memory.ts), on hand-built
// modules, and a plain preview 1 program built that way runs.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { readModuleInfo } from '../module-info.js'
import { importOwnMemory } from '../kernel/programs/own-memory.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

const HEADER = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
const name = (text: string): number[] => [text.length, ...new TextEncoder().encode(text)]
const section = (id: number, body: number[]): number[] => [id, body.length, ...body]
const list = (...items: number[][]): number[] => [items.length, ...items.flat()]
const built = (...sections: number[][]): Uint8Array<ArrayBuffer> => new Uint8Array([...HEADER, ...sections.flat()])

const I32 = 0x7f
const type = (parameters: number[], results: number[]): number[] => [0x60, parameters.length, ...parameters, results.length, ...results]
const functions = (...types: number[]): number[] => section(3, [types.length, ...types])
const exportsOf = (...items: Array<[string, number, number]>): number[] => section(7, list(...items.map(([n, kind, index]) => [...name(n), kind, index])))
const code = (...bodies: number[][]): number[] => section(10, list(...bodies.map((body) => [body.length + 1, 0, ...body])))
const memory = (...memories: number[][]): number[] => section(5, list(...memories))

/** `(i32.store (i32.const 8) (i32.const 42))` and `(i32.load (i32.const 8))`. */
const STORES = [0x41, 8, 0x41, 42, 0x36, 2, 0, 0x0b]
const LOADS = [0x41, 8, 0x28, 2, 0, 0x0b]

const storeAndLoad = [
  section(1, list(type([], []), type([], [I32]))),
  functions(0, 1),
  memory([0, 1]),
  exportsOf(['memory', 2, 0], ['store', 0, 0], ['load', 0, 1]),
  code(STORES, LOADS)
]

const run = async (bytes: Uint8Array): Promise<{ memory: WebAssembly.Memory, exports: WebAssembly.Exports }> => {
  const info = readModuleInfo(bytes)
  const imported = info.imports.find((entry) => entry.kind === 'memory')
  if (imported?.kind !== 'memory') throw new Error('no memory import')
  const shared = new WebAssembly.Memory({ initial: imported.limits.minimum, maximum: imported.limits.maximum as number, shared: true })
  const imports: WebAssembly.Imports = { env: { memory: shared } }
  for (const entry of info.imports) if (entry.kind === 'function') (imports[entry.module] ??= {})[entry.name] = () => 0
  const { instance } = await WebAssembly.instantiate(bytes as Uint8Array<ArrayBuffer>, imports) as unknown as WebAssembly.WebAssemblyInstantiatedSource
  return { memory: shared, exports: instance.exports }
}

describe('a module that defines its memory', () => {
  it('imports it instead, shared, with the maximum a shared memory must name, and exports it still', async () => {
    const bytes = importOwnMemory(built(section(0, [...name('first')]), ...storeAndLoad))
    expect(readModuleInfo(bytes).imports).toEqual([{ module: 'env', name: 'memory', kind: 'memory', limits: { minimum: 1, maximum: 65536, shared: true } }])
    const { memory: shared, exports } = await run(bytes)
    ;(exports.store as () => void)()
    expect((exports.load as () => number)()).toBe(42)
    expect(new Int32Array(shared.buffer)[2]).toBe(42)
    expect(exports.memory).toBe(shared)
  })

  it('keeps what it imports already, and the numbers of its functions', async () => {
    const imports = section(2, list([...name('m'), ...name('f'), 0, 0]))
    const bytes = importOwnMemory(built(
      section(1, list(type([], []), type([], [I32]))), imports, functions(1), memory([1, 2, 8]),
      exportsOf(['load', 0, 1]), code(LOADS)
    ))
    const info = readModuleInfo(bytes)
    expect(info.imports.map((entry) => entry.name)).toEqual(['f', 'memory'])
    expect(info.imports[1]).toMatchObject({ limits: { minimum: 2, maximum: 8, shared: true } })
    expect(info.functions).toEqual([0, 1])
    expect(((await run(bytes)).exports.load as () => number)()).toBe(0)
  })

  it('makes a memory it imports shared', () => {
    const imports = section(2, list([...name('env'), ...name('memory'), 2, 0, 3]))
    const bytes = importOwnMemory(built(imports))
    expect(readModuleInfo(bytes).imports).toEqual([{ module: 'env', name: 'memory', kind: 'memory', limits: { minimum: 3, maximum: 65536, shared: true } }])
  })

  it('leaves a module that imports a shared memory, or has none, as it is', () => {
    const shared = built(section(2, list([...name('env'), ...name('memory'), 2, 3, 1, 4])))
    const none = built(section(1, list(type([], []))))
    expect(importOwnMemory(shared)).toBe(shared)
    expect(importOwnMemory(none)).toBe(none)
  })

  it('refuses a 64-bit memory and more than one memory, saying which', () => {
    expect(() => importOwnMemory(built(memory([4, 1])))).toThrow('64-bit memory')
    expect(() => importOwnMemory(built(memory([0, 1], [0, 1])))).toThrow('more than one memory')
    expect(() => importOwnMemory(built(section(2, list([...name('env'), ...name('memory'), 2, 0, 1])), memory([0, 1])))).toThrow('more than one memory')
  })
})

describe('a plain preview 1 program on this host', () => {
  let guestSource = ''
  beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

  it('writes what its own data segment holds', async () => {
    // fd_write(1, iovec at 0 = {8, 3}, 1, written at 16), from a data segment.
    const bytes = built(
      section(1, list(type([I32, I32, I32, I32], [I32]), type([], []))),
      section(2, list([...name('wasi_snapshot_preview1'), ...name('fd_write'), 0, 0])),
      functions(1),
      memory([0, 1]),
      exportsOf(['memory', 2, 0], ['_start', 0, 1]),
      code([0x41, 1, 0x41, 0, 0x41, 1, 0x41, 16, 0x10, 0, 0x1a, 0x0b]),
      section(11, list([0, 0x41, 0, 0x0b, 11, 8, 0, 0, 0, 3, 0, 0, 0, ...new TextEncoder().encode('hi\n')]))
    )
    expect(await runProgram(bytes, { guestSource })).toEqual({ code: 0, signal: null, stdout: 'hi\n', stderr: '' })
  })
})
