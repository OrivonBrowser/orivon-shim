// A mock scenario run on the shim, and Node's log of it (fixtures/mock-<name>.json, recorded by record-mock.mjs).

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import timers from '../../../polyfills/timers.js'
import timersPromises from '../../../polyfills/timers-promises.js'
import { MockTracker } from '../../mock.js'
import { mockScenarios, pageTimerState } from './mock-scenarios.js'
import { runSuite } from './run-suite.js'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures')

/** What Node 24.11.1 logged for the scenario. */
export function nodeLog (name: string): unknown {
  return JSON.parse(readFileSync(join(fixtures, `mock-${name}.json`), 'utf8')) as unknown
}

/** What the shim logs for the scenario, on a tracker made for it, through JSON as the fixture went. */
export async function shimLog (name: string): Promise<unknown> {
  const scenario = mockScenarios[name] as (mock: unknown, test: unknown, modules: unknown) => unknown
  let log: unknown
  const tracker = new MockTracker()
  const modules = { timers, timersPromises }
  const before = pageTimerState(modules)
  // A run with no test declared never finishes; only the scenarios that declare one need a harness.
  if (name === 'test-context' || name === 'timers-test-context') await runSuite(async (harness) => { log = await scenario(tracker, harness.test, modules) })
  else log = await scenario(tracker, undefined, modules)
  if (pageTimerState(modules).some((value, index) => value !== before[index])) throw new Error(`${name} left a timer function replaced`)
  return JSON.parse(JSON.stringify(log)) as unknown
}

/** The scenarios whose names start with `prefix`. */
export function scenarioNames (prefix: string): string[] {
  return Object.keys(mockScenarios).filter((name) => name.startsWith(prefix))
}
