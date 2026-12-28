// A whole-file write through a handle that takes fewer bytes than it was given, as a system write on a filling disk
// may: the rest is written too, and a write that takes nothing fails ENOSPC, as Node's writeFile does.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'

afterEach(() => { vi.resetModules() })

/** A picked file whose handle writes at most `most` bytes a call, and none once `room` bytes are in. */
async function pickedShort (most: number, room = Infinity) {
  const fake = createFakeFileHandle()
  const { write } = fake.handle
  fake.handle.write = async ({ position, data }) => {
    const length = Math.max(0, Math.min(most, data.length, room - position))
    return length === 0 ? 0 : await write({ position, data: data.subarray(0, length) })
  }
  const { registerPickedFile } = await import('../../../shim-electron/picked-paths.js')
  const path = registerPickedFile(fake.handle, 'saved.txt')
  return { path, fs: await import('../fs.js'), text: () => new TextDecoder().decode(fake.bytes()) }
}

describe('saving to a picked file that takes a write in parts', () => {
  it.each(['writeFile', 'appendFile'] as const)('%s writes all of it', async (name) => {
    const { fs, path, text } = await pickedShort(3)
    await fs.promises[name](path, 'a document')
    expect(text()).toBe('a document')
  })

  it.each(['writeFile', 'appendFile'] as const)('%s fails ENOSPC where no more goes in', async (name) => {
    const { fs, path } = await pickedShort(3, 4)
    await expect(fs.promises[name](path, 'a document')).rejects.toMatchObject({ code: 'ENOSPC' })
  })
})

describe('a write through an open file of a picked folder that takes it in parts', () => {
  it('writes all of it', async () => {
    const { fs, path, text } = await pickedShort(3)
    const handle = await fs.promises.open(path, 'w')
    await handle.writeFile('a document')
    await handle.close()
    expect(text()).toBe('a document')
  })

  it('fails ENOSPC where no more goes in', async () => {
    const { fs, path } = await pickedShort(3, 4)
    const handle = await fs.promises.open(path, 'w')
    await expect(handle.writeFile('a document')).rejects.toMatchObject({ code: 'ENOSPC' })
    await handle.close()
  })
})
