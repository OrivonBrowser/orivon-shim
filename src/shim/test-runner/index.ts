// The `test` module target (module-map.ts, `node:test` only; the bare name is another npm package): Node's test runner.
// `test` is the module, as Node's `module.exports = test`, and carries `describe`, `it`, `suite`, the four hooks, `skip`,
// `todo`, `only`, `run` and the `assert` getter. The root test and every `process` listener are made when a test is
// first declared, so evaluating this file defines functions and nothing else.

import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { register } from './assert.js'
import { after, afterEach, before, beforeEach, suite, test } from './harness.js'
import { MockTracker } from './mock.js'
import { run } from './runner.js'

export { after, afterEach, before, beforeEach, run, suite, test }
export const describe = suite
export const it = test
export const { skip, todo, only } = test

/** `assert` as a getter that makes a new object each time, as Node's does. */
export const assert = { __proto__: null, register } as { register: typeof register }

Object.assign(test, { after, afterEach, before, beforeEach, describe: suite, it: test, run, suite, test })
let lazyMock: MockTracker | undefined

/** `mock`: the module's own tracker, made on first read; a test's `t.mock` is a tracker of its own. */
Object.defineProperty(test, 'mock', {
  configurable: true,
  enumerable: true,
  get () {
    lazyMock ??= new MockTracker()
    return lazyMock
  }
})

Object.defineProperty(test, 'assert', {
  configurable: true,
  enumerable: true,
  get () { return { __proto__: null, register } }
})

registerBuiltin('node:test', test)

export default test
