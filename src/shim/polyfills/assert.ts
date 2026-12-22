// `assert` module target (module-map.ts), hand-written to the structure of Node 24.11.1's `lib/assert.js`: an `Assert`
// class whose prototype carries every method, and a module whose own functions are those methods
// (`assert.equal === Assert.prototype.equal`), with `assert` itself the `ok` function and `assert.strict` its strict
// variant. The error is assert/assertion-error.ts, the comparisons and `match` are assert/equality.ts, what checks a
// thrown or rejected value is assert/expected-error.ts. Deep equality is polyfills/deep-equal.ts's, shared with
// util.isDeepStrictEqual.
//
// Copyright Joyent, Inc. and other Node contributors, and Thomas Robinson (narwhal.js).
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { nodeModule } from './module-proxy.js'
import { deprecate } from './util-deprecate.js'
import { constructCallRequired, validateOneOf } from './assert/argument-errors.js'
import { AssertionError } from './assert/assertion-error.js'
import {
  deepEqual,
  deepStrictEqual,
  doesNotMatch,
  equal,
  fail,
  ifError,
  match,
  notDeepEqual,
  notDeepStrictEqual,
  notEqual,
  notStrictEqual,
  ok,
  strict as strictFunction,
  strictEqual
} from './assert/equality.js'
import { okMethod } from './assert/ok-method.js'
import { kOptions, nullPrototype } from './assert/options.js'
import type { AssertOptions } from './assert/options.js'
import { CallTracker as UndeprecatedCallTracker } from './assert/call-tracker.js'
import {
  doesNotReject,
  doesNotThrow,
  rejects,
  throws
} from './assert/expected-error.js'
import { partialDeepStrictEqual } from './assert/partial.js'
import { pinNames } from '../pin-names.js'

/** What `new Assert(options)` makes: the methods, with `equal` and its kin the strict forms unless `strict` is false. */
export interface AssertInstance {
  readonly AssertionError: typeof AssertionError
  fail: typeof fail
  ok: typeof okMethod
  equal: typeof equal
  notEqual: typeof notEqual
  deepEqual: typeof deepEqual
  notDeepEqual: typeof notDeepEqual
  deepStrictEqual: typeof deepStrictEqual
  notDeepStrictEqual: typeof notDeepStrictEqual
  strictEqual: typeof strictEqual
  notStrictEqual: typeof notStrictEqual
  partialDeepStrictEqual: typeof partialDeepStrictEqual
  throws: typeof throws
  rejects: typeof rejects
  doesNotThrow: typeof doesNotThrow
  doesNotReject: typeof doesNotReject
  ifError: typeof ifError
  match: typeof match
  doesNotMatch: typeof doesNotMatch
}

export interface AssertConstructor {
  new (options?: AssertOptions): AssertInstance
  readonly prototype: AssertInstance
}

/**
 * The class of the assertions: `new` is required, `options.strict` (default true) makes `equal`, `deepEqual`,
 * `notEqual` and `notDeepEqual` the strict forms, `options.diff` is `'simple'` or `'full'`, and `options.skipPrototype`
 * leaves prototypes out of the deep comparisons. The options sit under a symbol, out of sight and out of reach.
 */
function Assert (this: Record<PropertyKey, unknown>, options?: AssertOptions): void {
  if (!new.target) {
    throw constructCallRequired('Assert')
  }

  const resolved = Object.assign({ __proto__: null, strict: true, skipPrototype: false }, options) as AssertOptions

  const allowedDiffs = ['simple', 'full']
  if (resolved.diff !== undefined) {
    validateOneOf(resolved.diff, 'options.diff', allowedDiffs)
  }

  this.AssertionError = AssertionError
  // orivon:locked-global -- `this` is the `Assert` an app constructs, never a page global; Node keeps its options out of sight, read-only and permanent
  Object.defineProperty(this, kOptions, nullPrototype({
    value: resolved,
    enumerable: false,
    configurable: false,
    writable: false
  }))

  if (resolved.strict) {
    this.equal = this.strictEqual
    this.deepEqual = this.deepStrictEqual
    this.notEqual = this.notStrictEqual
    this.notDeepEqual = this.notDeepStrictEqual
  }
}
const AssertClass = Assert as unknown as AssertConstructor

// Every method is on the prototype, in the order Node defines them.
const methods = AssertClass.prototype as unknown as Record<string, unknown>
methods.fail = fail
methods.ok = okMethod
methods.equal = equal
methods.notEqual = notEqual
methods.deepEqual = deepEqual
methods.notDeepEqual = notDeepEqual
methods.deepStrictEqual = deepStrictEqual
methods.notDeepStrictEqual = notDeepStrictEqual
methods.strictEqual = strictEqual
methods.notStrictEqual = notStrictEqual
methods.partialDeepStrictEqual = partialDeepStrictEqual
methods.throws = throws
methods.rejects = rejects
methods.doesNotThrow = doesNotThrow
methods.doesNotReject = doesNotReject
methods.ifError = ifError
methods.match = match
methods.doesNotMatch = doesNotMatch

/** The members `assert` carries. */
interface Members {
  AssertionError: typeof AssertionError
  CallTracker: typeof UndeprecatedCallTracker
  ok: AssertModule
  fail: typeof fail
  equal: typeof equal
  notEqual: typeof notEqual
  deepEqual: typeof deepEqual
  notDeepEqual: typeof notDeepEqual
  deepStrictEqual: typeof deepStrictEqual
  notDeepStrictEqual: typeof notDeepStrictEqual
  strictEqual: typeof strictEqual
  notStrictEqual: typeof notStrictEqual
  partialDeepStrictEqual: typeof partialDeepStrictEqual
  match: typeof match
  doesNotMatch: typeof doesNotMatch
  throws: typeof throws
  rejects: typeof rejects
  doesNotThrow: typeof doesNotThrow
  doesNotReject: typeof doesNotReject
  ifError: typeof ifError
  Assert: AssertConstructor
}
type AssertModule = typeof ok & Members & { strict: StrictModule }
type StrictModule = typeof strictFunction & Members & { strict: StrictModule }

// `assert` is `ok`, as `require('assert')` is in Node, and each member is set on it in Node's order.
const assert = ok as AssertModule
assert.AssertionError = AssertionError
// The class reads and constructs as the wrapper that warns once, as Node's does, under `assert.CallTracker` and as a named export.
const CallTracker = deprecate(UndeprecatedCallTracker as unknown as (...args: unknown[]) => unknown, 'assert.CallTracker is deprecated.', 'DEP0173') as unknown as typeof UndeprecatedCallTracker
assert.CallTracker = CallTracker
// `assert.ok` is the module itself, and the module is the wrapper that names a member it lacks, so `assert.ok === assert`
// holds of what an app imports.
const assertModule = nodeModule('assert', assert)
assert.ok = assertModule
for (const name of [
  'fail', 'equal', 'notEqual', 'deepEqual', 'notDeepEqual', 'deepStrictEqual', 'notDeepStrictEqual', 'strictEqual',
  'notStrictEqual', 'partialDeepStrictEqual', 'match', 'doesNotMatch', 'throws', 'rejects', 'doesNotThrow',
  'doesNotReject', 'ifError'
]) {
  Object.assign(assert, { [name]: methods[name] })
}

/** Node's assert.strict: the same module with equal/deepEqual and their negations meaning the strict forms. */
const strict = Object.assign(strictFunction, assert, {
  equal: assert.strictEqual,
  deepEqual: assert.deepStrictEqual,
  notEqual: assert.notStrictEqual,
  notDeepEqual: assert.notDeepStrictEqual
}) as unknown as StrictModule
assert.strict = strict

strict.Assert = AssertClass
strict.strict = strict

assert.Assert = AssertClass

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/assert.js'

export {
  AssertClass as Assert,
  AssertionError,
  assertModule as ok,
  CallTracker,
  deepEqual,
  deepStrictEqual,
  doesNotMatch,
  doesNotReject,
  doesNotThrow,
  equal,
  fail,
  ifError,
  match,
  notDeepEqual,
  notDeepStrictEqual,
  notEqual,
  notStrictEqual,
  partialDeepStrictEqual,
  rejects,
  strict,
  strictEqual,
  throws
}

// Node's names for the functions and the class, pinned as strings because a bundle renames bindings (`ok` becomes `ok2`, a letter when minified). `strict` and `ok` hold the same functions, so these cover their members too. The module is a function, which Node names `ok`.
export default pinNames(assertModule, {
  '(default)': 'ok',
  Assert: 'Assert',
  'Assert#deepEqual': 'deepEqual',
  'Assert#deepStrictEqual': 'deepStrictEqual',
  'Assert#doesNotMatch': 'doesNotMatch',
  'Assert#doesNotReject': 'doesNotReject',
  'Assert#doesNotThrow': 'doesNotThrow',
  'Assert#equal': 'equal',
  'Assert#fail': 'fail',
  'Assert#ifError': 'ifError',
  'Assert#match': 'match',
  'Assert#notDeepEqual': 'notDeepEqual',
  'Assert#notDeepStrictEqual': 'notDeepStrictEqual',
  'Assert#notEqual': 'notEqual',
  'Assert#notStrictEqual': 'notStrictEqual',
  'Assert#partialDeepStrictEqual': 'partialDeepStrictEqual',
  'Assert#rejects': 'rejects',
  'Assert#strictEqual': 'strictEqual',
  'Assert#throws': 'throws',
  AssertionError: 'AssertionError',
  CallTracker: 'CallTracker',
  deepEqual: 'deepEqual',
  deepStrictEqual: 'deepStrictEqual',
  doesNotMatch: 'doesNotMatch',
  doesNotReject: 'doesNotReject',
  doesNotThrow: 'doesNotThrow',
  equal: 'equal',
  fail: 'fail',
  ifError: 'ifError',
  match: 'match',
  notDeepEqual: 'notDeepEqual',
  notDeepStrictEqual: 'notDeepStrictEqual',
  notEqual: 'notEqual',
  notStrictEqual: 'notStrictEqual',
  ok: 'ok',
  partialDeepStrictEqual: 'partialDeepStrictEqual',
  rejects: 'rejects',
  strict: 'strict',
  strictEqual: 'strictEqual',
  throws: 'throws'
})
