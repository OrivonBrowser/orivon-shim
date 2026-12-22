// The `test` module target (module-map.ts, `node:test` only; the bare name is another npm package): Node's test runner.
// `test` is the module, as Node's `module.exports = test`, and carries `describe`, `it`, `suite`, the four hooks, `skip`,
// `todo`, `only`, `run` and the `assert` getter, and names `mock` and `snapshot` as Node's ESM namespace does. The root test and
// every `process` listener are made when a test is first declared, so evaluating this file defines functions, the module's
// own mock tracker (which holds nothing until a mock is made) and the object `snapshot` is.

import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { register } from './assert.js'
import { after, afterEach, before, beforeEach, onDefaultRunEnd, suite, test } from './harness.js'
import { MockTracker } from './mock.js'
import { runTestFileInThread } from './file-child.js'
import { run } from './runner.js'
import { setDefaultSnapshotSerializers, setResolveSnapshotPath } from './snapshot.js'

export { after, afterEach, before, beforeEach, run, suite, test }
export const describe = suite
export const it = test
export const { skip, todo, only } = test

/** `assert` as a getter that makes a new object each time, as Node's does. */
export const assert = { __proto__: null, register } as { register: typeof register }

Object.assign(test, { after, afterEach, before, beforeEach, describe: suite, it: test, run, suite, test })
let lazyMock: MockTracker | undefined

/**
 * `mock`: the module's own tracker, made on first read (the named export reads it as the module is evaluated); a test's `t.mock` is a tracker of its own. Node's process exits where
 * the run ends, so a mock a test never reset (`mock.timers.reset()` skipped by a failing assertion) dies with it; a page goes on, so
 * the tracker is reset when the run ends and the page has its own timers and methods back.
 */
Object.defineProperty(test, 'mock', {
  configurable: true,
  enumerable: true,
  get () {
    if (lazyMock === undefined) {
      const tracker = new MockTracker()
      lazyMock = tracker
      onDefaultRunEnd(() => { tracker.reset() })
    }
    return lazyMock
  }
})

let lazySnapshot: object | undefined

/** `snapshot`: the two functions that configure snapshot assertions, made on first read. */
Object.defineProperty(test, 'snapshot', {
  configurable: true,
  enumerable: true,
  get () {
    lazySnapshot ??= { __proto__: null, setDefaultSnapshotSerializers, setResolveSnapshotPath }
    return lazySnapshot
  }
})

Object.defineProperty(test, 'assert', {
  configurable: true,
  enumerable: true,
  get () { return { __proto__: null, register } }
})

// What the thread of one file of `run()` calls (runner.ts): not a member of Node's, so neither listed nor named.
// orivon:locked-global -- the target is the runner's own `test` function, never a page global; the key is a registered symbol
Object.defineProperty(test, Symbol.for('orivon.test.file'), { value: runTestFileInThread })

/**
 * `mock` and `snapshot` as named exports, as `import { mock, snapshot } from 'node:test'` reads them: the objects `test.mock` and
 * `test.snapshot` answer, which a module's namespace holds from the time it is evaluated, as Node's does.
 */
export const mock = (test as unknown as { mock: MockTracker }).mock
export const snapshot = (test as unknown as { snapshot: { setDefaultSnapshotSerializers: typeof setDefaultSnapshotSerializers, setResolveSnapshotPath: typeof setResolveSnapshotPath } }).snapshot

registerBuiltin('node:test', test)

export default test
