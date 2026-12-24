// A file whose real handle was given back to make room is opened again: another descriptor of the family may have written
// it meanwhile, as processes sharing a log do, and only a change from outside the family makes it another file.

import { describe, expect, it } from 'vitest'
import type { FileHandle } from '../../../contracts/handles.js'
import type { WasiFs } from '../../wasi/context.js'
import { Handles } from '../kernel/vfs/handles.js'
import { Nodes } from '../kernel/vfs/nodes.js'

/** One file in a store that counts a write in its time. */
function store (): { fs: WasiFs, touch: () => void } {
  const file = { size: 8, mtimeMs: 1 }
  const touch = (): void => { file.mtimeMs++ }
  const fs = {
    open: async () => ({
      stat: async () => ({ ...file, isFile: true, isDirectory: false }),
      read: async () => new Uint8Array(1),
      close: async () => {}
    } as unknown as FileHandle)
  } as unknown as WasiFs
  return { fs, touch }
}

async function givenBack (): Promise<{ read: () => Promise<Uint8Array>, touch: () => void, wrote: () => void }> {
  const { fs, touch } = store()
  const nodes = new Nodes()
  const handles = new Handles(fs, nodes, 1)
  const node = nodes.of('log')
  const first = await handles.open('log', 'r+')
  first.adopt(node)
  const second = await handles.open('log', 'r+')
  second.adopt(node)
  expect(first.givenBack).toBe(true)
  return { read: async () => await first.read({ position: 0, length: 1 }), touch, wrote: () => { node.changes++; touch() } }
}

describe('a handle opened again', () => {
  it('finds what the family wrote meanwhile', async () => {
    const { read, wrote } = await givenBack()
    wrote()
    await expect(read()).resolves.toHaveLength(1)
  })

  it('is refused when the file changed outside the family', async () => {
    const { read, touch } = await givenBack()
    touch()
    await expect(read()).rejects.toMatchObject({ errno: 72 })
  })
})
