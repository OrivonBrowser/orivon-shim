// The changes of a synchronous descriptor, carried out on a file whose writes take fewer bytes than they are given.

import { describe, expect, it } from 'vitest'
import { appendOf, applyChanges, writeAt } from '../picked-changes.js'
import { createFakeFileHandle } from '../../shim/tests/support/fake-file-handle.js'

/** A file that takes at most 3 bytes a write, and none past `room`. */
function short (room = Infinity) {
  const fake = createFakeFileHandle()
  const { write } = fake.handle
  fake.handle.write = async ({ position, data }) => {
    const length = Math.max(0, Math.min(3, data.length, room - position))
    return length === 0 ? 0 : await write({ position, data: data.subarray(0, length) })
  }
  return fake
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('changes to a picked file that takes a write in parts', () => {
  it('are written whole, at their position and at the end', async () => {
    const fake = short()
    await applyChanges(fake.handle, [writeAt(0, bytes('a document')), appendOf(bytes(', and more'))])
    expect(new TextDecoder().decode(fake.bytes())).toBe('a document, and more')
  })

  it('fail ENOSPC where no more goes in', async () => {
    await expect(applyChanges(short(4).handle, [writeAt(0, bytes('a document'))])).rejects.toMatchObject({ platformCode: 'ENOSPC' })
  })
})
