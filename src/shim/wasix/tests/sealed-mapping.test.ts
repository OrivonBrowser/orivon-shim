// A memory file sealed against writes while it is mapped: what an earlier writable mapping changes still reaches it.

import { describe, expect, it } from 'vitest'
import { ARENA, PAGE } from '../arena/layout.js'
import { fileRegion } from '../kernel/shared/files.js'
import { E } from '../kernel/errno.js'
import type { Mappings } from '../kernel/shared/mappings.js'
import { memoryFileFd } from '../kernel/vfs/anonymous.js'
import { SEAL_FUTURE_WRITE, SEAL_WRITE, type MemoryFile } from '../kernel/vfs/memory.js'
import type { Vfs } from '../kernel/vfs/vfs.js'

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/** One region's worth of arena, which is all these maps need. */
function arena (): { mappings: Mappings, memory: Uint8Array } {
  const buffer = new ArrayBuffer(16 * PAGE)
  const mappings = {
    arena: {
      memory: { buffer },
      reserve: () => ({ address: ARENA, pages: 16, capped: false }),
      bytes: (at: number, length: number) => new Uint8Array(buffer, at - ARENA, length),
      charge: () => {},
      grew: () => {},
      give: () => {},
      extend: () => true
    },
    track: () => {}
  }
  return { mappings: mappings as unknown as Mappings, memory: new Uint8Array(buffer) }
}

async function mapped (write: boolean): Promise<{ file: MemoryFile, memory: Uint8Array, maps: (by: number) => void, flush: () => Promise<void> }> {
  const file = memoryFileFd({} as Vfs, true)
  await file.setSize(8)
  const { mappings, memory } = arena()
  let region!: { maps: number, sync: () => Promise<void> }
  await fileRegion(mappings, file.node, file, 8, write, (given) => {
    region = given as unknown as typeof region
    region.maps = 1
    return 0
  })
  return { file, memory, maps: (by) => { region.maps = by }, flush: async () => { await region.sync() } }
}

describe('a sealed memory file that is mapped', () => {
  it('keeps what a mapping made before the seal writes after it', async () => {
    const { file, memory, flush } = await mapped(true)
    file.addSeals(SEAL_FUTURE_WRITE)
    memory.set(new TextEncoder().encode('later'))
    await flush()
    expect(text(await file.readAt(0, 5))).toBe('later')
    await expect(file.write(undefined, new Uint8Array(1))).rejects.toThrow()
  })

  it('is not sealed against writes while a writable mapping is there', async () => {
    const { file, maps } = await mapped(true)
    expect(() => file.addSeals(SEAL_WRITE)).toThrow(expect.objectContaining({ errno: E.BUSY }))
    maps(0)
    file.addSeals(SEAL_WRITE)
    expect(file.seals).toBe(SEAL_WRITE)
  })

  it('is sealed against writes while only read, and a mapping made after stores nothing', async () => {
    const read = await mapped(false)
    read.file.addSeals(SEAL_WRITE)
    expect(read.file.seals).toBe(SEAL_WRITE)
    const sealed = memoryFileFd({} as Vfs, true)
    await sealed.setSize(8)
    sealed.addSeals(SEAL_WRITE)
    const { mappings, memory } = arena()
    let sync!: () => Promise<void>
    await fileRegion(mappings, sealed.node, sealed, 8, false, (region) => {
      sync = async () => { await region.sync?.() }
      return 0
    })
    memory.set([1, 2, 3])
    await sync()
    expect([...sealed.node.data.subarray(0, 3)]).toEqual([0, 0, 0])
  })
})
