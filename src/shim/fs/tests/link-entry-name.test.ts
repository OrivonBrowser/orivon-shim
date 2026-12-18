// The name of a symbolic link's entry file (fs/link-entry-name.ts): the FNV-1a 64-bit hash of the key's UTF-8 bytes in 16
// lowercase hex digits. The vectors are the published FNV-1a 64 values, and the others were computed with an independent
// implementation.

import { describe, expect, it } from 'vitest'
import { entryNameFor } from '../link-entry-name.js'
import { isEntryName } from '../link-store.js'

describe('entryNameFor', () => {
  it.each([
    ['', 'cbf29ce484222325'],
    ['a', 'af63dc4c8601ec8c'],
    ['foobar', '85944171f73967e8'],
    ['drive/docs/latest', 'b17ca32cb5b2257b'],
    ['é', '0ac21707b7181e01']
  ])('is the FNV-1a 64-bit hash of %j', (key, name) => {
    expect(entryNameFor(key)).toBe(name)
  })

  it('is 16 lowercase hex digits however deep the path is, and one a store recognises as an entry', () => {
    const deep = Array.from({ length: 200 }, (_, index) => `folder-${String(index)}`).join('/')
    for (const key of ['a', deep, 'with space/ünï/"*?:<>|']) {
      expect(entryNameFor(key)).toMatch(/^[0-9a-f]{16}$/)
      expect(isEntryName(entryNameFor(key))).toBe(true)
    }
  })

  it('names the series of one name, and nothing else in the folder, as an entry', () => {
    expect(isEntryName('af63dc4c8601ec8c-1')).toBe(true)
    expect(isEntryName('af63dc4c8601ec8c-12')).toBe(true)
    for (const other of ['af63dc4c8601ec8c-0', 'af63dc4c8601ec8c-', 'AF63DC4C8601EC8C', 'af63dc4c8601ec8', 'af63dc4c8601ec8c.json', 'notes.txt', '']) {
      expect(isEntryName(other), other).toBe(false)
    }
  })
})
