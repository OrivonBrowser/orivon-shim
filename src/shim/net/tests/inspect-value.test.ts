// What the messages of this folder quote of a value is what util.inspect writes of it: the mini inspector is held to
// real Node's for the shapes it covers (a primitive, a string with its quote rule, a function, a class, an array of up to
// six entries, a plain object, a null-prototype object, nesting past the depth, a custom inspector, a line break).

import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspectValue } from '../inspect-value.js'

class Plain { x = 1; y = 'two' }
class Custom { [Symbol.for('nodejs.util.inspect.custom')] (depth: number): string { return `Custom<${String(depth)}>` } }
class Named extends Plain {}

const VALUES: Array<[string, unknown]> = [
  ['undefined', undefined], ['null', null], ['true', true], ['0', 0], ['-0', -0], ['NaN', NaN], ['1.5', 1.5], ['1e21', 1e21], ['a bigint', 12345678901234567890n], ['a symbol', Symbol('q')], ['a symbol with no description', Symbol()],
  ['a word', 'test'], ['an empty string', ''], ['a string with a single quote', "it's"], ['a string with both quotes', 'it\'s "x"'], ['a string with all three quotes', 'it\'s "x" `y`'], ['a string with a newline', 'a\nb'], ['a string with a tab and a backslash', 'a\tb\\c'],
  ['a string with an escape', '\u001b[31m'], ['a string with DEL and a C1 control', '\u007f\u0085'], ['a lone surrogate', '\ud800'], ['a string with an emoji', 'a\u{1F600}b'], ['a long string', 'a'.repeat(200)],
  ['a function', function foo () {}], ['an anonymous function', (() => () => {})()], ['an arrow', () => {}], ['a class', class A {}], ['a class that extends', class B extends Plain {}], ['an anonymous class', (() => class {})()],
  ['an empty array', []], ['an array', [1, 2, 3]], ['an array of strings', ['a', 'b']], ['six entries', [1, 2, 3, 4, 5, 6]], ['a nested array', [1, [2, [3, [4]]]]],
  ['an empty object', {}], ['an object', { a: 1 }], ['an object with odd keys', { 'a-b': 1, 2: 'x', valid_1: true }], ['a nested object', { a: { b: { c: { d: 1 } } } }], ['an object with a long value', { address: 'a'.repeat(60), port: 0, family: 'ipv6', flowlabel: 0 }],
  ['four entries that fit a line', { address: '1.1.1.2', port: 0, family: 'ipv4', flowlabel: 0 }], ['four entries past a line', { address: '8592:757c:efae:4e45:fb5d:d62a:d00:8e17', port: 0, family: 'ipv6', flowlabel: 0 }],
  ['a null-prototype object', Object.create(null)], ['a class instance', new Plain()], ['a subclass instance', new Named()], ['a custom inspector', new Custom()], ['an object holding one', { inside: new Custom() }]
]

describe('the mini inspector', () => {
  it.each(VALUES)('writes %s as util.inspect does', (_name, value) => {
    expect(inspectValue(value)).toBe(inspect(value))
  })

  it('takes a depth, and Infinity or null for no limit', () => {
    const nested = { a: { b: { c: { d: { e: 1 } } } } }
    for (const depth of [0, 1, 2, 3, null]) expect(inspectValue(nested, { depth })).toBe(inspect(nested, { depth }))
  })
})
