// A small program that grows its memory and looks for what another thread says of it, and what a test asks of it.

import { readModuleInfo } from '../../module-info.js'
import { joined, leb } from '../../wasm-code.js'

export const PAGES = 3
export const MOST = 4000
/** Enough that the thread is among them, and at none of the places where an engine catches up, when the memory grows. */
const LOOKS = 20_000
export const TOLD = 1024

/**
 * `use()` looks for an address at TOLD, LOOKS times and without a loop, then stores 7 there and loads it: what it answers, or -1
 * when it was told none. `grow` and `size` are the program's own `memory.grow` and `memory.size`.
 */
export function program (most = MOST, looks = LOOKS): Uint8Array {
  const text = (name: string): number[] => [name.length, ...new TextEncoder().encode(name)]
  const section = (id: number, body: readonly number[]): number[] => [id, ...leb(body.length), ...body]
  const body = (code: readonly number[]): number[] => [...leb(code.length), ...code]
  const look = [0x41, ...leb(TOLD), 0xfe, 0x10, 2, 0, 0x22, 0, 0x0d, 0]
  const use = [1, 1, 0x7f, 0x02, 0x40, ...Array.from({ length: looks }, () => look).flat(), 0x41, 0x7f, 0x0f, 0x0b, 0x20, 0, 0x41, 7, 0x36, 2, 0, 0x20, 0, 0x28, 2, 0, 0x0b]
  return joined([
    [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7f, 1, 0x7f]),
    section(2, [1, ...text('env'), ...text('memory'), 2, 3, ...leb(PAGES), ...leb(most)]),
    section(3, [3, 0, 1, 0]),
    section(7, [3, ...text('use'), 0, 0, ...text('grow'), 0, 1, ...text('size'), 0, 2]),
    section(10, [3, ...body(use), ...body([0, 0x20, 0, 0x40, 0, 0x0b]), ...body([0, 0x3f, 0, 0x0b])])
  ])
}

export interface Exports { readonly use: () => number, readonly grow: (pages: number) => number, readonly size: () => number }

export function made (bytes: Uint8Array, maximum = MOST): { memory: WebAssembly.Memory, module: WebAssembly.Module, exports: Exports, sizePage: number | undefined } {
  const { imports, sizePage } = readModuleInfo(bytes)
  const imported = imports.find((entry) => entry.kind === 'memory')
  if (imported?.kind !== 'memory') throw new Error('it imports no memory')
  const memory = new WebAssembly.Memory({ initial: imported.limits.minimum, maximum, shared: true })
  const module = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>)
  return { memory, module, sizePage, exports: new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports }
}
