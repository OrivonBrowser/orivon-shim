// `assert` module target (module-map.ts), hand-written: the assertions test
// helpers and defensive library code call, with Node's AssertionError shape
// (code ERR_ASSERTION, actual/expected/operator). Deep equality is
// polyfills/deep-equal.ts's, shared with util.isDeepStrictEqual.

import { isDeepEqual } from './deep-equal.js'
import { nodeModule } from './module-proxy.js'
import { inspect } from './util.js'
// assert-a
import { AssertionError } from './assert/assertion-error.js'
// assert-b
import { CallTracker } from './assert/call-tracker.js'
import {
  doesNotReject,
  doesNotThrow,
  rejects,
  throws
} from './assert/expected-error.js'
import { partialDeepStrictEqual } from './assert/partial.js'

type Message = string | Error | undefined

/** A caller's own Error is thrown as is; a string replaces the generated message, as in Node. */
function fail (message: Message, generated: string, fields: { actual?: unknown, expected?: unknown, operator?: string }): never {
  if (message instanceof Error) throw message
  const error = new AssertionError({ ...fields, message: message ?? generated })
  if (message === undefined) Object.assign(error, { generatedMessage: true })
  throw error
}

// The named exports and the members of the default export are grouped by the names built together, so a block
// changes without touching its neighbours: assert-a the error, the comparisons, `match` and the module's assembly,
// assert-b what checks a thrown or rejected value, `CallTracker` and `partialDeepStrictEqual`.
// assert-a
export { AssertionError }

export function ok (value: unknown, message?: Message): asserts value {
  if (!value) fail(message, 'The expression evaluated to a falsy value', { actual: value, expected: true, operator: '==' })
}

function looseEqual (a: unknown, b: unknown): boolean {
  // Node's `==`, with NaN equal to itself.
  return a == b || (Number.isNaN(a) && Number.isNaN(b))
}

function compare (pass: boolean, operator: string, text: string, actual: unknown, expected: unknown, message: Message): void {
  if (!pass) fail(message, `${text}:\n\n${inspect(actual)} ${operator} ${inspect(expected)}\n`, { actual, expected, operator })
}

export function equal (actual: unknown, expected: unknown, message?: Message): void { compare(looseEqual(actual, expected), '==', 'Expected values to be loosely equal', actual, expected, message) }
export function notEqual (actual: unknown, expected: unknown, message?: Message): void { compare(!looseEqual(actual, expected), '!=', 'Expected values to be loosely unequal', actual, expected, message) }
export function strictEqual (actual: unknown, expected: unknown, message?: Message): void { compare(Object.is(actual, expected), 'strictEqual', 'Expected values to be strictly equal', actual, expected, message) }
export function notStrictEqual (actual: unknown, expected: unknown, message?: Message): void { compare(!Object.is(actual, expected), 'notStrictEqual', 'Expected values to be strictly unequal', actual, expected, message) }
export function deepEqual (actual: unknown, expected: unknown, message?: Message): void { compare(isDeepEqual(actual, expected, false), 'deepEqual', 'Expected values to be loosely deep-equal', actual, expected, message) }
export function notDeepEqual (actual: unknown, expected: unknown, message?: Message): void { compare(!isDeepEqual(actual, expected, false), 'notDeepEqual', 'Expected values not to be loosely deep-equal', actual, expected, message) }
export function deepStrictEqual (actual: unknown, expected: unknown, message?: Message): void { compare(isDeepEqual(actual, expected, true), 'deepStrictEqual', 'Expected values to be strictly deep-equal', actual, expected, message) }
export function notDeepStrictEqual (actual: unknown, expected: unknown, message?: Message): void { compare(!isDeepEqual(actual, expected, true), 'notDeepStrictEqual', 'Expected values not to be strictly deep-equal', actual, expected, message) }

export function match (actual: string, expected: RegExp, message?: Message): void {
  compare(expected.test(actual), 'match', 'The input did not match the regular expression', actual, expected, message)
}

export function failAssertion (message: Message = 'Failed'): never { return fail(message, 'Failed', { operator: 'fail' }) }
// Node's real name for this one is `fail` -- taken here by the internal
// helper above, so the public name is exported under an alias instead.
export { failAssertion as fail }

// assert-b
export {
  CallTracker,
  doesNotReject,
  doesNotThrow,
  partialDeepStrictEqual,
  rejects,
  throws
}

const members = {
  // assert-a
  AssertionError,
  ok,
  equal,
  notEqual,
  strictEqual,
  notStrictEqual,
  deepEqual,
  notDeepEqual,
  deepStrictEqual,
  notDeepStrictEqual,
  match,
  fail: failAssertion,
  // assert-b
  CallTracker,
  doesNotReject,
  doesNotThrow,
  partialDeepStrictEqual,
  rejects,
  throws
}

/** Node's assert.strict: the same module with equal/deepEqual and their negations meaning the strict forms. */
const strict = Object.assign((value: unknown, message?: Message) => { ok(value, message) }, members, {
  equal: strictEqual, notEqual: notStrictEqual, deepEqual: deepStrictEqual, notDeepEqual: notDeepStrictEqual
})

const assert = Object.assign((value: unknown, message?: Message) => { ok(value, message) }, members, { strict })
Object.assign(strict, { strict })

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/assert.js'

export default nodeModule('assert', assert)
export { strict }
