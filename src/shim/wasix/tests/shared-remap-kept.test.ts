// What a program said of a mapping stays with it: its protection, and whether a child gets it.

import { describe, expect, it } from 'vitest'
import { UNDECLARED } from '../kernel/limits.js'
import { mappingsFor } from '../kernel/shared/mappings.js'
import type { Kernel, Process } from '../kernel/types.js'

function mapped (prot: number): { mappings: ReturnType<typeof mappingsFor>, parent: Process, child: Process, at: number } {
  const kernel = { options: { wasm: WebAssembly }, resources: UNDECLARED, whenStopped: (_: Process, work: () => void) => { work() } } as unknown as Kernel
  const mappings = mappingsFor(kernel)
  const parent = { pid: 1, cleanups: new Set() } as unknown as Process
  const region = mappings.anonymous(4096)
  const at = mappings.map(parent, region, region.address, 4096, prot)
  return { mappings, parent, child: { pid: 2, cleanups: new Set() } as unknown as Process, at }
}

describe('a mapping that grows or is forked', () => {
  it('keeps its protection in the child', () => {
    const { mappings, parent, child, at } = mapped(1)
    mappings.remap(parent, at, 4096, 8192, true)
    mappings.fork(parent, child)
    expect(mappings.of(child).map((one) => [one.length > 4096, one.prot])).toEqual([[true, 1]])
  })

  it('is still not given to a child after it grew', () => {
    const { mappings, parent, child, at } = mapped(1)
    mappings.forks(mappings.at(parent, at)!, false)
    const grown = mappings.remap(parent, at, 4096, 8192, true) as number
    expect(mappings.at(parent, grown)!.prot).toBe(1)
    mappings.fork(parent, child)
    expect(mappings.of(child)).toEqual([])
  })
})
