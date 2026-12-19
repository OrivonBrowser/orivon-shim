// `fs._toUnixTimestamp`, which `utimes` and its family read a time through: the same answers as Node's own
// (node:fs, measured on Node 24) for numbers, numeric strings and dates, and the same error for everything else.

import nodeFs from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { toUnixTimestamp } from '../timestamp.js'

type Convert = (time: unknown, name?: string) => number
const node = (nodeFs as unknown as { _toUnixTimestamp: Convert })._toUnixTimestamp

function outcome (convert: Convert, ...args: [unknown, string?]): unknown {
  try { return convert(...args) } catch (error) { return { name: (error as Error).name, code: (error as { code?: string }).code, message: (error as Error).message } }
}

class SubDate extends Date {}

const VALUES: ReadonlyArray<readonly [string, unknown]> = [
  ['zero', 0], ['one', 1], ['a fraction', 1.5], ['a large number', 1_700_000_000.25],
  ['NaN', Number.NaN], ['Infinity', Infinity], ['-Infinity', -Infinity],
  ['a digit string', '1'], ['a fraction string', '1.5'], ['a padded string', ' 12 '], ['the empty string', ''], ['a hex string', '0x10'], ['an exponent string', '1e3'], ['a word', 'abc'],
  ['a Date', new Date(1500)], ['a Date before the epoch', new Date(-1500)], ['an invalid Date', new Date(Number.NaN)], ['a subclass of Date', new SubDate(2000)],
  ['a Date of another realm', runInNewContext('new Date(3000)') as Date],
  ['null', null], ['undefined', undefined], ['true', true], ['a bigint', 5n], ['an object', {}], ['an array', [3]], ['a boxed number', Object(5)], ['a symbol', Symbol('x')],
  ['an object that only looks like a Date', Object.create(Date.prototype)],
  ['a Proxy of a Date', new Proxy(new Date(1), {})]
]

describe('_toUnixTimestamp', () => {
  it.each(VALUES)('answers %s as Node does', (_what, value) => {
    expect(outcome(toUnixTimestamp, value)).toEqual(outcome(node, value))
  })

  it('reads a negative number as the present moment, as Node does, and a string spelling one as the number', () => {
    expect(toUnixTimestamp('-1')).toBe(node('-1'))
    for (const value of [-1, -0.5, -1e9]) {
      const ours = toUnixTimestamp(value)
      const theirs = node(value)
      expect(Math.abs(ours - theirs)).toBeLessThan(2)
      expect(Math.abs(ours - Date.now() / 1000)).toBeLessThan(2)
    }
  })

  it('names the argument it is given in the error, `time` when it is given none', () => {
    for (const name of [undefined, 'atime', 'mtime']) {
      expect(outcome(toUnixTimestamp, {}, name)).toEqual(outcome(node, {}, name))
    }
    expect((outcome(toUnixTimestamp, {}) as { message: string }).message).toBe('The "time" argument must be an instance of Date or an Time in seconds. Received an instance of Object')
  })

  it('has the length and the name Node\'s function has', () => {
    expect(toUnixTimestamp.length).toBe(node.length)
    expect(toUnixTimestamp.name).toBe(node.name)
  })
})

describe('fs._toUnixTimestamp', () => {
  it('is the function, as a named export and on the default export', async () => {
    const fs = await import('../fs.js')
    expect(fs._toUnixTimestamp).toBe(toUnixTimestamp)
    expect(fs.default._toUnixTimestamp).toBe(toUnixTimestamp)
  })
})
