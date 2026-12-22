import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { reduceEvents } from './support/reduce-events.js'
import { runSuite } from './support/run-suite.js'
import { scenarios } from './support/scenarios.js'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')

/**
 * Every scenario, run on the shim's harness, produces the events Node 24.11.1's `node:test` produced for it
 * (fixtures/<name>.json, recorded by support/record-node.mjs): same events, same order, same numbers, same failure
 * types and messages. The lifecycle, subtests, only/skip/todo, timeout, concurrency, plan and diagnostics specs read
 * their detail from the same run.
 */
describe('node:test scenarios held to Node', () => {
  for (const name of Object.keys(scenarios)) {
    it(name, async () => {
      const expected = JSON.parse(readFileSync(join(fixtures, `${name}.json`), 'utf8')) as unknown
      const outcome = await runSuite((harness) => { (scenarios[name] as (api: typeof harness) => void)(harness) })
      expect(reduceEvents(outcome.events)).toEqual(expected)
    })
  }
})
