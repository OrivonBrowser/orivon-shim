import { describe, expect, it } from 'vitest'
import { MockTracker } from '../mock.js'
import { nodeLog, scenarioNames, shimLog } from './support/mock-fixtures.js'

/**
 * `mock.method()`, `getter()`, `setter()`, `property()`, `reset()`, `restoreAll()` and `t.mock`, held to Node 24.11.1 by
 * the scenarios of support/mock-scenarios.ts (see mock-fn.test.ts).
 */
describe('mock.method(), mock.property() and the tracker held to Node', () => {
  for (const name of [...scenarioNames('method-'), ...scenarioNames('property-'), 'tracker-reset', 'test-context']) {
    it(name, async () => {
      expect(await shimLog(name)).toEqual(nodeLog(name))
    })
  }
})

describe('mock.module()', () => {
  it('is not there without --experimental-test-module-mocks, as in Node (mock-module.test.ts has it with the flag)', () => {
    expect((new MockTracker() as unknown as { module?: unknown }).module).toBeUndefined()
  })
})
