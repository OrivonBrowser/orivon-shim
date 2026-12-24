// Names that differ only in bytes that are no part of UTF-8 are different files, and keep different records.

import { describe, expect, it } from 'vitest'
import { recordNameFor } from '../store-keys.js'
import { textOfBytes } from '../name-bytes.js'

describe('the record file of a name', () => {
  it('is another for every other byte of the name', () => {
    const [first, second] = [textOfBytes(Uint8Array.of(99, 97, 102, 0xe9)), textOfBytes(Uint8Array.of(99, 97, 102, 0xe8))]
    expect(recordNameFor(first)).not.toBe(recordNameFor(second))
  })

  it('is what it always was for a name that is all UTF-8', () => {
    expect([recordNameFor('d/café'), recordNameFor('a')]).toEqual(['mdb851ca78b13af7a', 'maf63dc4c8601ec8c'])
  })
})
