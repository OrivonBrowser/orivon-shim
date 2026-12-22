// `t.assert` and `assert.register` (Node's `internal/test_runner/assert`): the assertions a test context carries,
// which are the `assert` module's own, plus any added with `register`.

import assert from 'assert'
import { pinName } from './utils.js'
import { validateFunction, validateString } from './validators.js'

type Assertion = (this: unknown, ...args: never[]) => unknown

const methodsToCopy = [
  'deepEqual',
  'deepStrictEqual',
  'doesNotMatch',
  'doesNotReject',
  'doesNotThrow',
  'equal',
  'fail',
  'ifError',
  'match',
  'notDeepEqual',
  'notDeepStrictEqual',
  'notEqual',
  'notStrictEqual',
  'partialDeepStrictEqual',
  'rejects',
  'strictEqual',
  'throws'
]
let assertMap: Map<string, Assertion> | undefined

/** The assertions every test context gets: the copied `assert` members and what `register` added. */
export function getAssertionMap (): Map<string, Assertion> {
  if (assertMap === undefined) {
    assertMap = new Map()

    for (const name of methodsToCopy) {
      assertMap.set(name, (assert as unknown as Record<string, Assertion>)[name] as Assertion)
    }
  }

  return assertMap
}

/** Adds `fn` under `name` to every test context's `assert`, as `assert.register` of `node:test` does. */
export function register (name: string, fn: Assertion): void {
  validateString(name, 'name')
  validateFunction(fn, 'fn')
  const map = getAssertionMap()
  map.set(name, fn)
}
pinName(register, 'register')
