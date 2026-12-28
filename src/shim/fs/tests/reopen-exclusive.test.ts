// The second open of a file that an open with `flags` made (names.ts): it keeps what the caller may do with the
// descriptor, and does not ask for an exclusive create again.

import { describe, expect, it } from 'vitest'
import { againFlags } from '../names.js'

describe('the flags of a second open', () => {
  it.each([
    ['wx', 'r+'], ['xw', 'r+'], ['wx+', 'r+'], ['xw+', 'r+'], ['ax', 'a'], ['ax+', 'a+'],
    ['w', 'w'], ['w+', 'w+'], ['r', 'r'], ['r+', 'r+'], ['a+', 'a+']
  ])('for %s are %s', (flags, again) => {
    expect(againFlags(flags)).toBe(again)
  })
})
