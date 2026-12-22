// `assert/strict` module target (module-map.ts): `assert.strict` itself, as Node's `require('assert/strict')` is, with
// each of its members as a named export.

import { strict } from './assert.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/assert-strict.js'

export const {
  Assert, AssertionError, CallTracker, deepEqual, deepStrictEqual, doesNotMatch, doesNotReject, doesNotThrow, equal, fail,
  ifError, match, notDeepEqual, notDeepStrictEqual, notEqual, notStrictEqual, ok, partialDeepStrictEqual, rejects,
  strictEqual, throws
} = strict

export { strict }

export default strict
