// Records the fixtures: runs every scenario in a child `node` (24.11.1) with the compact reporter and writes
// `fixtures/<name>.json`. Run it as `node src/shim/test-runner/tests/support/record-node.mjs` after changing a scenario.
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scenarios } from './scenarios.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = join(here, '..', 'fixtures')
mkdirSync(fixtures, { recursive: true })

if (process.version !== 'v24.11.1') console.warn(`recorded with ${process.version}, not v24.11.1`)

for (const name of Object.keys(scenarios)) {
  const result = spawnSync(process.execPath, [`--test-reporter=${join(here, 'compact-reporter.mjs')}`, join(here, 'run-in-node.ts'), name], { encoding: 'utf8' })
  if (!result.stdout.startsWith('[')) throw new Error(`${name}: no events\n${result.stdout}\n${result.stderr}`)
  writeFileSync(join(fixtures, `${name}.json`), result.stdout)
  console.log(name, 'recorded')
}
