// util.diff against Node 24's own: the entries for strings and lists of strings, the same-value shortcut, the
// argument errors, and the TypeError Node's diff of two empty inputs ends in.

import { diff as nodeDiff } from 'node:util'
import { describe, expect, it } from 'vitest'
import util, { diff } from '../util.js'

/** What a call answers or throws, in a form two answers can be compared in. */
function outcome (call: () => unknown): unknown {
  try {
    return { value: call() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { error: { name, code, message } }
  }
}

const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`)
const same = ['a']

const INPUTS: Array<[string, unknown, unknown]> = [
  ['equal strings', 'abc', 'abc'],
  ['two empty strings', '', ''],
  ['an empty and a longer string', '', 'abc'],
  ['a longer and an empty string', 'abc', ''],
  ['strings of different lengths', 'kitten', 'sitting'],
  ['strings with nothing in common', 'abc', 'xyz'],
  ['one string inside the other', 'abcdef', 'cd'],
  ['unicode', 'héllo wörld 😀', 'hello world 😀!'],
  ['equal lists', ['a', 'b'], ['a', 'b']],
  ['the same list', same, same],
  ['two empty lists', [], []],
  ['an empty and a longer list', [], ['a', 'b']],
  ['a longer and an empty list', ['a', 'b'], []],
  ['lists of different lengths', ['a', 'b', 'c'], ['a', 'c']],
  ['a line changed in a long list', lines, lines.map((line, i) => (i === 15 ? 'changed' : line))],
  ['lines moved', ['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c']],
  ['a list and a string', ['a', 'b'], 'ab'],
  ['a string and a list', 'ab', ['a', 'b']],
  ['an empty list and an empty string', [], ''],
  ['an empty string and an empty list', '', []],
  ['a multi-character line against characters', ['ab'], 'ab'],
  ['a number first', 1, 'a'],
  ['a number second', 'a', 1],
  ['two equal numbers', 1, 1],
  ['two equal undefined', undefined, undefined],
  ['two equal null', null, null],
  ['null first', null, 'a'],
  ['undefined second', 'a', undefined],
  ['an object first', {}, 'a'],
  ['a String object second', 'a', new String('a')],
  ['a function first', () => 1, 'a'],
  ['a number in the first list', ['a', 1], ['a']],
  ['null in the second list', ['a'], [null]],
  ['an object in the first list', [{}], ['a']],
  ['a hole in the first list', [, 'a'], ['a']],
  ['a nested list', [['a']], ['a']]
]

describe('util.diff against Node', () => {
  for (const [label, actual, expected] of INPUTS) {
    it(`answers as Node does for ${label}`, () => {
      expect(outcome(() => diff(actual as string, expected as string))).toEqual(outcome(() => nodeDiff(actual as string, expected as string)))
    })
  }

  it('is the same function on the util module, with Node\'s name and length', () => {
    expect(util.diff).toBe(diff)
    expect(diff.name).toBe(nodeDiff.name)
    expect(diff.length).toBe(nodeDiff.length)
    expect(Object.getOwnPropertyDescriptor(util, 'diff')).toMatchObject({ enumerable: true, writable: true, configurable: true })
  })
})

describe('util.diff', () => {
  it('lists the edits from the second to the first: the entries of one list only as 1, of the other only as -1', () => {
    expect(diff('abc', 'abd')).toEqual([[0, 'a'], [0, 'b'], [1, 'c'], [-1, 'd']])
    expect(diff(['a', 'b'], ['b', 'c'])).toEqual([[1, 'a'], [0, 'b'], [-1, 'c']])
  })

  it('answers no edits for equal strings and for the same list, and refuses nothing of a list that is equal in content only', () => {
    expect(diff('abc', 'abc')).toEqual([])
    expect(diff(same, same)).toEqual([])
    expect(diff(['a'], ['a'])).toEqual([[0, 'a']])
  })

  it('names the first value that is not a string, as Node does', () => {
    expect(() => diff(1 as unknown as string, 'a')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "actual" argument must be of type string. Received type number (1)' }))
    expect(() => diff(['a', null as unknown as string], 'x')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "actual[1]" argument must be of type string. Received null' }))
    expect(() => diff('a', ['b', 2 as unknown as string])).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "expected[1]" argument must be of type string. Received type number (2)' }))
  })

  it('throws Node\'s TypeError for two empty inputs, where Node\'s line diff has no answer', () => {
    expect(() => diff([], [])).toThrow(new TypeError('Cannot convert undefined or null to object'))
    expect(() => diff('', [])).toThrow(TypeError)
  })
})
