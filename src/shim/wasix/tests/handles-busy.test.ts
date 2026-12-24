// A call refused because the site makes calls too fast is waited out; it is no sign that a handle has to make way.

import { describe, expect, it } from 'vitest'
import type { WasiFs } from '../../wasi/context.js'
import { Handles } from '../kernel/vfs/handles.js'
import { Nodes } from '../kernel/vfs/nodes.js'

function refusing (times: number, message: string): { fs: WasiFs, closed: string[] } {
  const closed: string[] = []
  let left = times
  const fs = {
    open: async (key: string) => {
      if (key !== 'first' && left-- > 0) throw Object.assign(new Error(message), { code: 'limit' })
      return { stat: async () => ({ size: 0, mtimeMs: 0 }), close: async () => { closed.push(key) } }
    }
  } as unknown as WasiFs
  return { fs, closed }
}

async function opened (fs: WasiFs): Promise<void> {
  const handles = new Handles(fs, new Nodes())
  const first = await handles.open('first', 'r+')
  first.adopt({ key: 'first' } as never)
  await handles.open('second', 'r+')
}

describe('an open the broker refuses', () => {
  it('keeps every handle when the refusal is for calls made too fast', async () => {
    const { fs, closed } = refusing(3, 'this origin is calling too frequently; wait and retry')
    await opened(fs)
    expect(closed).toEqual([])
  })

  it('gives a handle back when the site holds all it may', async () => {
    const { fs, closed } = refusing(1, 'origin holds 64 file handles')
    await opened(fs)
    expect(closed).toEqual(['first'])
  })
})
