// Records the mock fixtures: runs every scenario of mock-scenarios.ts on Node's own `mock` (24.11.1) and writes the log
// it returns to `fixtures/mock-<name>.json`. Run it as
// `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/shim/test-runner/tests/support/record-mock.mjs` after changing a scenario.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as nodeTest from 'node:test'
import timers from 'node:timers'
import timersPromises from 'node:timers/promises'
import { mockScenarios, pageTimerState } from './mock-scenarios.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = join(here, '..', 'fixtures')
mkdirSync(fixtures, { recursive: true })

if (process.version !== 'v24.11.1') console.warn(`recorded with ${process.version}, not v24.11.1`)

const only = process.argv.slice(2)
for (const [name, scenario] of Object.entries(mockScenarios)) {
  if (only.length > 0 && !only.includes(name)) continue
  const modules = { timers, timersPromises }
  const before = pageTimerState(modules)
  const log = await scenario(nodeTest.mock, nodeTest.test, modules)
  // A scenario that leaves a timer function or Date mocked would change what the next one records.
  if (pageTimerState(modules).some((value, index) => value !== before[index])) throw new Error(`${name} left a timer function replaced`)
  writeFileSync(join(fixtures, `mock-${name}.json`), `${JSON.stringify(log, null, 1)}\n`)
  console.error(name, 'recorded')
}
